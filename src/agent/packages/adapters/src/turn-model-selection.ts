import { AgentEngineSchema, StoredNativeCodexConfigSchema, ThinkingLevelSchema } from "@mycellios/contracts";
import * as z from "zod";
import { FailoverRecordSchema } from "./server-failover.js";

const TurnModelSelectionSchema = z.object({
  agentEngine: AgentEngineSchema,
  nativeConfig: StoredNativeCodexConfigSchema.nullable(),
  provider: z.string().min(1),
  modelId: z.string().min(1),
  credentialId: z.string().min(1).nullable(),
  thinkingLevel: ThinkingLevelSchema.nullable(),
  /** Keep the approved quota backup on its own Desktop segment on a later lease. */
  nativeQuotaBackup: z.literal(true).optional(),
  /** The turn already moved to this model before it produced anything (server-side failover). */
  failover: FailoverRecordSchema.optional(),
  /** Automatic moved this turn to a sign-in on the Mico's PC; it never waits for that PC. */
  pcSession: z.literal(true).optional(),
  /** Automatic's own Mycellios route, which needs no saved enablement. */
  managedRoute: z.literal(true).optional(),
  /** Automatic chose a paid Mycellios model: every call is reserved against the daily limit. */
  cappedCredits: z.literal(true).optional(),
  quotaResume: z.object({ checkpoint: z.boolean(), channelIdentityId: z.string().optional() }).optional(),
});

export type TurnModelSelection = z.infer<typeof TurnModelSelectionSchema>;

export function readTurnModelSelection(value: unknown): TurnModelSelection | null {
  return value == null ? null : TurnModelSelectionSchema.parse(value);
}

/** Scheduled and externally routed work keeps its existing model policies. */
export function capturesTurnModel(trigger: string): boolean {
  return ["user", "follow_up", "resume", "reaction", "agent_task", "bot_message"].includes(trigger);
}
