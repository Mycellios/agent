import { createHash } from "node:crypto";
import type { NeedsYouItem } from "@mycellios/contracts";
import { MORNING_BRIEF_JITTER_MINUTES } from "../morning-brief.js";

// Server-only: `node:crypto` must stay out of the `@mycellios/core` index, which the web bundle
// imports (see secrets-guard.ts). The morning brief's hashes live here, under `./node/`.

/** 1..14 minutes after the hour, the same every day for one person in one Space. */
export function morningBriefJitterMinute(userId: string, spaceId: string): number {
  const digest = createHash("sha256").update(`morning-brief\u0000${userId}\u0000${spaceId}`).digest();
  return 1 + (digest.readUInt32BE(0) % MORNING_BRIEF_JITTER_MINUTES);
}

/**
 * A fingerprint of the list as the person would see it: each item's key, kind, `since` and count,
 * sorted. The same list on another day has the same fingerprint, so the brief stays quiet.
 */
export function morningBriefFingerprint(items: readonly Pick<NeedsYouItem, "key" | "kind" | "since" | "count">[]): string {
  const lines = items.map((item) => `${item.key}\u0000${item.kind}\u0000${item.since}\u0000${item.count}`).sort();
  return createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);
}
