import { MAX_MODEL_BACKUPS } from "@mycellios/contracts";
import { describe, expect, it } from "vitest";
import { automaticBackupChain } from "./automatic-backups.js";

const defaults: Record<string, string> = { anthropic: "claude-default", openrouter: "router-default" };
const defaultModel = (provider: string) => defaults[provider] ?? null;

describe("automatic backup chain", () => {
  it("prefers the resolved main on its owned connection after saved backups", () => {
    const saved = { provider: "anthropic", modelId: "saved", credentialId: "a" };
    const main = { provider: "openai-compatible", modelId: "Muse", credentialId: "b", thinkingLevel: "low" as const };
    const input = {
      saved: [saved],
      primary: { provider: "opencode-go", modelId: "override", credentialId: "c" },
      credentials: [{ id: "b", provider: main.provider }],
      preferences: [{ credentialId: "b", modelId: "Qwen", thinkingLevel: "high" }],
      main,
    };
    expect(automaticBackupChain(input)).toEqual([saved, main]);
    expect(automaticBackupChain({ ...input, credentials: [] })).toEqual([saved]);
    expect(automaticBackupChain({ ...input, primary: main })).toEqual([saved]);
  });

  it("keeps the saved backups first, then one model of every other connection", () => {
    const chain = automaticBackupChain({
      saved: [{ provider: "openai-compatible", modelId: "antseed/deepseek", credentialId: "mycellios" }],
      primary: { provider: "openai-codex", modelId: "gpt-6.2-sol", credentialId: "chatgpt" },
      credentials: [
        { id: "chatgpt", provider: "openai-codex" },
        { id: "claude", provider: "anthropic" },
        { id: "mycellios", provider: "openai-compatible" },
        { id: "router", provider: "openrouter" },
      ],
      preferences: [{ credentialId: "router", modelId: "openai/gpt-5", thinkingLevel: "low" }],
      defaultModel,
    });
    expect(chain).toEqual([
      { provider: "openai-compatible", modelId: "antseed/deepseek", credentialId: "mycellios" },
      { provider: "anthropic", modelId: "claude-default", credentialId: "claude" },
      { provider: "openrouter", modelId: "openai/gpt-5", credentialId: "router", thinkingLevel: "low" },
    ]);
  });

  it("leaves out the running account but keeps another account of the same provider", () => {
    const chain = automaticBackupChain({
      saved: [],
      primary: { provider: "openai-codex", modelId: "gpt-6.2-sol", credentialId: "work" },
      credentials: [{ id: "work", provider: "openai-codex" }, { id: "personal", provider: "openai-codex" }],
      preferences: [{ credentialId: "personal", modelId: "gpt-6.2-sol", thinkingLevel: null }],
      defaultModel,
    });
    expect(chain).toEqual([{ provider: "openai-codex", modelId: "gpt-6.2-sol", credentialId: "personal" }]);
  });

  it("treats a primary without a connection as every connection of its provider", () => {
    const chain = automaticBackupChain({
      saved: [{ provider: "anthropic", modelId: "claude-saved" }],
      primary: { provider: "openai-codex", modelId: "gpt-6.2-sol" },
      credentials: [{ id: "a", provider: "openai-codex" }, { id: "b", provider: "anthropic" }, { id: "c", provider: "device" }],
      preferences: [],
      defaultModel,
    });
    // The saved Anthropic entry already covers that connection, and the PC model is no backup.
    expect(chain).toEqual([{ provider: "anthropic", modelId: "claude-saved" }]);
  });

  it("skips a connection with no known model and stops at the backup limit", () => {
    const credentials = Array.from({ length: MAX_MODEL_BACKUPS + 3 }, (_, index) => ({ id: `r${index}`, provider: "openrouter" }));
    const chain = automaticBackupChain({
      saved: [],
      primary: { provider: "openai-codex", modelId: "gpt", credentialId: "x" },
      credentials: [{ id: "unknown", provider: "custom" }, ...credentials],
      preferences: [],
      defaultModel,
    });
    expect(chain).toHaveLength(MAX_MODEL_BACKUPS);
    expect(chain.every((choice) => choice.provider === "openrouter")).toBe(true);
  });
});
