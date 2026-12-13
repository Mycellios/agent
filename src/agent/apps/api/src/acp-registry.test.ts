import { expect, it, vi } from "vitest";
import { createAcpRegistry, registryInstall } from "./acp-registry.js";

it("coalesces public metadata requests and strips executable distribution data", async () => {
  const fetcher = vi.fn(async () => Response.json({ agents: [
    { id: "opencode", name: "OpenCode", version: "1.0.0", distribution: { command: "untrusted" } },
    { id: "../bad", name: "Invalid", version: "1.0.0" },
  ] }));
  const registry = createAcpRegistry(fetcher);
  const expected = [{ id: "opencode", name: "OpenCode", version: "1.0.0", install: "manual" }];
  expect(await Promise.all([registry(), registry()])).toEqual([expected, expected]);
  expect(await registry()).toEqual(expected);
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json",
    expect.objectContaining({ redirect: "error", credentials: "omit" }),
  );
});

it("names the engine that runs an entry and whether a PC can verify its download", async () => {
  const fetcher = vi.fn(async () => Response.json({ agents: [
    { id: "gemini", name: "Gemini CLI", version: "0.71.1", distribution: { npx: { package: "@google/gemini-cli@0.71.1", args: ["--acp"] } } },
    { id: "cursor", name: "Cursor", version: "2026.11.22", distribution: { binary: { "linux-x86_64": {
      archive: "https://downloads.example.test/cursor.tar.gz", cmd: "./cursor-agent", args: ["acp"] } } } },
    { id: "goose", name: "goose", version: "1.61.1", distribution: { binary: { "linux-x86_64": {
      archive: "https://downloads.example.test/goose.tar.bz2", cmd: "./goose", sha256: "a".repeat(64) } } } },
  ] }));
  const listed = await createAcpRegistry(fetcher)();
  expect(listed).toEqual([
    { id: "gemini", name: "Gemini CLI", version: "0.71.1", engine: "gemini", install: "verified" },
    // Cursor publishes no hash: it stays a listing the person installs by hand.
    { id: "cursor", name: "Cursor", version: "2026.11.22", engine: "cursor", install: "manual" },
    { id: "goose", name: "goose", version: "1.61.1", install: "verified" },
  ]);
  // No command, address or argument of an entry reaches a client.
  expect(JSON.stringify(listed)).not.toMatch(/downloads\.example|--acp|cursor-agent/);
  expect(registryInstall({ distribution: { npx: { package: "@google/gemini-cli@latest" } } })).toBe("manual");
});

it("allows retry after an upstream failure", async () => {
  const fetcher = vi.fn(async () => Response.json({ agents: [] }));
  fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
  const registry = createAcpRegistry(fetcher);
  await expect(registry()).rejects.toThrow("ACP registry unavailable");
  await expect(registry()).resolves.toEqual([]);
});
