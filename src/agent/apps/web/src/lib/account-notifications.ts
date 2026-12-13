import { notificationAllowed, type NotificationKind, type NotificationScope, type NotificationSettings, type ProductEvent } from "@mycellios/contracts";
import { requiresNotificationAttention, runFailureNotificationKind } from "./browser-notifications";

// Memory only, keyed by authenticated account. Never reuse another account's policy.
const policies = new Map<string, NotificationSettings>();
export function rememberNotificationSettings(accountId: string, settings: NotificationSettings) {
  if (accountId) policies.set(accountId, settings);
}
export function forgetNotificationSettings(accountId: string) { policies.delete(accountId); }
export function accountNotificationSettings(accountId: string) { return policies.get(accountId); }

export function accountNotificationAllowed(
  accountId: string,
  botId: string | null | undefined,
  event: Pick<ProductEvent, "type" | "payload">,
  now = Date.now(),
  scope: NotificationScope = {},
) {
  const settings = policies.get(accountId);
  if (!settings) return false; // Do not bypass an unknown account opt-out while status loads.
  const failedBlock = event.type === "thread.message.created" && Array.isArray(event.payload.blocks) && event.payload.blocks.some((block: unknown) => Boolean(block && typeof block === "object" && "kind" in block && block.kind === "subagent" && "status" in block && block.status === "failed"));
  let kind: NotificationKind = "completion";
  if (event.type === "run.failed") kind = runFailureNotificationKind(event.payload);
  else if (failedBlock || (event.type === "thread.subagent" && event.payload.status === "failed")) kind = "helper_failed";
  else if (event.type === "computer.takeover.requested") kind = "takeover";
  else if (requiresNotificationAttention(event)) kind = "help";
  return notificationAllowed(settings, botId ?? "", kind, now, scope);
}
