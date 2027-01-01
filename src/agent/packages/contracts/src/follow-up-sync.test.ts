import { expect, it } from "vitest";
import { AssistanceUpdate, FollowUpProfile } from "./assistance.js";
import { DEFAULT_FOLLOW_UP_SETTINGS } from "./mico-settings.js";
import { latestFollowUpProfile, followUpProfileChange } from "./follow-up-sync.js";

const now = Date.parse("2026-12-29T09:00:00Z");
const settings = { ...DEFAULT_FOLLOW_UP_SETTINGS, waiting: false, idea: true };
const a = {
  userId: "first",
  at: now,
  alerts: true,
  zone: "Europe/Madrid",
  revision: 5,
  startHour: 9,
  endHour: 19,
  settings,
};
const b = { ...a, userId: "second", at: 0, revision: 27, settings: DEFAULT_FOLLOW_UP_SETTINGS };

it("converges on pause and then mute, independently of discovery order", () => {
  const paused = { ...a, settings: { ...settings, enabled: false } };
  const muted = { ...paused, alerts: false };
  const newerLegacy = { ...a, settings: undefined, at: now + 10 };
  for (const rows of [
    [a, paused, b, muted],
    [paused, muted, b, a],
    [muted, a, newerLegacy, paused],
  ]) {
    expect(latestFollowUpProfile(rows, now)).toEqual(muted);
  }
  expect(followUpProfileChange(a, paused, now)).toBeNull();
  expect(followUpProfileChange(muted, paused, now)?.change).toMatchObject({ alerts: false });
  expect(followUpProfileChange(muted, muted, now)).toBeNull();
  expect(latestFollowUpProfile([muted, { ...a, at: now + 1 }], now)?.settings?.enabled).toBe(true);
});

it("projects the settings using the receiving host's account and revision only", () => {
  const expected = {
    kind: "syncProfile",
    userId: "second",
    at: now,
    alerts: true,
    zone: a.zone,
    startHour: 9,
    endHour: 19,
  };
  const current = followUpProfileChange(a, b, now);
  expect(AssistanceUpdate.parse(current)).toEqual({
    revision: 27,
    change: { ...expected, settings },
  });
  expect(followUpProfileChange(a, { ...b, settings: undefined }, now)).toEqual({
    revision: 27,
    change: expected,
  });
  expect(followUpProfileChange({ ...a, settings: undefined }, b, now)?.change).toEqual(expected);
  expect(
    AssistanceUpdate.safeParse({
      revision: 27,
      change: { ...expected, controls: { contact: true } },
    }).success,
  ).toBe(false);
});

it("rejects invalid timestamps, mismatched windows, secret fields and unconfigured hosts", () => {
  for (const bad of [
    { at: 0 },
    { at: now + 300001 },
    { startHour: 10 },
    { zone: "not-a-zone" },
    { settings: { ...settings, inbox: true } },
    { mailboxId: "do-not-copy" },
  ]) {
    const profile = { ...a, ...bad };
    expect(followUpProfileChange(profile, b, now)).toBeNull();
    expect(latestFollowUpProfile([profile], now)).toBeUndefined();
  }
  expect(FollowUpProfile.safeParse({ ...a, startHour: 10 }).success).toBe(false);
});
