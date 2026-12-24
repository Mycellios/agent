import { randomUUID } from "node:crypto";
import { connectedModelResolver } from "@mycellios/adapters";
import { directMycellios, DirectReplyPending } from "../direct-mycellios.js";
import { OPENAI_COMPATIBLE_PROVIDER_ID, DirectHistory, type Actor, type ModelCatalogEntry } from "@mycellios/contracts";
import { ORPCError } from "@orpc/server";
import { z } from "zod";
import { desktopModelAccess } from "../../../../packages/adapters/src/desktop-model-access.js";
import type { RouterContext } from "./context.js";

const providers = new Set(["openai", "openai-codex", "anthropic", "google", "openrouter", "mistral", "xai", "groq", "deepseek"]);
export function directChoices(catalog: ModelCatalogEntry[], credentials: { id: string; provider: string; label: string }[]) {
  return catalog.flatMap(entry => {
    if (!providers.has(entry.provider) || entry.placeholder || entry.protocol === "decisions" || entry.id === "scripted") return [];
    return credentials.filter(c => c.provider === entry.provider && (!entry.credentialIds || entry.credentialIds.includes(c.id)))
      .map(c => ({ credentialId: c.id, provider: c.provider, id: entry.id, label: "Personal · " + entry.label + " · " + (c.label || c.provider) }));
  });
}

function recentMessages(messages: DirectHistory["messages"]) {
  // Only complete exchanges from this conversation, newest first within the budget.
  let start = messages.length - 1;
  let size = messages[start]?.text.length ?? 0;
  while (start >= 2 && size + messages[start - 1]!.text.length + messages[start - 2]!.text.length <= 48000) {
    size += messages[start - 1]!.text.length + messages[start - 2]!.text.length;
    start -= 2;
  }
  return messages.slice(start);
}

export function directContext(messages: DirectHistory["messages"]) {
  return { messages: recentMessages(messages).map(({ role, text }) => role === "user"
    ? { role, content: text, timestamp: Date.now() }
    : { role, content: [{ type: "text", text }], timestamp: Date.now(), provider: "history", model: "history",
      api: "openai-completions", stopReason: "stop", usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0,
        totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }) };
}

const resultSchema = z.object({
  stopReason: z.enum(["stop", "length"]),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
});
function scope(actor: Actor) {
  if (actor.userId.startsWith("ed_")) throw new ORPCError("FORBIDDEN");
  return { userId: actor.userId, spaceId: actor.spaceId };
}

export function directChatRoutes({ deps, authed, modelRoleCatalog, codexCatalog }: RouterContext) {
  const db = deps.prisma;
  const resolve = connectedModelResolver({ prisma: db, secretStore: deps.secrets, codexCatalog });
  async function personalChoices(actor: Actor) {
    const { userId } = scope(actor);
    const credentials = await db.userModelCredential.findMany({ where: { userId }, select: { id: true, provider: true, label: true } });
    return credentials.some(c => providers.has(c.provider)) ? directChoices(await modelRoleCatalog(actor, "main"), credentials) : [];
  }
  return {
    directModels: authed.development.directModels.handler(async ({ context }) => {
      scope(context.actor);
      const [personal, native] = await Promise.allSettled([
        personalChoices(context.actor), directMycellios(deps, context.actor, context.signal),
      ]);
      const models = [...(native.status === "fulfilled" ? native.value?.choices ?? [] : []),
        ...(personal.status === "fulfilled" ? personal.value : [])];
      const unavailableCatalog = native.status === "rejected" ? "mycellios" as const
        : personal.status === "rejected" ? "personal" as const : undefined;
      if (!unavailableCatalog) return models;
      if (!models.length) throw new ORPCError("SERVICE_UNAVAILABLE");
      return models.map(model => ({ ...model, unavailableCatalog }));
    }),
    directList: authed.development.directList.handler(async ({ context }) => {
      const rows = await db.directChat.findMany({
        where: { ...scope(context.actor), revision: { gt: 0 } },
        select: { id: true, title: true, projectId: true, project: { select: { archivedAt: true } } },
        orderBy: { updatedAt: "desc" },
      });
      return rows.map(({ project, ...row }) => ({ ...row, projectId: project?.archivedAt ? null : row.projectId }));
    }),
    directRead: authed.development.directRead.handler(async ({ input, context }) => {
      const row = await db.directChat.findFirst({ where: { id: input.id, ...scope(context.actor), revision: { gt: 0 } } });
      if (!row) throw new ORPCError("NOT_FOUND");
      return { revision: row.revision, ...DirectHistory.parse(row.history) };
    }),
    directSend: authed.development.directSend.handler(async ({ input, context }) => {
      const owner = scope(context.actor);
      const { model, id, revision, projectId } = input;
      const where = { id, ...owner, revision };
      const row = revision ? await db.directChat.findFirst({ where }) : null;
      if (revision && !row) throw new ORPCError("CONFLICT");
      const messages = row ? DirectHistory.parse(row.history).messages : [];
      if (messages.length >= 400) throw new ORPCError("BAD_REQUEST");
      const native = model.provider === OPENAI_COMPATIBLE_PROVIDER_ID
        ? await directMycellios(deps, context.actor, context.signal).catch(() => { throw new ORPCError("SERVICE_UNAVAILABLE"); })
        : null;
      if (model.provider === OPENAI_COMPATIBLE_PROVIDER_ID) {
        if (!native?.choices.some(c => c.credentialId === model.credentialId && c.id === model.id && c.billing === model.billing))
          throw new ORPCError("FORBIDDEN");
      } else if (model.billing || !(await personalChoices(context.actor)).some(c => c.credentialId === model.credentialId &&
        c.provider === model.provider && c.id === model.id)) throw new ORPCError("FORBIDDEN");
      const lease = randomUUID();
      const expiresAt = new Date(Date.now() + 180000);
      if (!revision) {
        if (projectId && !await db.developmentProject.findFirst({ where: { id: projectId, ...owner, archivedAt: null } }))
          throw new ORPCError("NOT_FOUND");
        try {
          await db.directChat.create({ data: { ...where, projectId, lease, expiresAt, title: Array.from(input.text).slice(0, 80).join(""),
            history: { model, messages: [] } } });
        } catch { throw new ORPCError("CONFLICT"); }
      } else {
        const locked = await db.directChat.updateMany({ where: { ...where, OR: [{ lease: null }, { expiresAt: { lt: new Date() } }] },
          data: { lease, expiresAt } });
        if (!locked.count) throw new ORPCError("CONFLICT");
      }
      try {
        const deadline = AbortSignal.timeout(150000);
        const signal = context.signal ? AbortSignal.any([context.signal, deadline]) : deadline;
        messages.push({ role: "user", text: input.text });
        if (native) {
          const text = await native.answer(model, id, revision, recentMessages(messages), signal);
          messages.push({ role: "assistant", text });
        } else {
          const config = await resolve(owner, model.provider, model.id, undefined, true, null, model.credentialId,
            undefined, { credentialId: model.credentialId });
          if (config.callObserver || (!config.apiKey && !config.oauth)) throw new Error("Personal connection required");
          const transport = desktopModelAccess(config, signal, new Set(), {
            runId: lease, userId: owner.userId, operationKind: "answer", onUsage: undefined, push: () => undefined,
          }, "private").desktopTransport!;
          const stream = await transport.open(directContext(messages), { maxTokens: Math.min(config.maxTokens ?? 4096, 4096) });
          try {
            for (;;) {
              const batch = await stream.read();
              if (!batch.done) continue;
              const result = resultSchema.parse(batch.result);
              const text = result.content.filter(block => block.type === "text").map(block => block.text).join("").trim();
              if (!text || text.length > 64000) throw new Error("Missing or oversized response");
              messages.push({ role: "assistant", text });
              break;
            }
          } finally { await stream.cancel().catch(() => undefined); }
        }
        const history = { model, messages };
        await db.directChat.update({ where: { ...where, lease },
          data: { history, revision: revision + 1, lease: null, expiresAt: null } });
        return { ...history, revision: revision + 1 };
      } catch (error) {
        if (!revision) await db.directChat.deleteMany({ where: { ...where, lease } });
        else await db.directChat.updateMany({ where: { ...where, lease }, data: { lease: null, expiresAt: null } });
        if (error instanceof DirectReplyPending) throw new ORPCError("DIRECT_PENDING", { status: 409 });
        throw new ORPCError("BAD_GATEWAY");
      }
    }),
  };
}
