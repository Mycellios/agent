import { expect, it } from "vitest";
import { DEFAULT_PLAN_AUTO_START_SECONDS, effectiveMicoSettings, MICO_ACCOUNT_INSTRUCTIONS_MAX_LENGTH, MicoSettingsUpdate, readMicoDefaults, readMicoOverrides } from "./mico-settings.js";
import { DEFAULT_SKILL_LEARNING_MODE, LearnedSkillDraft, readSkillLearningMode } from "./learned-skills.js";

it("defaults to denied automation, automatic backups, and preserves explicit overrides", () => {
  expect(effectiveMicoSettings({}, {})).toEqual({ localScripts: false, agentNewChat: false, showPlan: true, automaticBackup: true, paidBackup: false, gitCoauthor: true });
  expect(effectiveMicoSettings({ showPlan: false }, {}).showPlan).toBe(false);
  expect(effectiveMicoSettings({ localScripts: true }, { localScripts: false }).localScripts).toBe(false);
  expect(effectiveMicoSettings({ showPlan: true }, {}).showPlan).toBe(true);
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
