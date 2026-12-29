import { describe, expect, it } from "vitest";
import { NativeCodexConfigSchema, StoredNativeCodexConfigSchema, storeNativeCodexConfig, ThinkingLevelSchema } from "@mycellios/contracts";
import { readTurnModelSelection } from "./turn-model-selection.js";
import { claudeTurnArgs, codexTurnSettings, nativeClaudeModels, nativeCodexModels } from "./native-codex-settings.js";
const models = nativeCodexModels({ data: [
 { id: "model-fast", displayName: "Fast capable", isDefault: true, serviceTiers: [{ id: "priority" }], supportedReasoningEfforts: [{ reasoningEffort: "medium" }] },
 { id: "model-standard", displayName: "Standard", supportedReasoningEfforts: [] },
] });
describe("Codex speed and effort are separate real protocol settings", () => {
 it("keeps Micos and saved leases readable by the previous release", () => {
  const previous = NativeCodexConfigSchema.extend({ thinkingLevel: ThinkingLevelSchema.nullable().optional() });
  const selected = { modelId: "long", thinkingLevel: "persistent" as const, fastMode: false };
  const stored = storeNativeCodexConfig(selected);
  expect(previous.parse(stored)).toEqual({ modelId: "long", fastMode: false });
  expect(StoredNativeCodexConfigSchema.parse(stored)).toEqual(selected);
  expect(NativeCodexConfigSchema.parse(stored)).not.toHaveProperty("persistentEffort");
  const turn = { agentEngine: "codex", nativeConfig: stored, provider: "native-codex", modelId: "default", credentialId: null, thinkingLevel: null };
  expect(readTurnModelSelection(turn)?.nativeConfig).toEqual(selected);
  const ordinary = { modelId: "long", thinkingLevel: "high" as const };
  expect(storeNativeCodexConfig(ordinary)).toEqual(ordinary);
  expect(StoredNativeCodexConfigSchema.parse(ordinary)).toEqual(ordinary);
 });
 it("allows persistent only for a Codex model that advertises it", () => {
  const selected = NativeCodexConfigSchema.parse({ thinkingLevel: "persistent" });
  const offered = nativeCodexModels({ data: [{ id: "long", isDefault: true, supportedReasoningEfforts: [{ reasoningEffort: "persistent" }] }] });
  expect(codexTurnSettings(selected, offered)).toEqual({ effort: "persistent", serviceTier: "default" });
  expect(() => codexTurnSettings(selected, models)).toThrow("reasoning effort is unavailable");
  expect(() => claudeTurnArgs(selected, undefined)).toThrow("effort is unavailable");
  expect(ThinkingLevelSchema.safeParse("persistent").success).toBe(false);
  const turn = { agentEngine: "codex", nativeConfig: selected, provider: "native-codex", modelId: "default", credentialId: null, thinkingLevel: null };
  expect(readTurnModelSelection(turn)).toEqual(turn);
  expect(() => readTurnModelSelection({ ...turn, thinkingLevel: "persistent" })).toThrow();
 });
 it("sends priority while retaining the selected effort and model", () => expect(codexTurnSettings({ modelId: "model-fast", thinkingLevel: "medium", fastMode: true }, models)).toEqual({ model: "model-fast", effort: "medium", serviceTier: "priority" }));
 it("turns Fast off explicitly instead of inheriting an earlier priority thread", () => expect(codexTurnSettings({ fastMode: false }, models)).toEqual({ serviceTier: "default" }));
 it("refuses Fast on an unsupported model", () => expect(() => codexTurnSettings({ modelId: "model-standard", fastMode: true }, models)).toThrow("Fast mode is unavailable"));
 it("refuses a stale unavailable model instead of silently substituting another", () => expect(() => codexTurnSettings({ modelId: "gone" }, models)).toThrow("model is unavailable"));
 it("refuses an effort the selected model cannot use", () => expect(() => codexTurnSettings({ thinkingLevel: "high" }, models)).toThrow("reasoning effort is unavailable"));
});

const claudeModels = nativeClaudeModels({ models: [
 { value: "default", displayName: "Default (recommended)", supportsEffort: true, supportedEffortLevels: ["low", "max"] },
 { value: "opus", displayName: "Opus", supportsEffort: true, supportedEffortLevels: ["high"] },
 { value: "haiku-legacy", displayName: "Haiku", supportedEffortLevels: ["high"] },
 { value: "", displayName: "Empty" }, null, "text",
] });
describe("Claude Code model and effort come from the CLI's own catalog", () => {
 it("keeps only well-formed models and the efforts each one supports", () => expect(claudeModels).toEqual([
  { id: "default", label: "Default (recommended)", isDefault: true, thinkingLevels: ["low", "max"], fast: false },
  { id: "opus", label: "Opus", isDefault: false, thinkingLevels: ["high"], fast: false },
  { id: "haiku-legacy", label: "Haiku", isDefault: false, thinkingLevels: [], fast: false },
 ]));
 it("passes the selected model and effort as CLI flags", () => expect(claudeTurnArgs({ modelId: "opus", thinkingLevel: "high" }, claudeModels)).toEqual(["--model", "opus", "--effort", "high"]));
 it("leaves the account default to the CLI", () => expect(claudeTurnArgs({ modelId: null, thinkingLevel: "max" }, claudeModels)).toEqual(["--effort", "max"]));
 it("refuses a model the account cannot use", () => expect(() => claudeTurnArgs({ modelId: "gone" }, claudeModels)).toThrow("model is unavailable"));
 it("refuses an effort the selected model cannot use", () => expect(() => claudeTurnArgs({ modelId: "haiku-legacy", thinkingLevel: "high" }, claudeModels)).toThrow("effort is unavailable"));
 it("refuses Fast, which Claude Code does not offer", () => expect(() => claudeTurnArgs({ fastMode: true }, claudeModels)).toThrow("Fast mode is unavailable"));
 it("leaves an unreadable catalog's check to the CLI itself", () => expect(claudeTurnArgs({ modelId: "opus" }, undefined)).toEqual(["--model", "opus"]));
 it("rejects a reply without a catalog", () => expect(() => nativeClaudeModels({ account: {} })).toThrow("catalog unavailable"));
});
