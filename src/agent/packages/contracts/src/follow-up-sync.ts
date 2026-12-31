import { FollowUpProfile, type AssistanceUpdate } from "./assistance.js";

// No device or server has a privileged clock. Equal timestamps are rare but
// must settle the same way on every client. Prefer pause, then silence.
function tieBreak(profile: FollowUpProfile) {
  const s = profile.settings;
  if (!s) return "";
  return JSON.stringify([
    !s.enabled,
    !profile.alerts,
    !s.commitment,
    !s.waiting,
    !s.goal,
    !s.idea,
    s.startHour,
    s.endHour,
    profile.zone,
  ]);
}

function newer(source: FollowUpProfile, target: FollowUpProfile) {
  return (
    source.at > target.at ||
    (source.at === target.at &&
      !!source.settings &&
      !!target.settings &&
      tieBreak(source) > tieBreak(target))
  );
}

/** Legacy hosts can receive the alert hours, but cannot author the global switches. */
export function latestFollowUpProfile(profiles: readonly FollowUpProfile[], now: number) {
  let winner: FollowUpProfile | undefined;
  for (const value of profiles) {
    const parsed = FollowUpProfile.safeParse(value);
    if (!parsed.success) continue;
    const profile = parsed.data;
    if (!profile.settings || !profile.at || profile.at > now + 300_000) continue;
    if (!winner || newer(profile, winner)) winner = profile;
  }
  return winner;
}

/** The receiver supplies its own user and compare-and-swap revision.
 * Explicit projection keeps account identity, grants and budgets off the wire. */
export function followUpProfileChange(
  source: FollowUpProfile,
  target: FollowUpProfile,
  now: number,
): AssistanceUpdate | null {
  const incoming = FollowUpProfile.safeParse(source);
  const current = FollowUpProfile.safeParse(target);
  if (!incoming.success || !current.success) return null;
  const profile = incoming.data;
  if (!profile.at || profile.at > now + 300_000 || !newer(profile, current.data)) return null;
  const { at, zone, alerts, startHour, endHour, settings } = profile;
  return {
    revision: current.data.revision,
    change: {
      kind: "syncProfile",
      userId: current.data.userId,
      at,
      zone,
      alerts,
      startHour,
      endHour,
      ...(settings && current.data.settings ? { settings } : {}),
    },
  };
}
