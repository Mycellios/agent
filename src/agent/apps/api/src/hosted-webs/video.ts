import { randomUUID } from "node:crypto";
import {
  type Actor,
  HOSTED_WEB_VIDEO_LIMITS,
  type HostedWebCallError,
  type HostedWebCallResult,
  type HostedWebVideoStatus,
} from "@mycellios/contracts";
import { type PrismaClient, runAsTenant } from "@mycellios/db";
import { ORPCError } from "@orpc/server";
import { type DemoVideoCall, demoVideoEnabled, type demoVideoGateway, parseScreenplay } from "../demo-video-gateway.js";
import { type AppTarget, requireAppCapability } from "./data.js";
import { minuteRateLimit } from "./viewer-home.js";

/**
 * `video` (specs/hosted-web-platform/spec.md). Off unless MYCELLIOS_HOSTED_WEB_VIDEO_ENABLED=true
 * and the recorder itself is on (demoVideoEnabled). A known viewer with `interact` or more asks
 * the Credit-billed demo recorder for a narrated video of a public site. The server owns the
 * purchase: it validates the screenplay with the Mico tool's schema, mints the purchase key,
 * saves it BEFORE anything is sent, and recovers only by reading status. The page sees a
 * recording id, never the key, the quote token or the viewer's Mycellios credentials.
 */
export function hostedWebVideoEnabled(env: Record<string, string | undefined>): boolean {
  return env.MYCELLIOS_HOSTED_WEB_VIDEO_ENABLED === "true" && demoVideoEnabled(env);
}

export type HostedWebVideoDeps = {
  available: boolean;
  call: ReturnType<typeof demoVideoGateway>;
  now?: () => number;
};
/** Who is asking: the actor is the pinned viewer; headers let an SSO viewer's token be read. */
export type VideoCaller = { actor: Actor; headers?: Headers; signal?: AbortSignal };

const PREFIX = "_mycellios/video/";
/** Everything needed to repeat the one purchase unchanged. Saved before the execute is sent. */
type Recording = {
  key: string;
  input: Record<string, unknown>;
  quoteToken: string;
  expiresAt: number;
  savedAt: number;
  /** The same execute is repeated at most once, and only while the quote is valid. */
  resent: boolean;
  format: string;
};
const MESSAGES: Partial<Record<HostedWebCallError, string>> = {
  unavailable: "Video recording is not available here.",
  rate_limited: "Too many recordings. Release an earlier one or try again in a minute.",
  insufficient_credits: "Not enough Credits. Add Credits in Mycellios to continue.",
  invalid: "This screenplay cannot be recorded. Nothing was sent or charged.",
  not_found: "That recording is no longer available.",
  failed: "The recording could not be completed.",
};
const refuse = (error: HostedWebCallError, message?: string): HostedWebCallResult => ({
  ok: false,
  error,
  message: message ?? MESSAGES[error] ?? "The request failed.",
});
const done = (result: Record<string, unknown>): HostedWebCallResult => ({ ok: true, result: result as never });
/** Errors the API raises before anything reaches the service: no purchase can exist. */
const NOTHING_SENT = new Set(["BAD_REQUEST", "FORBIDDEN", "UNAUTHORIZED", "PRECONDITION_FAILED"]);
const codeOf = (error: unknown) => (error instanceof ORPCError ? error.code : "");

/** Why the recorder refused, in words a page can show. */
function recorderRefusal(code: unknown, detail: unknown): HostedWebCallResult {
  const text = typeof detail === "string" ? detail.slice(0, 300) : "";
  switch (code) {
    case "insufficient_contribution_credits":
      return refuse("insufficient_credits");
    case "demo_video_too_long":
      return refuse("invalid", "This recording would run longer than the recorder's limit. Shorten the scenes, actions or voiceover.");
    case "demo_video_rejected":
      return refuse("invalid", text ? `The recorder could not use this site or screenplay: ${text}` : "The recorder could not use this site or screenplay.");
    case "demo_video_busy":
      return refuse("rate_limited", "The recorder is busy right now. Try again in a few minutes.");
    case "demo_video_unavailable":
      return refuse("unavailable", "The recorder is unavailable right now. Try again later.");
    default:
      return refuse("failed", "The price changed or expired. See the price again to continue.");
  }
}

export function hostedWebVideoService(db: PrismaClient, deps: HostedWebVideoDeps) {
  const now = () => deps.now?.() ?? Date.now();
  const quotes = minuteRateLimit(HOSTED_WEB_VIDEO_LIMITS.quotesPerMinute, deps.now);
  const starts = minuteRateLimit(HOSTED_WEB_VIDEO_LIMITS.startsPerMinute, deps.now);
  const reads = minuteRateLimit(HOSTED_WEB_VIDEO_LIMITS.readsPerMinute, deps.now);
  const files = minuteRateLimit(HOSTED_WEB_VIDEO_LIMITS.filesPerMinute, deps.now);
  const statuses = minuteRateLimit(HOSTED_WEB_VIDEO_LIMITS.readsPerMinute, deps.now);
  /** Purchases whose execute is in flight in this process: status never repeats those. */
  const sending = new Set<string>();
  const starting = new Set<string>();
  let info: { maxSeconds: number; serviceFeeBasisPoints: number } = {
    maxSeconds: HOSTED_WEB_VIDEO_LIMITS.maxSeconds,
    serviceFeeBasisPoints: 400,
  };

  /** Known viewers with `interact` or more only; an editor's draft preview never spends for them. */
  async function admit(actor: Actor, target: AppTarget): Promise<boolean> {
    if (!deps.available) return false;
    try {
      return await runAsTenant(actor, async () => {
        const { access } = await requireAppCapability(db, actor, target, "video", "interact");
        return access.identified && (!target.preview || access.role === "owner");
      });
    } catch (error) {
      if (error instanceof ORPCError && ["FORBIDDEN", "NOT_FOUND"].includes(error.code)) return false;
      throw error;
    }
  }

  // The purchase records live in the viewer's per-app data rows under a reserved prefix that the
  // page's own `storage` can neither read nor write (data.ts), so the page can never choose a key.
  const scope = (actor: Actor, target: AppTarget) => ({
    siteId: target.id,
    userId: actor.userId,
    spaceId: actor.spaceId,
    preview: target.preview,
  });
  const read = (value: unknown): Recording | null => {
    const stored = (value as { v?: Partial<Recording> } | null)?.v;
    if (
      !stored ||
      typeof stored.key !== "string" ||
      typeof stored.quoteToken !== "string" ||
      !stored.input ||
      typeof stored.input !== "object" ||
      !Number.isFinite(stored.expiresAt) ||
      !Number.isFinite(stored.savedAt)
    )
      return null;
    return stored as Recording;
  };
  type Tx = Pick<PrismaClient, "hostedWebData" | "$queryRaw">;
  const write = async (tx: Tx, actor: Actor, target: AppTarget, record: Recording) => {
    const value = { v: record };
    await tx.hostedWebData.deleteMany({ where: { ...scope(actor, target), key: PREFIX + record.key } });
    await tx.hostedWebData.create({
      data: {
        id: randomUUID(),
        ...scope(actor, target),
        key: PREFIX + record.key,
        value: value as never,
        bytes: Buffer.byteLength(JSON.stringify(value), "utf8"),
      },
    });
  };
  const locked = <T,>(actor: Actor, target: AppTarget, id: string, work: (tx: Tx) => Promise<T>): Promise<T> =>
    db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`web-video:${target.id}:${actor.spaceId}:${actor.userId}:${id}`}, 0))::text`;
      return work(tx as Tx);
    });
  const records = (actor: Actor, target: AppTarget) => ({
    async get(id: string): Promise<Recording | null> {
      const row = await db.hostedWebData.findFirst({
        where: { ...scope(actor, target), key: PREFIX + id },
        select: { value: true },
      });
      return row ? read(row.value) : null;
    },
    /** Replaces the row atomically under the same advisory lock `data.set` uses: a reader sees the old or the new record, never a gap. */
    async put(record: Recording) {
      await locked(actor, target, record.key, (tx) => write(tx, actor, target, record));
    },
    /**
     * The one-time right to repeat the execute: re-reads the row under the lock and flips `resent`
     * only if nobody has yet. True for the single winner, who alone may send it.
     */
    async claimResend(id: string): Promise<boolean> {
      return locked(actor, target, id, async (tx) => {
        const row = await tx.hostedWebData.findFirst({
          where: { ...scope(actor, target), key: PREFIX + id },
          select: { value: true },
        });
        const current = row ? read(row.value) : null;
        if (!current || current.resent) return false;
        await write(tx, actor, target, { ...current, resent: true });
        return true;
      });
    },
    async drop(id: string) {
      await db.hostedWebData.deleteMany({ where: { ...scope(actor, target), key: PREFIX + id } });
    },
    /** Live records, oldest first; those past the service's retention are swept. */
    async all(): Promise<Recording[]> {
      const rows = await db.hostedWebData.findMany({
        where: { ...scope(actor, target), key: { startsWith: PREFIX } },
        select: { key: true, value: true },
      });
      const live: Recording[] = [];
      for (const row of rows) {
        const record = read(row.value);
        if (record && now() - record.savedAt < HOSTED_WEB_VIDEO_LIMITS.retentionMs) live.push(record);
        else await db.hostedWebData.deleteMany({ where: { ...scope(actor, target), key: row.key } });
      }
      return live.sort((a, b) => a.savedAt - b.savedAt);
    },
  });

  type Reply = Record<string, unknown>;
  /** One gateway call; an ORPC failure is returned, not thrown, so callers decide what it proves. */
  async function gateway(caller: VideoCaller, request: Omit<DemoVideoCall, "userId" | "headers" | "signal">) {
    try {
      return { reply: (await deps.call({ ...request, userId: caller.actor.userId, headers: caller.headers, signal: caller.signal })) as Reply };
    } catch (error) {
      return { error: codeOf(error) || "ERROR" };
    }
  }

  /** The service's answer to one status or execute, as the page sees it. Terminal answers drop the record. */
  async function present(reply: Reply, id: string, store: ReturnType<typeof records>): Promise<HostedWebCallResult> {
    if (reply.status === "completed") {
      const response = (reply.response ?? {}) as { seconds?: unknown; formats?: unknown; mycellios?: { creditsMicrounits?: unknown } };
      return done({
        status: "ready",
        seconds: typeof response.seconds === "number" ? response.seconds : 0,
        creditsMicrounits: typeof response.mycellios?.creditsMicrounits === "number" ? response.mycellios.creditsMicrounits : 0,
      });
    }
    if (reply.status === "failed" || reply.status === "not_submitted") {
      await store.drop(id);
      const reason = typeof reply.code === "string" ? reply.code : "";
      return done({ status: reply.status === "failed" ? "failed" : "not_started", ...(reason ? { reason } : {}) });
    }
    return done({ status: "recording" });
  }

  return {
    /** Whether `use("video")` may answer, and the recorder's own limits for the host's price card. */
    async status(caller: VideoCaller, target: AppTarget): Promise<HostedWebVideoStatus> {
      const off = { available: false, ...info };
      if (!statuses(`${target.id}:${caller.actor.userId}`)) return off;
      if (!(await admit(caller.actor, target))) return off;
      const answer = await gateway(caller, { action: "info" });
      if (!answer.reply) return off;
      const maxSeconds = answer.reply.maxSeconds;
      const fee = answer.reply.serviceFeeBasisPoints;
      info = {
        maxSeconds: typeof maxSeconds === "number" && Number.isInteger(maxSeconds) && maxSeconds > 0 ? maxSeconds : info.maxSeconds,
        serviceFeeBasisPoints: typeof fee === "number" && Number.isInteger(fee) && fee >= 0 ? fee : info.serviceFeeBasisPoints,
      };
      return { available: true, ...info };
    },

    /** The fee-inclusive ceiling for this screenplay. Free; nothing is held or reserved. */
    async quote(caller: VideoCaller, target: AppTarget & { screenplay: string }): Promise<HostedWebCallResult> {
      if (!(await admit(caller.actor, target))) return refuse("unavailable");
      if (!quotes(`${target.id}:${caller.actor.userId}`)) return refuse("rate_limited");
      let input: Record<string, unknown>;
      try {
        input = parseScreenplay(target.screenplay);
      } catch {
        return refuse("invalid");
      }
      const answer = await gateway(caller, { action: "quote", payload: input });
      if (!answer.reply) return answer.error === "UNAUTHORIZED" || NOTHING_SENT.has(answer.error ?? "") ? refuse("unavailable") : refuse("failed");
      const reply = answer.reply;
      if (reply.status === "refused") return recorderRefusal(reply.code, reply.message);
      if (!Number.isSafeInteger(reply.maximumMicrounits) || typeof reply.token !== "string" || !reply.token) return refuse("failed");
      return done({
        maximumMicrounits: reply.maximumMicrounits as number,
        expiresAt: Number(reply.expiresAt) || 0,
        token: reply.token,
        // Relative, so a browser whose clock differs from the server's still gets a true deadline.
        ttlMs: Math.max(0, (Number(reply.expiresAt) || 0) - now()),
        seconds: info.maxSeconds,
        serviceFeeBasisPoints:
          typeof reply.serviceFeeBasisPoints === "number" && Number.isInteger(reply.serviceFeeBasisPoints) && reply.serviceFeeBasisPoints >= 0
            ? reply.serviceFeeBasisPoints
            : info.serviceFeeBasisPoints,
      });
    },

    /**
     * The one purchase. The key is minted here and saved before the execute leaves, so a lost
     * answer, a closed tab or a restart is recovered by `poll` reading the same key's status.
     */
    async start(
      caller: VideoCaller,
      target: AppTarget & { screenplay: string; quoteToken: string; expiresAt: number },
    ): Promise<HostedWebCallResult> {
      const { actor } = caller;
      if (!(await admit(actor, target))) return refuse("unavailable");
      const lane = `${target.id}:${actor.userId}`;
      if (starting.has(lane) || !starts(lane)) return refuse("rate_limited");
      let input: Record<string, unknown>;
      try {
        input = parseScreenplay(target.screenplay);
      } catch {
        return refuse("invalid");
      }
      starting.add(lane);
      try {
        return await runAsTenant(actor, async () => {
          const store = records(actor, target);
          if ((await store.all()).length >= HOSTED_WEB_VIDEO_LIMITS.recordings) return refuse("rate_limited");
          const key = randomUUID();
          const saved = now();
          // Guard first: a status read that sees the saved row must also see the send in flight.
          sending.add(key);
          const record: Recording = {
            key,
            input,
            quoteToken: target.quoteToken,
            // A quote lives a minute; never trust a longer claim.
            expiresAt: Math.min(target.expiresAt, saved + 90_000),
            savedAt: saved,
            resent: false,
            format: typeof input.format === "string" ? input.format : "16x9",
          };
          let answer: Awaited<ReturnType<typeof gateway>>;
          try {
            await store.put(record);
            // Not tied to the viewer's connection: a closed tab must not cancel a purchase in flight.
            answer = await gateway(
              { ...caller, signal: undefined },
              { action: "execute", payload: { input, quoteToken: target.quoteToken }, key },
            );
          } finally {
            sending.delete(key);
          }
          if (!answer.reply) {
            if (NOTHING_SENT.has(answer.error ?? "")) {
              await store.drop(key);
              return refuse(answer.error === "BAD_REQUEST" ? "invalid" : "unavailable");
            }
            // The service may have accepted it: only its status under the same key can say.
            return done({ id: key, status: "recording" });
          }
          if (answer.reply.status === "not_submitted") {
            await store.drop(key);
            return recorderRefusal(answer.reply.code, answer.reply.message);
          }
          if (answer.reply.status === "failed") {
            await store.drop(key);
            return recorderRefusal(answer.reply.code, answer.reply.message);
          }
          const shown = await present(answer.reply, key, store);
          return done({ id: key, ...(shown.ok ? (shown.result as Reply) : { status: "recording" }) });
        });
      } finally {
        starting.delete(lane);
      }
    },

    /** This viewer's unreleased recordings for this app, so a reloaded app finds them again. */
    async list(caller: VideoCaller, target: AppTarget): Promise<HostedWebCallResult> {
      if (!(await admit(caller.actor, target))) return refuse("unavailable");
      if (!reads(`${target.id}:${caller.actor.userId}`)) return refuse("rate_limited");
      return runAsTenant(caller.actor, async () => {
        const all = await records(caller.actor, target).all();
        return done({
          recordings: all.map((record) => ({ id: record.key, startedAt: record.savedAt, format: record.format })),
        });
      });
    },

    /**
     * Reads the purchase's status. A service that does not know the key proves nothing while the
     * execute may still be in flight or its answer lost, so the same key, request and quote are sent
     * once more (the service answers with the same purchase, never a second one) while the quote is
     * valid, then status keeps being read for a grace window before it counts as never submitted.
     */
    async poll(caller: VideoCaller, target: AppTarget & { recording: string }): Promise<HostedWebCallResult> {
      const { actor } = caller;
      if (!(await admit(actor, target))) return refuse("unavailable");
      if (!reads(`${target.id}:${actor.userId}`)) return refuse("rate_limited");
      return runAsTenant(actor, async () => {
        const store = records(actor, target);
        const record = await store.get(target.recording);
        if (!record) return refuse("not_found");
        if (sending.has(record.key)) return done({ status: "recording" });
        const answer = await gateway(caller, { action: "status", payload: { idempotencyKey: record.key } });
        // A status the service could not answer is not an answer: keep waiting.
        if (!answer.reply) return done({ status: "recording" });
        if (answer.reply.status !== "not_submitted") return present(answer.reply, record.key, store);
        if (now() < record.expiresAt && !record.resent && !sending.has(record.key) && (await store.claimResend(record.key))) {
          // Only the winner of the claim sends; the guard goes up before any await.
          sending.add(record.key);
          let again: Awaited<ReturnType<typeof gateway>>;
          try {
            again = await gateway(
              { ...caller, signal: undefined },
              { action: "execute", payload: { input: record.input, quoteToken: record.quoteToken }, key: record.key },
            );
          } finally {
            sending.delete(record.key);
          }
          // Only a purchase the service can show leaves the window early: "not submitted" here can
          // still be a race with the first execute (or an expired quote), so it never clears the key.
          if (again.reply && again.reply.status !== "not_submitted") return present(again.reply, record.key, store);
          return done({ status: "recording" });
        }
        if (now() > Math.max(record.expiresAt, record.savedAt) + HOSTED_WEB_VIDEO_LIMITS.graceMs)
          return present(answer.reply, record.key, store);
        return done({ status: "recording" });
      });
    },

    /** The finished MP4 (at most 10 MiB). The service keeps it until `release`. */
    async file(caller: VideoCaller, target: AppTarget & { recording: string }): Promise<HostedWebCallResult> {
      const { actor } = caller;
      if (!(await admit(actor, target))) return refuse("unavailable");
      if (!files(`${target.id}:${actor.userId}`)) return refuse("rate_limited");
      return runAsTenant(actor, async () => {
        const store = records(actor, target);
        const record = await store.get(target.recording);
        if (!record) return refuse("not_found");
        const answer = await gateway(caller, {
          action: "content",
          payload: { idempotencyKey: record.key, format: record.format },
        });
        if (!answer.reply) {
          // The service no longer has it: the purchase is over, so its key must never serve another demo.
          if (answer.error === "NOT_FOUND") {
            await store.drop(record.key);
            return refuse("not_found");
          }
          return refuse("failed", "The video could not be loaded. Try again.");
        }
        return done({ data: answer.reply.data, mediaType: "video/mp4" });
      });
    },

    /** The page holds the file: free the service's copy and forget the key. */
    async release(caller: VideoCaller, target: AppTarget & { recording: string }): Promise<HostedWebCallResult> {
      const { actor } = caller;
      if (!(await admit(actor, target))) return refuse("unavailable");
      if (!reads(`${target.id}:${actor.userId}`)) return refuse("rate_limited");
      return runAsTenant(actor, async () => {
        const store = records(actor, target);
        const record = await store.get(target.recording);
        if (!record) return done({ released: true });
        const answer = await gateway(caller, { action: "done", payload: { idempotencyKey: record.key } });
        if (!answer.reply && answer.error !== "NOT_FOUND")
          return refuse("failed", "The service's copy could not be released yet. Try again.");
        await store.drop(record.key);
        return done({ released: true });
      });
    },
  };
}
