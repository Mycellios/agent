import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearMycelliosModelLimits,
  managedBackupIds,
  parseMycelliosModelLimits,
  readMycelliosModelLimits,
} from "./mycellios-model-limits.js";

const BASE = "https://www.mycellios.com/v1";
const catalog = {
  object: "list",
  data: [
    { id: "network/qwen", processing: "network" },
    {
      id: "mycellios/managed/deepseek",
      processing: "external",
      context_length: 41_454,
      max_input_tokens: 33_262,
      max_output_tokens: 8_192,
    },
    { id: "broken", context_length: -1, max_output_tokens: 8 },
  ],
};
const ok = () => new Response(JSON.stringify(catalog), { headers: { "content-type": "application/json" } });

afterEach(() => clearMycelliosModelLimits());

describe("Mycellios model limits", () => {
  it("excludes the current model, its aliases, unavailable and unpriced free routes from paid recovery", async () => {
    const prefix = "mycellios/managed/antseed/";
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ data: [
      { id: prefix + "active", aliases: [prefix + "alias"], context_length: 8000 },
      { id: prefix + "offline", available: false, context_length: 8000 },
      { id: "mycellios/managed/free", context_length: 8000 },
      { id: prefix + "next", context_length: 8000 },
    ] }));
    expect(await managedBackupIds(BASE, "key", prefix + "alias", { fetch })).toEqual([prefix + "next"]);
  });

  it("uses qualified AntSeed aliases without overriding exact or ambiguous limits", () => {
    const prefix = "mycellios/managed/antseed/";
    const alias = prefix + "gemini-3-1-flash-lite";
    const row = { id: prefix + "gemini-3.1-flash-lite", aliases: [alias], context_length: 40960 };
    expect(parseMycelliosModelLimits({ data: [row] }).get(alias)).toEqual({ contextWindow: 40960 });
    expect(parseMycelliosModelLimits({ data: [row, { ...row, id: alias, context_length: 32768 }] }).get(alias))
      .toEqual({ contextWindow: 32768 });
    expect(parseMycelliosModelLimits({ data: [row, { ...row, id: prefix + "other" }] }).has(alias)).toBe(false);
  });
  it("waits for external discovery when the canonical catalog omits managed limits", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ data: [{ id: "mycellios/managed/deepseek" }] }))
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(ok());
    const reads = await Promise.all([
      readMycelliosModelLimits(BASE, "key", "mycellios/managed/deepseek", { fetch, now: 0 }),
      readMycelliosModelLimits(BASE, "key", "mycellios/managed/deepseek", { fetch, now: 0 }),
    ]);
    expect(reads).toEqual(Array(2).fill({ contextWindow: 41_454, maxTokens: 8_192 }));
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      `${BASE}/models`, `${BASE}/managed/catalog`, `${BASE}/models`,
    ]);
  });
  it("reads each route's own window and output bound, omitting routes without one", () => {
    const limits = parseMycelliosModelLimits(catalog);
    expect(limits.get("mycellios/managed/deepseek")).toEqual({ contextWindow: 41_454, maxTokens: 8_192 });
    expect(limits.has("network/qwen")).toBe(false);
    expect(limits.has("broken")).toBe(false);
  });

  it("caches one read-only catalog request per endpoint and key", async () => {
    const fetch = vi.fn(async () => ok());
    await readMycelliosModelLimits(BASE, "key", "mycellios/managed/deepseek", { fetch, now: 0 });
    const again = await readMycelliosModelLimits(BASE, "key", "network/qwen", { fetch, now: 1_000 });
    expect(again).toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toBe(`${BASE}/models`);
    expect(init.method).toBe("GET");
  });

  it("falls back to the saved connection when the catalog cannot be read, and retries later", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(new Response("unavailable", { status: 503 }))
      .mockResolvedValueOnce(ok());
    expect(await readMycelliosModelLimits(BASE, "key", "mycellios/managed/deepseek", { fetch, now: 0 })).toBeUndefined();
    expect(await readMycelliosModelLimits(BASE, "key", "mycellios/managed/deepseek", { fetch, now: 1 })).toEqual({
      contextWindow: 41_454,
      maxTokens: 8_192,
    });
  });

  it("keeps the last good window when a later refresh fails instead of shrinking to the default", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(ok())
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValueOnce(ok());
    expect(await readMycelliosModelLimits(BASE, "key", "mycellios/managed/deepseek", { fetch, now: 0 })).toMatchObject({ contextWindow: 41_454 });
    // After the cache lifetime, the refresh fails: the previous read still answers.
    expect(await readMycelliosModelLimits(BASE, "key", "mycellios/managed/deepseek", { fetch, now: 6 * 60_000 })).toMatchObject({ contextWindow: 41_454 });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The failed refresh is not cached; the next run asks again.
    await readMycelliosModelLimits(BASE, "key", "mycellios/managed/deepseek", { fetch, now: 6 * 60_000 + 1 });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("answers an expired read from the last good one at once and refreshes it behind the turn", async () => {
    let finish!: (response: Response) => void;
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(ok())
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce(ok());
    await readMycelliosModelLimits(BASE, "key", "mycellios/managed/deepseek", { fetch, now: 0 });
    // The refresh hangs; the turn does not wait for it.
    expect(await readMycelliosModelLimits(BASE, "key", "mycellios/managed/deepseek", { fetch, now: 6 * 60_000 })).toMatchObject({ contextWindow: 41_454 });
    // One refresh at a time.
    expect(await readMycelliosModelLimits(BASE, "key", "mycellios/managed/deepseek", { fetch, now: 6 * 60_000 + 1 })).toMatchObject({ contextWindow: 41_454 });
    expect(fetch).toHaveBeenCalledTimes(2);
    finish(ok());
    await new Promise((resolve) => setTimeout(resolve, 0));
    // The refreshed read is fresh again: no new request within its lifetime.
    await readMycelliosModelLimits(BASE, "key", "mycellios/managed/deepseek", { fetch, now: 7 * 60_000 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
