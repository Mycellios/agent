import { createHash } from "node:crypto";
import { z } from "zod";
import { localClock } from "@mycellios/core";
import { AssistanceControls, AssistanceEvent, TimeZoneSchema } from "@mycellios/contracts";
import { appliedModelRole, type Prisma } from "@mycellios/db";

export type Db = Prisma.TransactionClient;
export type Owner = { userId: string; spaceId: string };
export const fingerprint = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const recordId = ({ userId, spaceId }: Owner) => "assistance:" + fingerprint([userId, spaceId]);
export const initial: AssistanceControls = {
  contact: false,
  pace: "normal",
  limit: null,
  reserve: 0,
  mailboxId: null,
};
export const Journal = z.object({
  zone: TimeZoneSchema.optional(),
  version: z.string(),
  controls: AssistanceControls,
  mailboxVersion: z.string().nullable(),
  notice: z
    .object({ id: z.string(), at: z.number(), channel: z.enum(["show", "push"]).optional() })
    .optional(),
  history: z.array(AssistanceEvent),
  deadlines: z
    .array(
      z.object({
        threadId: z.string(),
        id: z.string(),
        hash: z.string(),
        until: z.number(),
      }),
    )
    .max(24)
    .default([]),
  github: z.object({ id: z.string(), version: z.string(), account: z.string().optional() }).optional(),
  watches: z
    .array(
      z.object({
        id: z.string(),
        source: z.string(),
        threadId: z.string(),
        hash: z.string(),
        until: z.number(),
        next: z.number(),
        stopped: z.boolean(),
        failure: z.string().optional(),
        closed: z.boolean().optional(),
        error: z.boolean().optional(),
      }),
    )
    // Inactive decisions expire with their source. Eviction by count would
    // turn stopped or closed links back into active watches on the next scan.
    .refine((rows) => rows.filter((w) => !w.stopped && !w.closed).length <= 5)
    .optional(),
  inbox: z.boolean().optional(),
  owed: z
    .array(z.object({ quote: z.string(), at: z.string(), messageId: z.string(), spanish: z.boolean() }))
    .max(3)
    .optional(),
  personalMail: z.string().optional(),
  signal: z
    .object({
      digest: z.string(),
      events: z.array(z.string()).max(32),
      last: z.number(),
      pending: z.number().optional(),
    })
    .optional(),
  errors: z.number().optional(),
  drafts: z.string().optional(),
  lastManualCheck: z.number().optional(),
  checkRequestedAt: z.number().optional(),
  verification: z.string().optional(),
  checkedAt: z.number().nullable(),
  mailError: z.boolean(),
  failedWaits: z.array(z.string()).max(3).optional(),
  inboxError: z.boolean().optional(),
  proofs: z.array(
    z.object({
      source: z.string(),
      quote: z.string(),
      at: z.string(),
      messageId: z.string(),
    }),
  ),
});
export type Journal = z.infer<typeof Journal>;

// A topic edit must not turn the account or server fallback into a fixed preference.
export function assistanceZone(data: Journal | undefined, timezone: string | null, now: Date) {
  return data?.zone ?? (timezone && localClock(now, timezone)
    ? timezone
    : Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
}

// This encrypted, zero-cost row cannot advance either review cursor. It follows
// the selected main thread's deletion and the same owner RLS as review results.
export async function journal(db: Db, { userId, spaceId }: Owner) {
  const row = await db.localMemoryReview.findFirst({
    where: {
      id: recordId({ userId, spaceId }),
      userId,
      spaceId,
      generation: 2147483647,
      lastSeq: -1,
      status: "completed",
    },
    select: { threadId: true, botId: true, result: true },
  });
  return (
    row && {
      threadId: row.threadId,
      botId: row.botId,
      data: Journal.parse(row.result),
    }
  );
}
export async function modelVersions(db: Db, { userId, spaceId }: Owner) {
  const [main, deployment, credentials] = await Promise.all([
    appliedModelRole(db, { userId, spaceId }, "main"),
    db.deploymentSettings.findUnique({
      where: { id: "default" },
      select: {
        defaultModelProvider: true,
        defaultModelId: true,
        modelCreditsEnabled: true,
      },
    }),
    db.userModelCredential.findMany({
      where: { userId },
      select: { id: true, provider: true, secretId: true },
      orderBy: { id: "asc" },
    }),
  ]);
  return (bot: { id: string; agentEngine: string; modelProvider: string | null; modelId: string | null }) => {
    const provider = bot.modelProvider ?? main.primary?.provider ?? deployment?.defaultModelProvider;
    const model =
      bot.modelId ?? main.primary?.modelId ?? deployment?.defaultModelId ?? provider ?? bot.agentEngine;
    const version = fingerprint([
      bot.id,
      bot.agentEngine,
      bot.modelProvider,
      bot.modelId,
      main,
      deployment,
      credentials.filter((c) => c.provider === provider || c.provider === main.primary?.provider),
    ]);
    return { model, version };
  };
}
export async function allowance(db: Db, { userId, spaceId }: Owner, now: Date) {
  const day = new Date(now);
  day.setUTCHours(0, 0, 0, 0);
  const base = { userId, spaceId, createdAt: { gte: day } };
  const [shared, follow] = await Promise.all([
    db.localMemoryReview.aggregate({
      where: base,
      _sum: { maximumMicrounits: true },
    }),
    db.localMemoryReview.aggregate({
      where: { ...base, generation: { lt: 0 } },
      _sum: { maximumMicrounits: true, chargedMicrounits: true },
    }),
  ]);
  const spent = follow._sum.chargedMicrounits ?? 0;
  return {
    used: shared._sum.maximumMicrounits ?? 0,
    spent,
    held: (follow._sum.maximumMicrounits ?? 0) - spent,
  };
}
export function withinBudget(
  controls: AssistanceControls,
  total: number,
  usage: Awaited<ReturnType<typeof allowance>>,
  extra: number,
) {
  return (
    usage.used + extra <= total - controls.reserve &&
    usage.held + usage.spent + extra <= (controls.limit ?? total)
  );
}
