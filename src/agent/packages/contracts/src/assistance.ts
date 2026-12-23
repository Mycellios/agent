import { z } from "zod";
import { FollowUpSettings } from "./mico-settings.js";

export const AssistanceKind = z.enum(["conflict", "unblocked", "commitment", "waiting", "goal", "idea"]);
export const Pace = z.enum(["quiet", "normal", "active"]);
const credits = z.number().int().min(0).max(100_000);
const id = z.string().min(1).max(200);
export const AssistanceControls = z
  .object({
    contact: z.boolean(),
    pace: Pace,
    mailboxId: id.nullable(),
    limit: credits.nullable(),
    reserve: credits,
  })
  .strict();
export type AssistanceControls = z.infer<typeof AssistanceControls>;
export const AssistanceEvent = z.object({
  id,
  kind: AssistanceKind,
  at: z.number(),
  action: z.enum(["useful", "dismiss", "later", "stop", "sent", "answered", "declined"]),
});
export type AssistanceEvent = z.infer<typeof AssistanceEvent>;
export const AssistanceOffer = z.object({
  id,
  kind: AssistanceKind,
  title: z.string(),
  draft: z.string(),
  generated: z.boolean().optional(),
  due: z.string().nullable(),
  sources: z.array(z.object({ id, quote: z.string(), at: z.string() })),
  notBefore: z.string().nullable(),
  laterUntil: z.number().nullable(),
  useful: z.boolean(),
});
export type AssistanceOffer = z.infer<typeof AssistanceOffer>;
export const AssistanceView = z.object({
  revision: z.number(),
  settings: FollowUpSettings,
  zone: z.string(),
  primaryId: id.nullable(),
  controls: AssistanceControls,
  available: z.boolean(),
  confirm: z.boolean(),
  notify: z.boolean(),
  bots: z.array(z.object({ id, name: z.string(), model: z.string(), version: id })),
  mailboxes: z.array(z.object({ id, name: z.string(), version: id, personal: z.boolean().optional() })),
  githubAccounts: z
    .array(z.object({ id, name: z.string(), version: id, personal: z.boolean().optional() }))
    .optional(),
  githubId: id.nullable().optional(),
  githubAvailable: z.boolean().optional(),
  watches: z
    .array(
      z.object({
        id,
        next: z.number(),
        until: z.number(),
        stopped: z.boolean(),
        error: z.boolean().optional(),
        closed: z.boolean().optional(),
      }),
    )
    .optional(),
  inbox: z.boolean().optional(),
  signalEnabled: z.boolean().optional(),
  signalKey: z.string().optional(),
  drafts: z.boolean().optional(),
  noticeId: id.optional(),
  canCheck: z.boolean().optional(),
  mailStatus: z.enum(["off", "pending", "checked", "unavailable"]),
  checkedAt: z.number().nullable(),
  spent: z.number(),
  held: z.number(),
  budget: z.number(),
  used: z.number(),
  offers: z.array(AssistanceOffer),
  history: z.array(AssistanceEvent),
});
export type AssistanceView = z.infer<typeof AssistanceView>;
export const AssistanceChange = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("topics"),
      settings: FollowUpSettings,
      zone: z
        .string()
        .max(100)
        .refine((zone) => {
          try {
            new Intl.DateTimeFormat("en", { timeZone: zone });
            return true;
          } catch {
            return false;
          }
        }),
    })
    .strict(),
  z
    .object({
      kind: z.literal("select"),
      botId: id.nullable(),
      version: id.nullable(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("controls"),
      controls: AssistanceControls,
      mailboxVersion: id.nullable(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("rate"),
      id,
      action: z.enum(["useful", "later", "dismiss", "stop"]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("github"),
      id: id.nullable(),
      version: id.nullable(),
      account: z
        .string()
        .regex(/^ca_[\w-]{1,120}$/)
        .optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("personalMail"),
      id,
      version: id,
      account: z.string().regex(/^ca_[\w-]{1,120}$/),
    })
    .strict(),
  z.object({ kind: z.literal("watch"), id, enabled: z.boolean() }).strict(),
  z.object({ kind: z.literal("signal"), enabled: z.boolean() }).strict(),
  z.object({ kind: z.literal("inbox"), enabled: z.boolean() }).strict(),
  z.object({ kind: z.literal("drafts"), enabled: z.boolean() }).strict(),
  z.object({ kind: z.literal("check") }).strict(),
  z.object({ kind: z.literal("reset") }).strict(),
]);
export const AssistanceUpdate = z
  .object({
    revision: z.number().int().nonnegative(),
    change: AssistanceChange,
  })
  .strict();
export type AssistanceUpdate = z.infer<typeof AssistanceUpdate>;
