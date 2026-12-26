import { MAX_MODEL_BACKUPS } from "@mycellios/contracts";
import { describe, expect, it } from "vitest";
import { automaticBackupChain, automaticModeOrder, automaticMycelliosRoutes } from "./automatic-backups.js";
import { pcSessionRoutes } from "./pc-session.js";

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

describe("Automatic Mycellios routes", () => {
  const muse = "mycellios/managed/vast/muse";
  const paid = ["mycellios/managed/a", "mycellios/managed/b", "mycellios/managed/c", muse];
  const routes = (credits: boolean, configured?: string) => automaticMycelliosRoutes({
    prisma: {
      userModelCredential: { findMany: async () => [{ id: "m", provider: "openai-compatible", secretId: "s" }] },
      userModelPreference: { findMany: async () => [{ modelId: "mycellios/managed/a" }] },
      secret: { findFirst: async () => ({ id: "s", ciphertext: "x" }) },
    } as never,
    secretStore: { load: async () => JSON.stringify({ kind: "openai_compatible", apiKey: "k", baseUrl: "https://mycellios.com/v1" }) },
    catalog: async () => ({ free: true, paid }),
  }, "user", credits, configured).then(result => result.routes.map(route => route.modelId));

  it("tries the saved main model first among paid models", async () => {
    expect(await routes(true, muse)).toEqual(["mycellios/managed/free", muse, "mycellios/managed/a", "mycellios/managed/b"]);
    expect(await routes(true)).not.toContain(muse);
  });
  it("still spends no Credits without a daily limit", async () => {
    expect(await routes(false, muse)).toEqual(["mycellios/managed/free"]);
  });
});

describe("the sign-ins of the Mico's PC", () => {
  it("offers only the CLIs that PC confirmed as signed in, Claude Code first", () => {
    const state = { engines: ["opencode", "codex", "claude"], signedIn: ["codex", "claude"], signedOut: [] } as const;
    expect(pcSessionRoutes({ ...state, engines: [...state.engines], signedIn: [...state.signedIn], signedOut: [] }))
      .toEqual([{ provider: "native-claude", modelId: "default" }, { provider: "native-codex", modelId: "default" }]);
    expect(pcSessionRoutes({ engines: ["claude"], signedIn: ["claude"], signedOut: ["claude"] })).toEqual([]);
    // An older Desktop that does not say who is signed in offers nothing.
    expect(pcSessionRoutes({ engines: ["claude", "codex"], signedOut: [] })).toEqual([]);
    expect(pcSessionRoutes(undefined)).toEqual([]);
  });

  it("go first among the backups, before other subscriptions, Mycellios and keys billed per use", () => {
    const sub = { provider: "opencode-go", modelId: "m", credentialId: "go" };
    const key = { provider: "openrouter", modelId: "m", credentialId: "router" };
    const free = { provider: "openai-compatible", modelId: "mycellios/managed/free", credentialId: "mycellios" };
    const pc = { provider: "native-claude", modelId: "default" };
    expect(automaticModeOrder([key, sub], new Set(["go"]), { connectionIds: new Set(["mycellios"]), routes: [free] }, [pc]))
      .toEqual([pc, sub, free, key]);
  });
});
