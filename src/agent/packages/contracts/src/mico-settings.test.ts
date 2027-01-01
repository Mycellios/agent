import { expect, it } from "vitest";
import { DEFAULT_FOLLOW_UP_SETTINGS, toggleFollowUp } from "./mico-settings.js";
import { DEFAULT_PLAN_AUTO_START_SECONDS, effectiveMicoSettings, MICO_ACCOUNT_INSTRUCTIONS_MAX_LENGTH, MicoOverrides, MicoSettingsUpdate, ProactiveLookUpdate, readMicoDefaults, readMicoOverrides } from "./mico-settings.js";
import { DEFAULT_SKILL_LEARNING_MODE, LearnedSkillDraft, readSkillLearningMode } from "./learned-skills.js";

it("remembers a paused selection and starts only the topic explicitly chosen while paused", () => {
  const initial = { ...DEFAULT_FOLLOW_UP_SETTINGS, startHour: 7, endHour: 17 };
  const paused = toggleFollowUp(initial, "enabled", false);
  expect(toggleFollowUp(paused, "enabled", true)).toEqual(initial);
  const ideas = toggleFollowUp(paused, "idea", true);
  expect(ideas).toEqual({ ...initial, commitment: false, waiting: false, goal: false, idea: true });
  const stopped = toggleFollowUp(ideas, "idea", false);
  expect(stopped).toEqual({ ...ideas, enabled: false });
  expect(toggleFollowUp(stopped, "enabled", true)).toEqual(ideas);
  expect(toggleFollowUp({ ...stopped, idea: false }, "enabled", true)).toEqual(initial);
});

it("keeps single-source consent separate from general schedules and filters", () => {
  const request = { botId: "mico", watch: { source: "outlook_calendar", enabled: true } };
  expect(ProactiveLookUpdate.safeParse(request).success).toBe(true);
  for (const change of [
    { enabled: true },
    { every: "daily" },
    { eventSources: ["gmail"] },
    { focus: "x" },
    { watch: { enabled: true, source: "other" } },
    { eventsOnly: false },
  ])
    expect(ProactiveLookUpdate.safeParse({ ...request, ...change }).success).toBe(false);
});

it("allows all four personal event sources and rejects repeated or unknown sources", () => {
  const valid = (eventSources: string[]) =>
    ProactiveLookUpdate.safeParse({ botId: "mico", eventSources }).success;
  expect(valid(["outlook_mail", "outlook_calendar"])).toBe(true);
  expect(valid(["gmail", "outlook_calendar"])).toBe(true);
  expect(valid(["gmail", "calendar", "outlook_mail", "outlook_calendar"])).toBe(true);
  expect(valid(["shared_mail"])).toBe(false);
  expect(valid(["outlook_mail", "outlook_mail"])).toBe(false);
});

it("limits first-time setup to the daily look without sources or other edits", () => {
  const input = { botId: "b", enabled: true, every: "daily", onlyIfNew: true };
  expect(ProactiveLookUpdate.safeParse(input).success).toBe(true);
  for (const patch of [
    { enabled: false },
    { every: "hourly" },
    { eventSources: ["gmail"] },
    { focus: "email" },
  ])
    expect(ProactiveLookUpdate.safeParse({ ...input, ...patch }).success).toBe(false);
});

it("defaults to denied automation, automatic backups, and preserves explicit overrides", () => {
  expect(effectiveMicoSettings({}, {})).toEqual({ localScripts: false, agentNewChat: false, showPlan: true, autoContinue: true, automaticBackup: true, paidBackup: false, gitCoauthor: true });
  expect(effectiveMicoSettings({ showPlan: false }, {}).showPlan).toBe(false);
  expect(effectiveMicoSettings({ localScripts: true }, { localScripts: false }).localScripts).toBe(false);
  expect(effectiveMicoSettings({ showPlan: true }, {}).showPlan).toBe(true);
});
it("inherits automatic continuation and lets an owner opt out for one Mico or the account", () => {
  expect(effectiveMicoSettings({}, {}).autoContinue).toBe(true);
  expect(effectiveMicoSettings({ autoContinue: false }, {}).autoContinue).toBe(false);
  expect(effectiveMicoSettings({ autoContinue: false }, { autoContinue: true }).autoContinue).toBe(true);
  expect(effectiveMicoSettings({ localScripts: false }, { autoContinue: true }).localScripts).toBe(false);
  expect(MicoSettingsUpdate.safeParse({ revision: 1, kind: "bot", botId: "b", key: "autoContinue", value: null }).success).toBe(true);
  expect(MicoSettingsUpdate.safeParse({ revision: 1, kind: "defaults", patch: { autoContinue: "yes" } }).success).toBe(false);
});
it("paid backups are off unless turned on, and a Mico may override it", () => {
  expect(effectiveMicoSettings({}, {}).paidBackup).toBe(false);
  expect(effectiveMicoSettings({ paidBackup: true }, {}).paidBackup).toBe(true);
  expect(effectiveMicoSettings({ paidBackup: true }, { paidBackup: false }).paidBackup).toBe(false);
  expect(MicoSettingsUpdate.safeParse({ revision: 0, kind: "bot", botId: "b", key: "paidBackup", value: true }).success).toBe(true);
});
it("a partial save does not reset unrelated defaults or accept model-supplied policies", () => {
  expect(MicoSettingsUpdate.parse({ revision: 2, kind: "defaults", patch: { gitCoauthor: false } })).toEqual({ revision: 2, kind: "defaults", patch: { gitCoauthor: false } });
  expect(MicoSettingsUpdate.safeParse({ revision: 0, kind: "bot", botId: "b", key: "gitCoauthor", value: true }).success).toBe(false);
});

it("accepts response styles only in owned defaults without changing automation flags", () => {
  expect(MicoSettingsUpdate.parse({revision: 1, kind: "defaults", patch: {responseStyle: "classic"}})).toMatchObject({patch: {responseStyle: "classic"}});
  expect(effectiveMicoSettings({responseStyle: "classic", localScripts: true}, {}).responseStyle).toBe("classic");
  expect(effectiveMicoSettings({responseStyle: "classic", localScripts: true}, {}).localScripts).toBe(true);
  expect(MicoSettingsUpdate.safeParse({revision: 1, kind: "defaults", patch: {responseStyle: "verbose"}}).success).toBe(false);
});

it("bounds owner instructions to account defaults, never per-Mico overrides", () => {
  const text = "x".repeat(MICO_ACCOUNT_INSTRUCTIONS_MAX_LENGTH);
  expect(MicoSettingsUpdate.parse({ revision: 1, kind: "defaults", patch: { accountInstructions: text } })).toMatchObject({ patch: { accountInstructions: text } });
  expect(MicoSettingsUpdate.safeParse({ revision: 1, kind: "defaults", patch: { accountInstructions: `${text}x` } }).success).toBe(false);
  expect(MicoSettingsUpdate.safeParse({ revision: 1, kind: "bot", botId: "b", key: "accountInstructions", value: true }).success).toBe(false);
  expect(readMicoOverrides({ accountInstructions: "Reply in English." })).toEqual({});
  expect(readMicoDefaults({ accountInstructions: "Reply in English.", showPlan: true })).toMatchObject({ accountInstructions: "Reply in English.", showPlan: true });
  expect(effectiveMicoSettings({ accountInstructions: "Reply in English.", showPlan: true }, { showPlan: false })).toMatchObject({ accountInstructions: "Reply in English.", showPlan: false });
});

it("validates bounded memory-review policy only in owned defaults",()=>{
 for(const dailyLimitMicrounits of [0,1000,10000,50000])expect(MicoSettingsUpdate.safeParse({revision:1,kind:"defaults",patch:{memoryReview:{enabled:true,interval:20,dailyLimitMicrounits}}}).success).toBe(true);
 expect(MicoSettingsUpdate.safeParse({revision:1,kind:"defaults",patch:{memoryReview:{enabled:true,interval:20,dailyLimitMicrounits:100001}}}).success).toBe(false);
 expect(MicoSettingsUpdate.safeParse({revision:1,kind:"defaults",patch:{memoryReview:{enabled:true,interval:1,dailyLimitMicrounits:1000}}}).success).toBe(false);
});

it("accepts only the three skill-learning modes in owned defaults and keeps Ask first unset", () => {
  for (const skillLearning of ["automatic", "ask", "off"]) {
    expect(MicoSettingsUpdate.safeParse({ revision: 1, kind: "defaults", patch: { skillLearning } }).success).toBe(true);
  }
  expect(MicoSettingsUpdate.safeParse({ revision: 1, kind: "defaults", patch: { skillLearning: "always" } }).success).toBe(false);
  expect(MicoSettingsUpdate.safeParse({ revision: 1, kind: "bot", botId: "b", key: "skillLearning", value: true }).success).toBe(false);
  expect(effectiveMicoSettings({}, {}).skillLearning).toBeUndefined();
  expect(readSkillLearningMode(undefined)).toBe(DEFAULT_SKILL_LEARNING_MODE);
  expect(DEFAULT_SKILL_LEARNING_MODE).toBe("ask");
});

it("bounds a learned skill draft like untrusted input", () => {
  const draft = { name: "Weekly Report", description: "Use for the weekly report.", body: "1. Collect.\n2. Send." };
  expect(LearnedSkillDraft.safeParse(draft).success).toBe(true);
  expect(LearnedSkillDraft.safeParse({ ...draft, name: "a\tb" }).success).toBe(false);
  expect(LearnedSkillDraft.safeParse({ ...draft, body: "x".repeat(4001) }).success).toBe(false);
  expect(LearnedSkillDraft.safeParse({ ...draft, body: "a\n---\nb" }).success).toBe(false);
  expect(LearnedSkillDraft.safeParse({ ...draft, extra: true }).success).toBe(false);
});

it("accepts automatic backup approval at account defaults, for all Micos and as a Mico override", () => {
  const perMico = { kind: "bot", botId: "mico", revision: 1, key: "automaticBackup", value: true };
  expect(MicoSettingsUpdate.parse(perMico)).toEqual(perMico);
  expect(MicoSettingsUpdate.safeParse({ kind: "all", revision: 1, key: "automaticBackup", value: true }).success).toBe(true);
  expect(MicoSettingsUpdate.safeParse({ kind: "defaults", revision: 1, patch: { automaticBackup: true } }).success).toBe(true);
  expect(readMicoOverrides({ automaticBackup: true, showPlan: true })).toEqual({ automaticBackup: true, showPlan: true });
  expect(readMicoOverrides({}).automaticBackup).toBeUndefined();
  expect(readMicoDefaults({}).automaticBackup).toBe(true);
  expect(effectiveMicoSettings({ automaticBackup: false }, {}).automaticBackup).toBe(false);
  expect(effectiveMicoSettings({ automaticBackup: true }, {}).automaticBackup).toBe(true);
  expect(effectiveMicoSettings({ automaticBackup: true }, { automaticBackup: false }).automaticBackup).toBe(false);
});

it("shows the plan by default without waiting, and keeps a saved wait", () => {
  expect(effectiveMicoSettings({}, {}).planAutoStartSeconds).toBeUndefined();
  expect(DEFAULT_PLAN_AUTO_START_SECONDS).toBe(0);
  expect(readMicoDefaults({ planAutoStartSeconds: 30 }).planAutoStartSeconds).toBe(30);
  expect(readMicoDefaults({ planAutoStartSeconds: null }).planAutoStartSeconds).toBeNull();
  // 0 only travels in a Settings change ("start at once"); it is never stored.
  expect(MicoSettingsUpdate.parse({ revision: 1, kind: "defaults", patch: { planAutoStartSeconds: 0 } })).toMatchObject({ patch: { planAutoStartSeconds: 0 } });
  expect(readMicoDefaults({ planAutoStartSeconds: 0, gitCoauthor: false }).gitCoauthor).toBe(true);
  expect(MicoSettingsUpdate.safeParse({ revision: 1, kind: "defaults", patch: { planAutoStartSeconds: 15 } }).success).toBe(false);
});

it("keeps the proactive record when preferences are read (an unknown key would wipe them all)", () => {
  const saved = { showPlan: true, proactive: { enabled: true, every: "daily", focus: "my inbox", since: "2026-12-15T09:00:00.000Z" } };
  expect(readMicoOverrides(saved)).toEqual(saved);
  expect(MicoOverrides.safeParse({ proactive: { enabled: true, every: "weekly" } }).success).toBe(false);
  expect(MicoOverrides.safeParse({ proactive: { enabled: true, every: "daily", extra: 1 } }).success).toBe(false);
  expect(MicoOverrides.safeParse({ proactive: { enabled: true, every: "daily", focus: "x".repeat(201) } }).success).toBe(false);
});
it("the generic settings update never writes the proactive or pending-review records", () => {
  const proactive = { enabled: true, every: "daily" };
  expect(MicoSettingsUpdate.safeParse({ revision: 0, kind: "defaults", patch: { proactive } }).success).toBe(false);
  expect(MicoSettingsUpdate.safeParse({ revision: 0, kind: "defaults", patch: { pendingReview: { state: "created", at: "x" } } }).success).toBe(false);
  expect(MicoSettingsUpdate.safeParse({ revision: 0, kind: "bot", botId: "b", key: "proactive", value: true }).success).toBe(false);
});
it("validates a proactive update: bounded focus, a known frequency and at least one change", () => {
  expect(ProactiveLookUpdate.safeParse({ botId: "b", enabled: true }).success).toBe(true);
  expect(ProactiveLookUpdate.safeParse({ botId: "b", every: "every_4h", focus: "customers" }).success).toBe(true);
  expect(ProactiveLookUpdate.safeParse({ botId: "b" }).success).toBe(false);
  expect(ProactiveLookUpdate.safeParse({ botId: "b", every: "minutely" }).success).toBe(false);
  expect(ProactiveLookUpdate.safeParse({ botId: "b", focus: "x".repeat(201) }).success).toBe(false);
  expect(ProactiveLookUpdate.safeParse({ botId: "b", enabled: true, pausedReason: "inactive" }).success).toBe(false);
});

it("keeps the evening check of open loops strict, bounded to 16-21 and out of the generic settings update", async () => {
  const { OpenLoopsSetting, OpenLoopsUpdate, OPEN_LOOPS_DEFAULT_HOUR } = await import("./mico-settings.js");
  expect(OPEN_LOOPS_DEFAULT_HOUR).toBe(19);
  expect(MicoOverrides.safeParse({ openLoops: { enabled: true, hour: 19 } }).success).toBe(true);
  expect(MicoOverrides.safeParse({ openLoops: { enabled: true, hour: 15 } }).success).toBe(false);
  expect(MicoOverrides.safeParse({ openLoops: { enabled: true, hour: 22 } }).success).toBe(false);
  // Strict: an unknown key makes the whole preferences unreadable (never rewritten by the server).
  expect(OpenLoopsSetting.safeParse({ enabled: true, hour: 19, extra: 1 }).success).toBe(false);
  expect(readMicoOverrides({ openLoops: { enabled: true, hour: 19, extra: 1 }, showPlan: true })).toEqual({});
  // Only the open-loops procedures write it.
  expect(MicoSettingsUpdate.safeParse({ revision: 0, kind: "defaults", patch: { openLoops: { enabled: true, hour: 19 } } }).success).toBe(false);
  expect(MicoSettingsUpdate.safeParse({ revision: 0, kind: "bot", botId: "b", key: "openLoops", value: true }).success).toBe(false);
  expect(OpenLoopsUpdate.safeParse({ botId: "b" }).success).toBe(false);
  expect(OpenLoopsUpdate.safeParse({ botId: "b", hour: 21 }).success).toBe(true);
  expect(OpenLoopsUpdate.safeParse({ botId: "b", hour: 21, lastAt: "x" }).success).toBe(false);
});

it("keeps automatic model selection account-only and distinct from failover", () => {
  for (const automaticModel of [true, false]) {
    const patch = { automaticModel };
    const input = { kind: "defaults", revision: 4, patch };
    expect(MicoSettingsUpdate.parse(input)).toEqual(input);
    expect(readMicoDefaults({ ...patch, automaticBackup: false })).toMatchObject({ ...patch, automaticBackup: false });
    expect(MicoOverrides.safeParse(patch).success).toBe(false);
  }
  expect(readMicoDefaults({}).automaticModel).toBeUndefined();
});
