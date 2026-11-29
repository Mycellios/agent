/** The Codex subscription error sometimes includes an explicit relative reset time. */
export function codexQuotaWakeAt(message: string, now: number): Date | null {
  if (!/\byou have hit your chatgpt usage limit\b/i.test(message)) return null;
  const match = /\btry again in\s+~?([1-9]\d{0,4})\s*(min(?:ute)?s?|hours?|hrs?)\b/i.exec(message);
  if (!match) return null;
  const minutes = Number(match[1]) * (/^m/i.test(match[2]!) ? 1 : 60);
  if (minutes > 7 * 24 * 60) return null;
  // The provider rounds this time. Leave one extra minute before retrying.
  return new Date(now + (minutes + 1) * 60_000);
}
