import { randomUUID } from "node:crypto";
import { spaceRoleOf, type Actor } from "@mycellios/contracts";
import { runAsTenant, type Prisma } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { ORPCError } from "@orpc/server";
import type { Hono } from "hono";
import { z } from "zod";
import {
  CLOUD_APP_TTL_MS,
  type CloudAppBinding,
  type CloudAppEnd,
  type CloudAppRelay,
  type CloudAppState,
} from "../../../packages/adapters/src/cloud-app-session.js";
import {
  CLOUD_APP_RUN_PREFIX,
  CLOUD_APP_SIGNATURE_CONTEXT,
  appUnavailable,
  cloudAppEnvelope,
  type CloudAppClient,
  type CloudAppWorkerRequest,
} from "../../../packages/adapters/src/cloud-app-chat.js";
import {
  desktopRelayKey,
  verifyDesktopRelay,
} from "../../../packages/adapters/src/desktop-relay.js";
import { readBoundedBody } from "./http-body.js";
import type { RouterDeps } from "./router.js";
import { stopThreadRuns, type ThreadTarget } from "./thread-target.js";

type Target = Extract<ThreadTarget, { kind: "bot" }>;
type Dependencies = Pick<RouterDeps, "prisma" | "jobs" | "sandbox" | "events">;
const kind = "cloud_app_request";
const key = (runId: string) => `${kind}:${runId}`;
const receipt = z.strictObject({
  deviceKey: z.string(),
  deviceName: z.string(),
  expiresAt: z.number(),
});
const terminal = z.enum([
  "revoked",
  "expired",
  "stopped",
  "disconnected",
  "completed",
  "declined",
  "unavailable",
]);
const textBlock = z.tuple([z.object({ kind: z.literal("text"), text: z.string() })]);
const marker = (messageId: string) => CLOUD_APP_RUN_PREFIX + messageId;

type Live = {
  binding: CloudAppBinding;
  actor: Actor;
  target: Target;
  loginId: string;
  prompt: string;
  deviceName: string;
  state: CloudAppState;
  abort: AbortController;
  ready: Promise<void>;
  release: () => void;
  deadline?: NodeJS.Timeout;
  watcher?: NodeJS.Timeout;
  windowId?: string;
  ref?: string;
  dispatched: Set<string>;
  busy: boolean;
};

export function isCloudChat(
  target: ThreadTarget,
  actor: Actor,
  threadId: string,
): target is Target {
  if (
    target.kind !== "bot" ||
    target.memberUserId ||
    target.projectSessionId ||
    target.threadId !== threadId
  )
    return false;
  const { bot } = target;
  const thread = bot.thread;
  return Boolean(
    thread &&
      thread.id === threadId &&
      thread.botId === bot.id &&
      !thread.groupId &&
      !thread.memberUserId &&
      !thread.externalConversationId &&
      !thread.branchedFromThreadId &&
      !thread.projectKey &&
      !thread.taskKey &&
      !thread.taskBotId &&
      !thread.archivedAt &&
      !thread.deleteAfter &&
      thread.userId === actor.userId &&
      thread.spaceId === actor.spaceId &&
      bot.userId === actor.userId &&
      bot.spaceId === actor.spaceId &&
      !bot.archivedAt &&
      bot.agentEngine === "pi" &&
      bot.computer &&
      ["docker", "boat"].includes(bot.computer.kind),
  );
}

// The device returns per-session aliases, never Windows handles or native element IDs.
const windowId = z.string().regex(/^w-\d{1,20}$/);
const windowList = z.tuple([
  z.strictObject({
    id: windowId,
    app: z.string().regex(/^notepad(?:\.exe)?$/i),
    title: z.string().min(1).max(200),
  }),
]);
const projection = z.strictObject({
  windowId,
  elements: z
    .array(
      z.strictObject({
        ref: z.string().regex(/^@[a-z0-9]{4,64}:e\d{1,6}$/),
        role: z.literal("document"),
        value: z.string().max(4000),
        actions: z.tuple([z.literal("set_value")]),
      }),
    )
    .max(1),
});

/** Receipts survive a restart for the owner's draft. Grants, references and approvals do not. */
export class CloudAppSessions {
  private readonly live = new Map<string, Live>();
  private relay?: CloudAppRelay;
  constructor(private readonly deps: Dependencies) {}

  connect(relay: CloudAppRelay) {
    this.relay = relay;
  }

  async status(actor: Actor, target: Target) {
    const stored = await this.deps.prisma.externalEffect.findFirst({
      where: {
        kind,
        spaceId: actor.spaceId,
        run: {
          userId: actor.userId,
          botId: target.botId,
          threadId: target.threadId,
          trigger: "user",
        },
      },
      select: {
        runId: true,
        status: true,
        request: true,
        run: { select: { status: true, sourceMessage: { select: { blocks: true } } } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    const devices = this.relay?.cloudAppDevices(actor) ?? [];
    const meta = receipt.safeParse(stored?.request);
    if (!stored || !meta.success) return { available: Boolean(this.relay), devices, session: null };
    const current = this.live.get(stored.runId);
    const prompt = textBlock.safeParse(stored.run.sourceMessage?.blocks);
    const state: CloudAppState =
      current?.state ??
      terminal.safeParse(stored.status.slice(kind.length + 1)).data ??
      (stored.run.status === "completed"
        ? "completed"
        : stored.run.status === "cancelled"
          ? "stopped"
          : meta.data.expiresAt <= Date.now()
            ? "expired"
            : "disconnected");
    return {
      available: Boolean(this.relay),
      devices,
      session: {
        ...meta.data,
        runId: stored.runId,
        state,
        ...(prompt.success && state !== "completed" ? { prompt: prompt.data[0].text } : {}),
      },
    };
  }

  async admission(
    actor: Actor,
    loginId: string,
    target: Target,
    deviceKey: string,
    prompt: string,
    previousRunId?: string,
  ) {
    const devices = this.relay?.cloudAppDevices(actor).filter((d) => d.deviceKey === deviceKey);
    if (devices?.length !== 1)
      throw new ORPCError("CONFLICT", {
        message: "The selected PC is not available. Keep your draft.",
      });
    // The previous API process may have disappeared with the only live grant while
    // the card was still pending. Only a new, deliberate send can retire that exact
    // orphan. Reading status or restoring a draft never schedules, resumes or cancels.
    if (previousRunId && !this.live.has(previousRunId))
      await this.stop(actor, target, previousRunId);
    const deviceName = devices[0]!.name;
    const expiresAt = Date.now() + CLOUD_APP_TTL_MS;
    return {
      record: async (tx: Prisma.TransactionClient, runId: string) => {
        await tx.externalEffect.create({
          data: {
            spaceId: actor.spaceId,
            kind,
            idempotencyKey: key(runId),
            runId,
            status: `${kind}:pending`,
            request: { deviceKey, deviceName, expiresAt },
          },
        });
      },
      start: (runId: string, sourceMessageId: string) => {
        const binding: CloudAppBinding = {
          sessionId: randomUUID(),
          userId: actor.userId,
          spaceId: actor.spaceId,
          botId: target.botId,
          threadId: target.threadId,
          sourceMessageId,
          runId,
          deviceKey,
          expiresAt,
        };
        let release!: () => void;
        const live: Live = {
          actor,
          loginId,
          target,
          binding,
          deviceName,
          prompt,
          state: "pending",
          ready: new Promise<void>((resolve) => {
            release = resolve;
          }),
          release,
          abort: new AbortController(),
          dispatched: new Set(),
          busy: false,
        };
        this.live.set(runId, live);
        live.deadline = setTimeout(
          () => void this.end(live, "expired"),
          Math.max(0, expiresAt - Date.now()),
        );
        live.deadline.unref();
        this.watch(live);
        void this.open(live).catch(() => this.end(live, "disconnected"));
      },
    };
  }

  // Both the live run and the initiating login must still exist. The worker cannot
  // substitute another turn, computer, task, member or lease after approval.
  private async valid(live: Live, worker?: CloudAppWorkerRequest): Promise<boolean> {
    const b = live.binding;
    if (live.abort.signal.aborted || Date.now() >= b.expiresAt) return false;
    const { prisma } = this.deps;
    const [run, login, member] = await runAsTenant(b, () =>
      Promise.all([
        prisma.run.findFirst({
          where: {
            id: b.runId,
            userId: b.userId,
            spaceId: b.spaceId,
            botId: b.botId,
            threadId: b.threadId,
            sourceMessageId: b.sourceMessageId,
            clientNonce: marker(b.sourceMessageId),
            trigger: "user",
            requestedByUserId: null,
            routineId: null,
            retryOfRunId: null,
            cloudComputerId: null,
            OR: [{ pcAwayBackup: null }, { pcAwayBackup: false }],
            task: { paused: false },
            bot: {
              userId: b.userId,
              spaceId: b.spaceId,
              archivedAt: null,
              agentEngine: "pi",
              computer: { is: { kind: { in: ["boat", "docker"] } } },
            },
            thread: {
              botId: b.botId,
              userId: b.userId,
              spaceId: b.spaceId,
              archivedAt: null,
              deleteAfter: null,
              taskBotId: null,
              taskKey: null,
              projectKey: null,
              branchedFromThreadId: null,
              memberUserId: null,
              externalConversationId: null,
              groupId: null,
            },
            sourceMessage: {
              threadId: b.threadId,
              runId: b.runId,
              role: "user",
              authorUserId: null,
              botId: null,
            },
            ...(worker
              ? {
                  status: "running",
                  leaseOwner: worker.leaseOwner,
                  leaseFence: worker.leaseFence,
                  leaseExpiresAt: { gt: new Date() },
                }
              : {}),
          },
          select: {
            status: true,
            sourceMessage: { select: { blocks: true } },
            leaseExpiresAt: true,
          },
        }),
        prisma.session.findFirst({
          where: { id: live.loginId, userId: b.userId, expiresAt: { gt: new Date() } },
          select: { id: true },
        }),
        prisma.spaceMember.findUnique({
          where: { spaceId_userId: { spaceId: b.spaceId, userId: b.userId } },
          select: { role: true },
        }),
      ]),
    );
    if (live.abort.signal.aborted) return false;
    const text = textBlock.safeParse(run?.sourceMessage?.blocks);
    if (
      !login ||
      !member ||
      spaceRoleOf(member.role) !== "owner" ||
      !text.success ||
      text.data[0].text !== live.prompt ||
      !run ||
      !["queued", "leased", "running", "waiting_input"].includes(run.status) ||
      (["leased", "running"].includes(run.status) &&
        (!run.leaseExpiresAt || run.leaseExpiresAt.getTime() <= Date.now()))
    ) {
      await this.end(
        live,
        run?.status === "completed"
          ? "completed"
          : run?.status === "cancelled"
            ? "stopped"
            : "revoked",
      );
      return false;
    }
    if (Date.now() >= b.expiresAt) {
      await this.end(live, "expired");
      return false;
    }
    return true;
  }

  private watch(live: Live) {
    live.watcher = setTimeout(() => {
      void this.valid(live)
        .then((ok) => {
          if (ok) this.watch(live);
        })
        .catch(() => this.end(live, "disconnected"));
    }, 1_000);
    live.watcher.unref();
  }

  private async open(live: Live) {
    if (!this.relay || !(await this.valid(live))) return this.end(live, "unavailable");
    const reply = await this.relay.cloudAppRequest(
      live.actor,
      {
        ...live.binding,
        kind: "open",
        botName: live.target.bot.name,
        deviceName: live.deviceName,
        prompt: live.prompt,
      },
      live.abort.signal,
      (reason) => void this.end(live, reason),
    );
    if (!reply.ok) return this.end(live, reply.ended ?? "declined");
    if (!(await this.valid(live))) return;
    live.state = "active";
    live.release();
  }

  readonly request: CloudAppClient = async (request, signal) => {
    const live = this.live.get(request.runId);
    if (!this.relay || !live || live.busy || signal.aborted) return appUnavailable();
    const b = live.binding;
    if (
      request.userId !== b.userId ||
      request.spaceId !== b.spaceId ||
      request.botId !== b.botId ||
      request.threadId !== b.threadId ||
      request.sourceMessageId !== b.sourceMessageId
    )
      return appUnavailable();
    live.busy = true;
    const cancelled = () => void this.end(live, "stopped");
    signal.addEventListener("abort", cancelled, { once: true });
    try {
      const { action } = request;
      if (action.op === "ready") await live.ready;
      if (live.state !== "active" || !(await this.valid(live, request))) return appUnavailable();
      if (action.op === "ready") return { ok: true, data: { deviceName: live.deviceName } };
      if (action.op === "canPropose" || action.op === "act") {
        if (live.ref !== action.ref)
          return {
            ok: false,
            code: "stale_ref",
            error: "Read the window again.",
            newSnapshot: true,
          };
        if (action.op === "canPropose") return { ok: true, data: null };
        const { effectId, ref, text } = action;
        const claimed = await runAsTenant(b, () =>
          this.deps.prisma.externalEffect.findFirst({
            where: {
              id: effectId,
              kind: "pc_act",
              runId: b.runId,
              spaceId: b.spaceId,
              status: "executing",
              request: { equals: { ref, text, action: "set_value" } },
            },
            select: { id: true },
          }),
        );
        if (!claimed || live.dispatched.has(effectId) || !(await this.valid(live, request)))
          return appUnavailable();
        live.dispatched.add(effectId);
        live.ref = undefined;
      }
      if (action.op === "snapshot") {
        live.ref = undefined;
        if (!live.windowId || live.windowId !== action.windowId) return appUnavailable();
      }
      const call =
        action.op === "act"
          ? { op: action.op, ref: action.ref, text: action.text, action: action.action }
          : action;
      const reply = await this.relay.cloudAppRequest(
        live.actor,
        { ...b, kind: "call", call },
        live.abort.signal,
        (reason) => void this.end(live, reason),
      );
      if (!reply.ok && reply.ended) await this.end(live, reply.ended);
      if (!(await this.valid(live, request))) return appUnavailable();
      if (action.op === "windows" && reply.ok) {
        const [window] = windowList.parse(reply.data);
        if (live.windowId && live.windowId !== window.id) throw new Error("Desktop window changed");
        live.windowId = window.id;
        return { ok: true, data: [window] };
      }
      if (action.op === "snapshot" && reply.ok) {
        const tree = projection.parse(reply.data);
        if (tree.windowId !== live.windowId) throw new Error("Desktop window changed");
        live.ref = tree.elements[0]?.ref;
        return { ok: true, data: tree };
      }
      if (action.op === "act" && (!reply.ok || reply.confirmed !== true)) {
        // A lost or unverified acknowledgement is not permission to apply the edit twice.
        const ended = !reply.ok && reply.code === "DECLINED" ? "declined" : "unavailable";
        await this.end(live, ended);
        return {
          ok: false,
          ended,
          code: "unconfirmed",
          error: "Check the document on the PC before doing anything else.",
          retry: "unsafe",
        };
      }
      return reply.ok
        ? { ok: true, confirmed: true, data: { verified: true } }
        : { ok: false, code: "unavailable", error: "The selected document could not be verified." };
    } catch {
      await this.end(live, "disconnected");
      return appUnavailable();
    } finally {
      signal.removeEventListener("abort", cancelled);
      live.busy = false;
    }
  };

  async stop(actor: Actor, target: Target, runId?: string) {
    for (const live of this.live.values()) {
      const b = live.binding;
      if (
        b.userId === actor.userId &&
        b.spaceId === actor.spaceId &&
        b.threadId === target.threadId &&
        b.botId === target.botId &&
        (!runId || b.runId === runId)
      )
        await this.end(live, "stopped");
    }
    if (runId) {
      // A restarted server has no live grant. It can still cancel this exact orphaned turn.
      const receipt = await this.deps.prisma.externalEffect.findFirst({
        where: {
          kind,
          runId,
          spaceId: actor.spaceId,
          run: {
            botId: target.botId,
            threadId: target.threadId,
            userId: actor.userId,
            clientNonce: { startsWith: CLOUD_APP_RUN_PREFIX },
            status: { in: ["queued", "running", "leased", "waiting_input"] },
          },
        },
        select: { runId: true },
      });
      if (receipt) await stopThreadRuns(this.deps, actor, target, [receipt.runId]);
    }
  }

  private async end(live: Live, state: CloudAppEnd) {
    if (live.abort.signal.aborted) return;
    const { binding: b, actor, target } = live;
    live.state = state;
    live.abort.abort();
    live.release();
    clearTimeout(live.deadline);
    clearTimeout(live.watcher);
    live.ref = undefined;
    this.live.delete(b.runId);
    const notice = this.relay
      ?.cloudAppRequest(
        actor,
        { ...b, kind: "close", reason: state },
        AbortSignal.timeout(3_000),
        () => {},
      )
      .catch(() => undefined);
    try {
      await runAsTenant(b, async () => {
        await Promise.all([
          this.deps.prisma.externalEffect.updateMany({
            where: {
              kind,
              idempotencyKey: key(b.runId),
              runId: b.runId,
              spaceId: b.spaceId,
              status: `${kind}:pending`,
            },
            data: { status: `${kind}:${state}` },
          }),
          state !== "completed" && stopThreadRuns(this.deps, actor, target, [b.runId]),
        ]);
      });
    } catch {
      getLogger().warn("cloud apps session closed; receipt unavailable");
    }
    await notice;
  }

  close() {
    return Promise.all([...this.live.values()].map((live) => this.end(live, "disconnected")));
  }
}

export function mountCloudAppWorker(
  app: Hono,
  sessions: Pick<CloudAppSessions, "request">,
  secret: string,
) {
  const used = new Map<string, number>();
  const key = desktopRelayKey(secret);
  app.post("/api/desktop-relay/internal/cloud-apps", async (c) => {
    c.header("cache-control", "no-store");
    const body = await readBoundedBody(c.req.raw, 32 * 1024);
    if (
      body === null ||
      !verifyDesktopRelay(
        key,
        c.req.header("x-desktop-time") ?? "",
        CLOUD_APP_SIGNATURE_CONTEXT + body,
        c.req.header("x-desktop-signature") ?? "",
      )
    )
      return c.json({ error: "Unauthorized" }, 401);
    let input: z.infer<typeof cloudAppEnvelope>;
    try {
      input = cloudAppEnvelope.parse(JSON.parse(body));
    } catch {
      return c.json({ error: "Invalid request" }, 400);
    }
    const now = Date.now();
    for (const [nonce, expiry] of used) if (expiry < now) used.delete(nonce);
    if (used.has(input.nonce) || used.size >= 10_000)
      return c.json({ error: "Duplicate request" }, 409);
    used.set(input.nonce, now + 60_000);
    return c.json(await sessions.request(input.request, c.req.raw.signal));
  });
}
