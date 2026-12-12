import type { AgentRunRequest, AgentRuntimeEvent } from "@mycellios/adapter-kit";
import type { AppLaunchChoice } from "@mycellios/contracts";
import { describe, expect, it, vi } from "vitest";
import { deviceDraftRequest, readDeviceDraft } from "./animation-draft.js";

const choice = { maximumMicrounits: 0, values: { topic: "Light in motion", style: "3D", seconds: 15 } };
const scene = { title: "First light", narration: "A single light fills the space." };
const valid = JSON.stringify({ scenes: [scene] });
async function draft(events: AgentRuntimeEvent[], answer: AppLaunchChoice = choice) {
  const iter = readDeviceDraft((async function* () { yield* events; })(), answer);
  const result = await iter.next();
  expect(result.done).toBe(true); // No draft text or tool calls reach the chat.
  return result.value;
}

describe("approved storyboard on a device model", () => {
  it("sends only the approved brief to a tool-free local writing pass", () => {
    const request: AgentRunRequest = {
      botId: "b", runId: "r", threadId: "t", model: { provider: "device", id: "local" },
      prompt: "old turn", instructions: "old instructions", tools: [], executeTool: vi.fn(),
      history: [{ role: "user", content: "old message" }], fallbackModels: [{ provider: "cloud", id: "remote" }],
    };
    const pass = deviceDraftRequest(request, choice);
    expect(pass).toMatchObject({ tools: [], history: [], ephemeral: true, model: request.model });
    expect(pass.prompt).toContain("Light in motion");
    expect(pass.prompt).toContain("up to 3 shots");
    expect(pass.executeTool).toBeUndefined();
    expect(pass.fallbackModels).toBeUndefined();
    expect(JSON.stringify(pass)).not.toContain("old");
  });

  it("accepts a complete streamed draft and discards settings, paths and reused 3D artwork", async () => {
    const proposed = JSON.stringify({ seconds: 90, style: "noir", path: "/tmp/x", scenes: [{ ...scene, art: "other", extra: true }] });
    expect(await draft([
      { type: "text", text: "interrupted" }, { type: "text", text: "```json\n", replace: true },
      { type: "text", text: proposed }, { type: "text", text: "\n```" }, { type: "done" },
    ])).toEqual({ scenes: [scene] });
    const automatic = { ...choice, values: { ...choice.values, style: { auto: true as const } } };
    expect(await draft([{ type: "done", text: valid }], automatic)).toMatchObject({ style: "3d" });
    expect(await draft([{ type: "done", text: proposed }], automatic)).toMatchObject({ style: "noir" });
  });

  it("never turns a prose success claim, an interrupted response or a tool request into a video", async () => {
    for (const text of ["I attached it!", "{", "[]", JSON.stringify({ scenes: [] }),
      JSON.stringify({ scenes: [null] }), JSON.stringify({ scenes: Array(13).fill(scene) }),
      JSON.stringify({ scenes: [{ ...scene, narration: "x".repeat(261) }] }), "x".repeat(80_001)])
      expect(await draft([{ type: "done", text }])).toBeNull();
    expect(await draft([{ type: "text", text: valid }])).toBeNull();
    expect(await draft([{ type: "tool", name: "generate_video", args: {}, executionId: "x" }])).toBeNull();
  });
});
