import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PrismaClient, RouteHold } from "@mycellios/db";
import { orderSubscriptions, readRankings, taskSpecialty } from "./automatic-ranking.js";
import { resolveMemberMainModel } from "./model-roles.js";
import { modelsDevCatalog, parseModelsDev } from "./models-dev.js";
import { listAvailablePiCatalog } from "./pi-catalog-availability.js";
import { offeredCatalog } from "./pi-models.js";
import { automaticBackupChain } from "./automatic-backups.js";

const now = Date.now();
const hour = 3_600_000;
const rankings = { intelligence: ["general"], coding: ["programmer"], agentic: ["operator"] };
let path: string;
let dir: string;
function publish(lists = rankings, time = now) {
  writeFileSync(path, JSON.stringify({ version: 1, generatedAt: time, sourceUpdatedAt: time, rankings: lists }));
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ranking-"));
  path = join(dir, "snapshot.json");
  vi.stubEnv("MYCELLIOS_MODEL_RANKINGS_PATH", path);
  vi.stubEnv("MYCELLIOS_MODEL_RANKING_ALIASES", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true });
});

it("refreshes the mounted snapshot, tolerates a bad replacement and expires old data", async () => {
  expect(await readRankings(now)).toBeUndefined();
  publish();
  expect(await readRankings(now + hour)).toEqual(rankings);
  publish({ ...rankings, coding: ["new"] }, now + 12 * hour);
  expect((await readRankings(now + 12 * hour))?.coding).toEqual(["new"]);
  publish({ ...rankings, coding: ["a", "a"] }, now + 13 * hour);
  expect((await readRankings(now + 13 * hour))?.coding).toEqual(["new"]);
  writeFileSync(path, "{");
  expect(await readRankings(now + 37 * hour)).toBeUndefined();
});

it("uses the local specialty without substituting general scores", () => {
  expect(taskSpecialty("Corrige el código y las pruebas", "user")).toBe("coding");
  expect(taskSpecialty("Check my calendar", "user")).toBe("agentic");
  expect(taskSpecialty("", "routine")).toBe("agentic");
  expect(taskSpecialty("Resume esto", "user")).toBe("intelligence");
  const candidate = { credentialId: "a", provider: "p", modelId: "general", recommended: false, credentialUpdatedAt: new Date(0) };
  expect(orderSubscriptions([candidate], rankings.coding, [])).toEqual([]);
  const preferred = { ...candidate, modelId: "default", recommended: true };
  expect(orderSubscriptions([candidate, preferred], rankings.intelligence, [])).toEqual([preferred]);
});

it("respects quota resets, failed routes and successful recovery", () => {
  const candidates = ["a", "b"].map(credentialId => ({ provider: "p", credentialId, modelId: credentialId,
    recommended: true, credentialUpdatedAt: new Date(0) }));
  const hold: RouteHold = { provider: "p", credentialId: "a", modelId: "", cause: "usage", failures: 2,
    updatedAt: new Date(now), until: new Date(now + hour) };
  const first = (holds: RouteHold[], time: number) => orderSubscriptions(candidates, ["a", "b"], holds, time)[0]?.modelId;
  expect(orderSubscriptions(candidates.map(c => ({ ...c, images: c.modelId === "b" })),
    ["a", "b"], [], now, true)[0]?.modelId).toBe("b");
  expect(first([hold], now)).toBe("b");
  expect(first([hold], now + 2 * hour)).toBe("b");
  expect(first([], now + 2 * hour)).toBe("a");
  expect(first([hold], now + 13 * hour)).toBe("a");
});

it("only maps exact Codex benchmark aliases and prioritizes configured overrides", () => {
  const candidates = ["openai", "openai-codex"].flatMap(provider =>
    ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.3-astra-mini"].map(modelId =>
      ({ provider, modelId, credentialId: "id", credentialUpdatedAt: new Date(0), recommended: false })));
  const order = ["gpt-6-3-astra-mini", "gpt-6-3-astra", "gpt-6-2-sol", "gpt-6-1-terra"];
  expect(orderSubscriptions(candidates, order, [])).toEqual(candidates.slice(4, 7));
  vi.stubEnv("MYCELLIOS_MODEL_RANKING_ALIASES", JSON.stringify({ "openai-codex:gpt-6.3-astra": "custom" }));
  expect(orderSubscriptions(candidates, [...order, "custom"], [])).toEqual([candidates[5], candidates[6], candidates[4]]);
});

it("routes real catalog subscriptions by task, excluding paid, unknown and unavailable models", async () => {
  const provider = "openai-codex";
  const models = offeredCatalog(listAvailablePiCatalog({ [provider]: "oauth" })).filter(m => m.provider === provider);
  const [a, b] = models.filter(m => !m.recommended);
  expect(b).toBeDefined();
  vi.stubEnv("MYCELLIOS_MODEL_RANKING_ALIASES", JSON.stringify({ [provider + ":" + a!.id]: "programmer" }));
  publish({ ...rankings, coding: ["unknown", "gpt-5.3-codex-spark", "programmer", b!.id], agentic: [b!.id, "programmer"] });
  const row = (id: string, name = provider) => ({ id, userId: "user", provider: name, secretId: id, updatedAt: new Date(0), userPreferences: [] });
  const credentials = [row("paid", "openrouter"), row("first"), row("second")];
  let automatic = true;
  const prisma = {
    user: { findUnique: async () => ({ automaticModel: automatic }) },
    userModelRoleChoice: { findMany: async () => [{ role: "main", position: 0, provider, modelId: "manual", credentialId: "first" }] },
    userModelCredential: { findMany: async () => credentials, findFirst: async () => credentials[1] },
    secret: { findFirst: async ({ where }: { where: { id: string } }) => ({ id: where.id, ciphertext: where.id }) },
    modelRouteHold: { findMany: async () => [] },
  } as unknown as PrismaClient;
  const secretStore = { load: async (id: string) => id === "paid" ? "metered" :
    JSON.stringify({ type: "oauth", accountId: "test-account", access: "test", refresh: "test", expires: 9999999999999 }) };
  const choose = (text: string) => resolveMemberMainModel({ prisma, secretStore }, { userId: "user", spaceId: "space" },
    "account", { specialty: taskSpecialty(text, "user") });
  const coding = await choose("debug this code");
  expect(coding).toMatchObject({ modelId: a!.id, credentialId: "first" });
  expect((await choose("automatiza mi calendario"))?.modelId).toBe(b!.id);
  const chain = automaticBackupChain({ primary: coding!, ranked: coding?.rankedConnections, saved: [], credentials, preferences: [] });
  expect(chain[0]).toMatchObject({ credentialId: "second", modelId: a!.id });
  const codexCatalog = { read: async () => [{ slug: b!.id, supportsFastTier: false, supportsImages: true, reasoningEfforts: [] }] };
  const restricted = await resolveMemberMainModel({ prisma, secretStore, codexCatalog }, { userId: "user", spaceId: "space" },
    "account", { specialty: "coding" });
  expect(restricted?.modelId).toBe(b!.id);
  await expect(resolveMemberMainModel({ prisma, secretStore, codexCatalog: { read: async () => [] } },
    { userId: "user", spaceId: "space" }, "account", { specialty: "coding" })).rejects.toThrow(/current sign-in/);
  const chooseLive = (slugs: string[]) => resolveMemberMainModel({
    prisma, secretStore, codexCatalog: { read: async () => slugs.map(slug =>
      ({ slug, supportsFastTier: false, supportsImages: true, reasoningEfforts: [] })) },
  }, { userId: "user", spaceId: "space" }, "account", { specialty: "coding" });
  path = join(dir, "live.json");
  vi.stubEnv("MYCELLIOS_MODEL_RANKINGS_PATH", path);
  publish({ ...rankings, coding: ["gpt-5.3-codex-spark", "gpt-6-3-astra", "gpt-6-2-sol", "gpt-6-1-terra", "gpt-6-luna"] });
  const newer = ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra"];
  await expect(chooseLive(newer)).rejects.toThrow(/current sign-in/);
  for (const [index, expected] of newer.entries()) {
    const selection = await chooseLive(["gpt-6-luna", "gpt-5.3-codex-spark", ...newer.slice(index)]);
    expect(selection?.modelId).toBe(expected);
  }
  automatic = false;
  expect((await choose("debug this code"))?.modelId).toBe("manual");
});

it("compares cached Claude models only for included OAuth connections with comparative evidence", async () => {
  const haiku = "claude-haiku-5-5";
  const sonnet = "claude-sonnet-5-6";
  publish({ ...rankings, coding: ["retired", sonnet, haiku], intelligence: [sonnet] });
  const credentials = ["paid", "subscription"].map(id => ({
    id, userId: "user", provider: "anthropic", secretId: id, updatedAt: new Date(0), userPreferences: [],
  }));
  const prisma = {
    user: { findUnique: async () => ({ automaticModel: true }) },
    userModelRoleChoice: { findMany: async () => [] },
    userModelCredential: { findMany: async () => credentials },
    secret: { findFirst: async ({ where }: { where: { id: string } }) => ({ id: where.id, ciphertext: where.id }) },
    modelRouteHold: { findMany: async () => [] },
  } as unknown as PrismaClient;
  const secretStore = { load: async (id: string) => id === "paid" ? "metered" :
    JSON.stringify({ type: "oauth", access: "test", refresh: "test", expires: 9999999999999 }) };
  const choose = (specialty: "coding" | "intelligence") => resolveMemberMainModel(
    { prisma, secretStore }, { userId: "user", spaceId: "space" }, "account", { specialty });
  const previous = modelsDevCatalog.current();
  try {
    modelsDevCatalog.install(undefined);
    expect((await choose("coding"))?.modelId).toBe(haiku);
    modelsDevCatalog.install(parseModelsDev({ anthropic: { models: {
      [sonnet]: { name: "Claude Sonnet 5.6", tool_call: true },
      retired: { name: "Retired", status: "deprecated" },
    } } }));
    expect((await choose("intelligence"))?.modelId).toBe(haiku);
    expect(await choose("coding")).toMatchObject({ modelId: sonnet, credentialId: "subscription", rankedConnections: [] });
    credentials.pop();
    expect(await choose("coding")).toBeNull();
  } finally {
    modelsDevCatalog.install(previous);
  }
});
