import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { animationRequest } from "./host-computer-protocol.js";
import { HostComputerSandbox } from "./host-computer-sandbox.js";
import { startHostComputerServer } from "./host-computer-server.js";

const context = { operationId: "test", traceId: "test", spaceId: "s", userId: "u", runId: "r", signal: new AbortController().signal };
const plan = {
  style: "3d", format: "16:9", seconds: 15, voice: "grave", music: true, subtitles: false, finish: true,
  scenes: [{ title: "Un faro", narration: "Un faro guía a los barcos." }],
};

describe("Desktop animation transport", () => {
  it("rejects executable paths, URLs, extra fields and unbounded settings", () => {
    const request = { hostId: "a".repeat(64), plan, maxBytes: 8 * 1024 * 1024 };
    expect(animationRequest.safeParse(request).success).toBe(true);
    for (const patch of [{ maxBytes: request.maxBytes + 1 }, { hostId: "" }, { executable: "custom" }, { url: "https://example.invalid" },
      { plan: { ...plan, seconds: 91 } }, { plan: { ...plan, scenes: [{ ...plan.scenes[0], art: "s".repeat(12001) }] } },
      { plan: { ...plan, scenes: [{ ...plan.scenes[0], path: "file" }] } }])
      expect(animationRequest.safeParse({ ...request, ...patch }).success).toBe(false);
  });

  it("requires the authorized installation and a private run, and drops access when disconnected", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "studio-transport-"));
    const token = "af".repeat(32);
    const renderAnimation = vi.fn(async () => ({ content: "attached" }));
    const server = await startHostComputerServer({ root, token, hostname: "127.0.0.1", renderAnimation });
    try {
      server.setEnabled(true);
      const client = new HostComputerSandbox("http://127.0.0.1:" + server.port, token);
      const computer = await client.provision({ botId: "owner", homePath: "/unused" }, context);
      const environment = await client.environment(computer, context);
      expect(environment?.animationVideo).toBe(1);
      const hostId = environment!.animationHostId!;
      expect(hostId).not.toBe(token);
      const request = { hostId, plan, maxBytes: 8 * 1024 * 1024 };
      await expect(client.renderAnimation(computer, { ...request, hostId: "0".repeat(64) }, context)).rejects.toThrow();
      expect(() => client.renderAnimation(computer, request, { ...context, runId: undefined })).toThrow();
      expect(() => client.renderAnimation(computer, request, { ...context, projectSessionId: "project" })).toThrow();
      expect(() => client.renderAnimation(computer, request, { ...context, groupFolders: { groupId: "g", folders: [] } })).toThrow();
      expect(renderAnimation).not.toHaveBeenCalled();
      await expect(client.renderAnimation(computer, request, context)).resolves.toEqual({ content: "attached" });
      server.setEnabled(false);
      await expect(client.renderAnimation(computer, request, context)).rejects.toThrow();
      expect(renderAnimation).toHaveBeenCalledTimes(1);
    } finally {
      await server.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
