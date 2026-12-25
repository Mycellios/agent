import { verifyAccountMicoKey } from "./account-mico-key.js";
import { createHash } from "node:crypto";
import { runContinueJob, type ArtifactStore, type NotificationProvider, type JobPublisher } from "@mycellios/adapter-kit";
import {
  ARTIFACT_NAME_MAX_LENGTH,
  MessageBlock,
  MICO_API_KEY_PREFIX,
  MICO_SCRIPT_ANSWER_MAX_LENGTH,
  MICO_SCRIPT_ATTACHMENT_MAX_BYTES,
  MICO_SCRIPT_ATTACHMENT_MAX_COUNT,
  MICO_SCRIPT_MAX_BODY_BYTES,
  MicoScriptAnswerInputSchema,
  MicoScriptMessageInputSchema,
  MicoScriptRoutineRunInputSchema,
  type MicoScriptDelivery,
  type MicoScriptInfo,
  type MicoScriptPending,
  type MicoScriptQuestion,
} from "@mycellios/contracts";
import { AttachmentValidationError, messageBlockForArtifact, validateAttachmentMimeType } from "@mycellios/core";
import type { MicoScriptRunInput, PrismaClient, ThreadEvents } from "@mycellios/db";
import {
  findMicoApiKeyScriptCredential, findMicoScriptCredential, findMicoScriptDelivery, findMicoScriptQuestionDelivery, lockMicoScriptCredential,
  currentMicoScriptQuestion, isLeadflowDecisionWait, listWaitingMicoScripts, MicoScriptAdmission,
  runAsSystem, runAsTenant,
} from "@mycellios/db";
import { getLogger, redactSensitiveText } from "@mycellios/logging";
import type { Hono } from "hono";
import { storeInboundAttachment } from "./artifacts.js";
import { readBoundedBody, readBoundedBytes } from "./http-body.js";
import { formatUntrustedDeliveryPayload } from "./webhook-inbound.js";

export async function authenticateMicoScript(
  prisma: PrismaClient, botId: string, authorization: string | undefined,
) {
  if (!authorization || authorization.length > 70 || botId.length > 128) return null;
  const bearer = /^Bearer ((?:myc[sk]_|myc_live_[A-Za-z0-9_-]{10}_)[A-Za-z0-9_-]{43})$/i.exec(authorization);
  if (!bearer) return null;
  const token = bearer[1]!;
  return runAsSystem("resolve bearer credential for a Mico Script", () =>
    token.startsWith(MICO_API_KEY_PREFIX) || token.startsWith("myc_live_")
      ? findMicoApiKeyScriptCredential(prisma, botId, token, verifyAccountMicoKey)
      : findMicoScriptCredential(prisma, botId, token),
  );
}

type Credential = NonNullable<Awaited<ReturnType<typeof authenticateMicoScript>>>;
type MicoScriptsDeps = {
  prisma: PrismaClient;
  events: Pick<ThreadEvents, "sendUserMessage" | "answerRunInput">;
  jobs: Pick<JobPublisher, "enqueue">;
  artifacts?: ArtifactStore;
  notifications?: NotificationProvider;
};

const SCRIPT_UPLOAD_PREFIX = "mico-script-upload-v1:";

function attachmentOwner(scope: Credential) {
  return { botId: scope.botId, spaceId: scope.spaceId, userId: scope.userId, groupId: null, memberUserId: null };
}

function uploadName(header: string | undefined): string | null {
  if (!header || header.length > 3 * 4 * ARTIFACT_NAME_MAX_LENGTH) return null;
  try {
    const name = decodeURIComponent(header).trim();
    return name && name.length <= ARTIFACT_NAME_MAX_LENGTH && name !== "." && name !== ".." &&
      !/[\\/\u0000-\u001f\u007f]/.test(name) ? name : null;
  } catch { return null; }
}

function redactScriptText(text: string) {
  return redactSensitiveText(text.replace(/\b(?:mycs|mycr|myck|whsec)_[A-Za-z0-9+/=_-]+/g, "[REDACTED]"));
}

async function ordinaryQuestion(
  prisma: PrismaClient, delivery: MicoScriptDelivery,
): Promise<MicoScriptQuestion | null> {
  if (!delivery.runId || !delivery.conversationId) return null;
  const question = await currentMicoScriptQuestion(prisma, delivery.conversationId, delivery.runId);
  if (!question) return null;
  const { ask } = question;
  return {
      id: question.id, deliveryId: delivery.id, conversationId: delivery.conversationId,
      askedAt: question.createdAt.toISOString(), text: redactScriptText(ask.text),
      options: (ask.actions ?? []).map((option) => ({
        id: redactScriptText(option.id), label: redactScriptText(option.label),
      })),
      questions: ask.questions?.map((question) => ({
        id: redactScriptText(question.id), question: redactScriptText(question.question),
        multiSelect: question.multiSelect,
        options: question.options.map((option) => ({
          id: redactScriptText(option.id), label: redactScriptText(option.label),
          description: option.description ? redactScriptText(option.description) : undefined,
        })),
      })),
  };
}

export async function readDeliveryUsage(
  prisma: Pick<PrismaClient, "usageRecord">,
  scope: { spaceId: string; userId: string; botId: string; runId: string },
): Promise<MicoScriptDelivery["usage"]> {
  const groups = await prisma.usageRecord.groupBy({
    where: scope,
    by: ["currency", "costSource", "usageSource"],
    _count: { id: true, costUsd: true },
    _sum: { costUsd: true },
    _min: { costUsd: true },
  });
  if (!groups.length) return undefined;
  let total = 0;
  let estimated = false;
  for (const group of groups) {
    const amount = group._sum.costUsd;
    const minimum = group._min.costUsd;
    const priced = group.costSource === "provider-reported" || group.costSource === "pi-catalog-estimate";
    const knownZero = amount === 0 && minimum === 0 &&
      (group.usageSource === "provider-rejected" || group.usageSource === "not-started");
    if (
      group.currency.toLowerCase() !== "usd" ||
      group._count.id !== group._count.costUsd ||
      amount === null || !Number.isFinite(amount) ||
      minimum === null || !Number.isFinite(minimum) || minimum < 0 ||
      (!priced && !knownZero)
    ) return undefined;
    total += amount;
    estimated ||= group.costSource === "pi-catalog-estimate";
  }
  const totalPrice = total.toFixed(10);
  if (!/^\d{1,8}\.\d{10}$/.test(totalPrice)) return undefined;
  return { totalPrice, currency: "USD", costSource: estimated ? "estimated" : "recorded" };
}

async function deliveryStatus(prisma: PrismaClient, credential: Credential, deliveryId: string): Promise<MicoScriptDelivery | null> {
  const delivery = await findMicoScriptDelivery(prisma, credential, deliveryId);
  if (!delivery?.messageId) return null;
  const run = await prisma.run.findFirst({
    where: {
      sourceMessageId: delivery.messageId, threadId: delivery.threadId,
      botId: delivery.botId, spaceId: delivery.spaceId, userId: delivery.userId,
    },
    select: { id: true, status: true, completedAt: true, checkpoint: true },
  });
  const view: MicoScriptDelivery = {
    id: delivery.id,
    kind: delivery.kind === "routine" ? "routine" : "message",
    status: "queued",
    createdAt: delivery.createdAt.toISOString(),
    conversationId: delivery.threadId,
    routineId: delivery.routineId,
    runId: run?.id ?? null,
    endedAt: run?.completedAt?.toISOString() ?? null,
    waitingFor: null,
    answer: null,
    error: null,
  };
  if (!run) {
    const pending = await prisma.steeringMessage.findUnique({
      where: { messageId_botId: { messageId: delivery.messageId, botId: delivery.botId } },
      select: { id: true },
    });
    if (!pending) view.status = "cancelled";
    return view;
  }
  if (run.status === "leased" || run.status === "running") view.status = "running";
  if (run.status === "waiting_input" || run.status === "waiting_takeover") {
    view.status = "waiting";
    view.waitingFor = "mycellios";
  }
  if (run.status === "completed" || run.status === "failed" || run.status === "cancelled") {
    view.status = run.status;
    if (run.status === "failed") view.error = "Mico run failed.";
    const usage = await readDeliveryUsage(prisma, {
      spaceId: delivery.spaceId, userId: delivery.userId, botId: delivery.botId, runId: run.id,
    });
    if (usage) view.usage = usage;
  }
  if (isLeadflowDecisionWait(run.checkpoint)) return view;
  if (run.status === "completed" && run.checkpoint?.startsWith("leadflow-chosen:")) {
    const choice = run.checkpoint.slice("leadflow-chosen:".length);
    if (choice === "auto" || choice === "manual" || choice === "paused") view.ownerDecision = choice;
    return view;
  }
  if (run.status === "waiting_input" && await ordinaryQuestion(prisma, view)) view.waitingFor = "question";
  if (run.status === "completed") {
    const message = await prisma.message.findFirst({
      where: { runId: run.id, threadId: delivery.threadId, role: "bot" },
      orderBy: { seq: "desc" },
      select: { blocks: true },
    });
    const parsed = MessageBlock.array().safeParse(message?.blocks);
    if (parsed.success) {
      const text = parsed.data.flatMap((block) => block.kind === "text" ? [block.text] : []).join("\n").trim();
      if (text) view.answer = redactScriptText(text).slice(0, MICO_SCRIPT_ANSWER_MAX_LENGTH);
    }
  }
  return view;
}

export function mountMicoScriptsHttp(app: Hono, deps: MicoScriptsDeps) {
  const { prisma } = deps;
  app.post("/api/v1/micos/:botId/attachments", async (c) => {
    c.header("cache-control", "private, no-store");
    const botId = c.req.param("botId");
    const scope = await authenticateMicoScript(prisma, botId, c.req.header("authorization"));
    const unavailable = () => c.json({ error: "Mico unavailable" }, 404);
    const artifacts = deps.artifacts;
    if (!scope || !artifacts) return unavailable();
    const name = uploadName(c.req.header("x-attachment-name"));
    const checksum = c.req.header("x-attachment-sha256");
    const mimeType = c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (!name || !mimeType || !checksum || !/^[a-f0-9]{64}$/.test(checksum)) {
      return c.json({ error: "Invalid attachment headers" }, 400);
    }
    try {
      validateAttachmentMimeType(mimeType);
      const bytes = await readBoundedBytes(c.req.raw, MICO_SCRIPT_ATTACHMENT_MAX_BYTES);
      if (bytes === null) return c.json({ error: "Attachment too large" }, 413);
      if (bytes.length === 0 || createHash("sha256").update(bytes).digest("hex") !== checksum) {
        return c.json({ error: "Attachment checksum mismatch or empty body" }, 422);
      }
      const uploadKey = createHash("sha256").update(JSON.stringify([name, mimeType, checksum])).digest("hex");
      const artifact = await runAsTenant(scope, () => storeInboundAttachment(
        { prisma, artifacts, maxUploadSizeBytes: MICO_SCRIPT_ATTACHMENT_MAX_BYTES }, scope,
        {
          botId,
          clientNonce: `${SCRIPT_UPLOAD_PREFIX}${scope.id}:${uploadKey}`,
          attachment: { name, mimeType, size: bytes.length, fetch: async () => bytes },
          beforeCreate: async (tx) => {
            const token = await lockMicoScriptCredential(tx, scope);
            if (!token) throw new MicoScriptAdmission("unavailable");
            const count = await tx.artifact.count({
              where: {
                ...attachmentOwner(scope), clientNonce: { startsWith: SCRIPT_UPLOAD_PREFIX },
                createdAt: { gt: new Date(Date.now() - 60 * 60 * 1000) },
              },
            });
            if (count >= token.settings.requestsPerHour) throw new MicoScriptAdmission("rate_limit");
          },
        },
      ));
      return c.json({ id: artifact.id, name: artifact.name, mimeType: artifact.mimeType, size: artifact.size, sha256: checksum }, 201);
    } catch (error) {
      if (error instanceof AttachmentValidationError) return c.json({ error: "Invalid attachment" }, 422);
      if (!(error instanceof MicoScriptAdmission)) throw error;
      if (error.kind === "rate_limit") return c.json({ error: "Hourly upload limit reached" }, 429, { "retry-after": "3600" });
      return unavailable();
    }
  });

  app.get("/api/v1/micos/:botId", async (c) => {
    c.header("cache-control", "private, no-store");
    const botId = c.req.param("botId");
    const scope = await authenticateMicoScript(prisma, botId, c.req.header("authorization"));
    const unavailable = () => c.json({ error: "Mico unavailable" }, 404);
    if (!scope) return unavailable();
    return runAsTenant(scope, async () => {
      const owner = { botId, spaceId: scope.spaceId, userId: scope.userId };
      const mico = await prisma.bot.findFirst({
        where: { id: botId, spaceId: owner.spaceId, userId: owner.userId, archivedAt: null },
        select: { id: true, name: true },
      });
      if (!mico) return unavailable();
      const routines = await prisma.routine.findMany({
        where: owner,
        select: { id: true, name: true, active: true },
        orderBy: [{ name: "asc" }, { id: "asc" }],
      });
      return c.json({
        mico, routines, requestsPerHour: scope.requestsPerHour, leadflowDecisions: true,
        ...(deps.artifacts ? { attachmentUpload: { maxBytes: MICO_SCRIPT_ATTACHMENT_MAX_BYTES, maxCount: MICO_SCRIPT_ATTACHMENT_MAX_COUNT } } : {}),
      } satisfies MicoScriptInfo);
    });
  });

  app.on("POST", ["/api/v1/micos/:botId/messages", "/api/v1/micos/:botId/routines/:routineId/run"], async (c) => {
    c.header("cache-control", "private, no-store");
    const botId = c.req.param("botId");
    const scope = await authenticateMicoScript(prisma, botId, c.req.header("authorization"));
    const unavailable = () => c.json({ error: "Mico unavailable" }, 404);
    if (!scope) return unavailable();
    const raw = await readBoundedBody(c.req.raw, MICO_SCRIPT_MAX_BODY_BYTES);
    if (raw === null) return c.json({ error: "Payload too large" }, 413);
    let json: unknown;
    try { json = JSON.parse(raw); } catch { return c.json({ error: "Invalid JSON" }, 400); }
    const routineId = c.req.param("routineId");
    let input: MicoScriptRunInput;
    if (routineId !== undefined) {
      if (routineId.length > 128) return unavailable();
      const parsed = MicoScriptRoutineRunInputSchema.safeParse(json);
      if (!parsed.success) return c.json({ error: "Invalid routine request" }, 400);
      input = { kind: "routine", routineId, ...parsed.data };
    } else {
      const parsed = MicoScriptMessageInputSchema.safeParse(json);
      if (!parsed.success) return c.json({ error: "Invalid message" }, 400);
      if (parsed.data.leadflowDecision && (!parsed.data.clientMessageId || parsed.data.conversation !== "new" ||
          parsed.data.attachmentIds || parsed.data.text.length > 600)) return c.json({ error: "Invalid decision" }, 400);
      input = { kind: "message", ...parsed.data };
    }
    return runAsTenant(scope, async () => {
      // Script tokens create unattended runs. The text cannot confer the privileges of an owner message.
      const prompt = input.kind === "message"
        ? input.leadflowDecision ? "Leadflow · Decisión de LinkedIn" : formatUntrustedDeliveryPayload("[Mico Script message]", { text: input.text }) : "";
      try {
        const blocks: MessageBlock[] = [{ kind: "text", text: prompt }];
        if (input.kind === "message" && input.attachmentIds) {
          const ids = input.attachmentIds;
          const rows = await prisma.artifact.findMany({
            where: {
              ...attachmentOwner(scope), id: { in: ids },
              clientNonce: { startsWith: `${SCRIPT_UPLOAD_PREFIX}${scope.id}:` },
            },
            select: { id: true, name: true, mimeType: true, size: true },
          });
          if (rows.length !== ids.length) return c.json({ error: "Attachment unavailable" }, 404);
          const byId = new Map(rows.map((row) => [row.id, row]));
          blocks.push(...ids.map((id) => messageBlockForArtifact(byId.get(id)!)));
        }
        const sent = await deps.events.sendUserMessage({
          botId, spaceId: scope.spaceId, userId: scope.userId, threadId: "",
          blocks, prompt, trigger: "webhook",
          linkMessageToRun: true, script: { credential: scope, input },
        });
        const card = input.kind === "message" && input.leadflowDecision;
        if (!card && sent.runId && sent.taskId) await deps.jobs.enqueue(runContinueJob(sent.runId)).catch((error) => {
          getLogger().error("Mico Script delivery enqueue failed", error);
        });
        const delivery = sent.scriptDeliveryId ? await deliveryStatus(prisma, scope, sent.scriptDeliveryId) : null;
        if (card && delivery?.conversationId && delivery.runId && deps.notifications) {
          const bot = await prisma.bot.findFirst({ where: { id: botId, spaceId: scope.spaceId, userId: scope.userId },
            select: { notifyOnFinish: true, name: true } });
          if (bot?.notifyOnFinish) await deps.notifications.send({
            kind: "help", title: "Leadflow · LinkedIn", body: `${bot.name} necesita tu decisión.`,
            botId, threadId: delivery.conversationId, taskThreadId: delivery.conversationId, taskConversation: true,
          }, { operationId: "notify", traceId: botId, runId: delivery.runId, spaceId: scope.spaceId,
            userId: scope.userId, botId, signal: AbortSignal.timeout(3500) })
            .catch(() => getLogger().warn("Leadflow push unavailable"));
        }
        return delivery ? c.json({ ...delivery, duplicate: false }, 202) : unavailable();
      } catch (error) {
        if (!(error instanceof MicoScriptAdmission)) throw error;
        if (error.kind === "duplicate" && error.deliveryId) {
          const delivery = await deliveryStatus(prisma, scope, error.deliveryId);
          return delivery ? c.json({ ...delivery, duplicate: true }, 202) : unavailable();
        }
        if (error.kind === "rate_limit") {
          return c.json({ error: "Hourly request limit reached" }, 429, { "retry-after": String(error.retryAfter ?? 1) });
        }
        if (error.kind === "conflict") return c.json({ error: "Retry key already in use" }, 409);
        return unavailable();
      }
    });
  });

  app.get("/api/v1/micos/:botId/deliveries/:id", async (c) => {
    c.header("cache-control", "private, no-store");
    const scope = await authenticateMicoScript(prisma, c.req.param("botId"), c.req.header("authorization"));
    const id = c.req.param("id");
    const delivery = scope && id.length <= 128
      ? await runAsTenant(scope, () => deliveryStatus(prisma, scope, id))
      : null;
    return delivery ? c.json(delivery) : c.json({ error: "Mico unavailable" }, 404);
  });

  app.get("/api/v1/micos/:botId/pending", async (c) => {
    c.header("cache-control", "private, no-store");
    const scope = await authenticateMicoScript(prisma, c.req.param("botId"), c.req.header("authorization"));
    if (!scope) return c.json({ error: "Mico unavailable" }, 404);
    return runAsTenant(scope, async () => {
      const pending: MicoScriptPending = { questions: [], inMycellios: [] };
      for (const row of await listWaitingMicoScripts(prisma, scope)) {
        const delivery = await deliveryStatus(prisma, scope, row.id);
        if (delivery?.status !== "waiting") continue;
        const question = delivery.waitingFor === "question" && await ordinaryQuestion(prisma, delivery);
        if (question) pending.questions.push(question);
        else pending.inMycellios.push({ deliveryId: delivery.id, since: delivery.createdAt });
      }
      return c.json(pending);
    });
  });

  app.post("/api/v1/micos/:botId/questions/:id/answer", async (c) => {
    c.header("cache-control", "private, no-store");
    const scope = await authenticateMicoScript(prisma, c.req.param("botId"), c.req.header("authorization"));
    const id = c.req.param("id");
    const unavailable = () => c.json({ error: "Mico unavailable" }, 404);
    if (!scope || id.length > 128) return unavailable();
    const raw = await readBoundedBody(c.req.raw, MICO_SCRIPT_MAX_BODY_BYTES);
    if (raw === null) return c.json({ error: "Payload too large" }, 413);
    let json: unknown;
    try { json = JSON.parse(raw); } catch { return c.json({ error: "Invalid JSON" }, 400); }
    const parsed = MicoScriptAnswerInputSchema.safeParse(json);
    if (!parsed.success) return c.json({ error: "Invalid answer" }, 400);
    return runAsTenant(scope, async () => {
      const [target] = await findMicoScriptQuestionDelivery(prisma, scope, id);
      if (!target) return unavailable();
      const accepted = await deps.events.answerRunInput({
        spaceId: scope.spaceId, threadId: target.threadId, runId: target.runId, messageId: id,
        answeredByUserId: scope.userId, answer: parsed.data.answer,
        script: { credential: scope, deliveryId: target.id },
      });
      if (!accepted) return unavailable();
      await deps.jobs.enqueue(runContinueJob(target.runId)).catch((error) => {
        getLogger().error("Mico Script answer enqueue failed", error);
      });
      return c.json({ ok: true });
    });
  });
}
