import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { resolveAppLaunchAnswer } from "@mycellios/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./thread-artifacts.js", () => ({
  attachWorkspaceFileToThread: vi.fn(async (_deps: unknown, input: { bytes: Uint8Array }) => ({
    artifactId: "artifact-1",
    block: { kind: "file", name: "video.mp4", bytes: input.bytes.byteLength },
  })),
}));

import { approvedLaunchOfRun, planFromApproval, readAnimationResult, renderApprovedAnimation, studioMediaRequest } from "./animation-launch.js";
import { DEMO_VIDEO_APP_ID, resolveAppLaunchOffer } from "./app-launch-offers.js";
import { attachWorkspaceFileToThread } from "./thread-artifacts.js";

const values = { topic: "A lighthouse", style: "Noir", seconds: 30, format: "9:16", voice: "Grave", music: false };
const approved = { values, maximumMicrounits: 0 };
const scenes = [{ title: "Uno", narration: "Primera frase." }, { title: "Dos", narration: "Segunda frase." }];

describe("planFromApproval", () => {
  it("takes the settings from the card and only the story from the model", () => {
    const result = planFromApproval(approved, { scenes, style: "cartoon", seconds: 90, format: "16:9" });
    expect(result).toEqual({ ok: true, plan: { style: "noir", format: "9:16", seconds: 30, voice: "grave", music: false, subtitles: true, finish: true, scenes } });
  });

  it("passes the subtitle and film-finish switches from the card, never from the model", () => {
    const off = { values: { ...values, subtitles: false, finish: false }, maximumMicrounits: 0 };
    expect(planFromApproval(off, { scenes, subtitles: true, finish: true })).toMatchObject({ ok: true, plan: { subtitles: false, finish: false } });
  });

  it("lets the model pick the style only when the person chose Automatic", () => {
    const auto = { values: { ...values, style: { auto: true as const } }, maximumMicrounits: 0 };
    expect(planFromApproval(auto, { scenes, style: "3D" })).toMatchObject({ ok: true, plan: { style: "3d" } });
    expect(planFromApproval(auto, { scenes })).toMatchObject({ ok: false });
    expect(planFromApproval(auto, { scenes, style: "anime" })).toMatchObject({ ok: false });
  });

  it("keeps only title and narration from each scene and refuses a missing list", () => {
    const result = planFromApproval(approved, { scenes: [{ title: "A", narration: "B", image: "file:///etc/passwd" }] });
    expect(result).toMatchObject({ ok: true, plan: { scenes: [{ title: "A", narration: "B" }] } });
    expect(planFromApproval(approved, {})).toMatchObject({ ok: false });
  });

  it("passes a scene's picture through as is and nothing else: the engine validates it", () => {
    const art = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000"></svg>';
    const result = planFromApproval(approved, { scenes: [{ title: "A", narration: "B", art, href: "x" }, { title: "C", narration: "D" }] });
    expect(result).toMatchObject({ ok: true, plan: { scenes: [{ title: "A", narration: "B", art }, { title: "C", narration: "D" }] } });
    expect(JSON.stringify(result)).not.toContain("href");
    expect((result as unknown as { plan: { scenes: Record<string, unknown>[] } }).plan.scenes[1]).not.toHaveProperty("art");
  });
});

describe("approvedLaunchOfRun", () => {
  const prisma = (blocks: unknown[][]) =>
    ({ message: { findMany: vi.fn(async () => blocks.map((b) => ({ blocks: b }))) } }) as never;
  const offer = () => ({ ...resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, undefined, {}, { id: "mine" })!, approved });

  it("finds the approval written on this run's card", async () => {
    const found = await approvedLaunchOfRun(prisma([[{ kind: "ask", text: "x", status: "answered", appLaunch: offer() }]]), { threadId: "t", runId: "r" });
    expect(found).toMatchObject({ appId: DEMO_VIDEO_APP_ID, choice: approved });
  });

  it("ignores cards that were never approved and unreadable blocks", async () => {
    const pending = { ...offer(), approved: undefined };
    expect(await approvedLaunchOfRun(prisma([[{ kind: "ask", text: "x", status: "pending", appLaunch: pending }]]), { threadId: "t", runId: "r" })).toBeNull();
    await expect(approvedLaunchOfRun(prisma([[{ nonsense: true }]]), { threadId: "t", runId: "r" })).rejects.toThrow("cannot be verified");
    const dismissed = [{ kind: "ask", text: "x", status: "answered", appLaunch: pending }];
    const prior = [{ kind: "ask", text: "x", status: "answered", appLaunch: offer() }];
    expect(await approvedLaunchOfRun(prisma([dismissed, prior]), { threadId: "t", runId: "r" })).toBeNull();
  });
});

describe("renderApprovedAnimation", () => {
  let engineDir = "";
  const receipts = new Set<string>();
  const plans = () => (globalThis as { __animationPlans?: unknown[] }).__animationPlans ?? [];
  beforeEach(async () => {
    engineDir = await mkdtemp(path.join(os.tmpdir(), "engine-"));
    await mkdir(engineDir, { recursive: true });
    await writeFile(
      path.join(engineDir, "render.mjs"),
      `import {writeFile} from 'node:fs/promises';
       import {createHash} from 'node:crypto';
       export class AnimationError extends Error { constructor(code, message) { super(message); this.code = code; } }
       export async function renderAnimation(plan, {outFile}) {
         globalThis.__animationPlans = [...(globalThis.__animationPlans ?? []), plan];
         if (plan.scenes[0].title === 'boom') throw new AnimationError('too_long', 'too long');
         const file = Buffer.from('0000ftypmp42isom');
         await writeFile(outFile, file);
         return {file: outFile, bytes: file.length, sha256: createHash('sha256').update(file).digest('hex'), seconds: 12, scenes: plan.scenes.length, speedUp: 1};
       }`,
    );
    vi.stubEnv("MYCELLIOS_ANIMATION_ENGINE_DIR", engineDir);
    vi.stubEnv("MYCELLIOS_APP_LAUNCH_CARDS", "true");
    (globalThis as { __animationPlans?: unknown[] }).__animationPlans = [];
    receipts.clear();
    vi.mocked(attachWorkspaceFileToThread).mockClear().mockImplementation(async (_deps, input) => {
      await input.onAttached?.({ artifact: { update: async ({ data }: { data: { clientNonce: string } }) => receipts.add(data.clientNonce) } } as never, { id: "artifact-1" } as never);
      return { artifactId: "artifact-1", block: { kind: "file", name: "video.mp4", bytes: input.bytes.byteLength } as never };
    });
  });
  afterEach(() => vi.unstubAllEnvs());

  const offerNow = () => resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, undefined)!;
  const run = (overrides: Record<string, unknown> = {}, runId = `run-${Math.random()}`) =>
    renderApprovedAnimation({
      prisma: { artifact: { findUnique: async ({ where }: { where: { spaceId_userId_clientNonce: { clientNonce: string } } }) =>
        receipts.has(where.spaceId_userId_clientNonce.clientNonce) ? { id: "artifact-1" } : null }, message: { findMany: async () => [{ blocks: [{ kind: "ask", text: "x", status: "answered", appLaunch: { ...offerNow(), approved } }] }] } } as never,
      artifacts: {} as never, spaceId: "s", userId: "u", botId: "b", threadId: "t", runId, executionId: "e",
      args: { scenes }, currentOffer: offerNow(), ...overrides,
    });

  it("exposes the engine only through the approved card and attaches the video", async () => {
    expect(offerNow()).toMatchObject({ engine: "local-animation", demo: { perUnitMicrounits: 0 } });
    const made = await run();
    expect(made).toMatchObject({ ok: true, artifactId: "artifact-1", seconds: 12 });
    expect(vi.mocked(attachWorkspaceFileToThread).mock.calls[0]![1]).toMatchObject({ filePath: "video.mp4", name: "video.mp4" });
    expect(plans()).toHaveLength(1);
    expect(plans()[0]).toMatchObject({ style: "noir", format: "9:16", seconds: 30, voice: "grave", music: false });
  });

  it("refuses without an approved card, a stale digest or a second render in the same run", async () => {
    expect(await run({ prisma: { message: { findMany: async () => [] } } })).toMatchObject({ error: expect.stringContaining("no approved") });
    expect(await run({ currentOffer: { ...offerNow(), digest: "0".repeat(64) } })).toMatchObject({ error: expect.stringContaining("out of date") });
    expect(plans()).toHaveLength(0);
    expect(await run({}, "same")).toMatchObject({ ok: true });
    expect(await run({}, "same")).toMatchObject({ error: expect.stringContaining("already") });
  });

  it("reports an engine failure by code and lets the person try again", async () => {
    const failing = { args: { scenes: [{ title: "boom", narration: "x" }] } };
    expect(await run(failing, "again")).toMatchObject({ error: "too_long: too long" });
    expect(await run({}, "again")).toMatchObject({ ok: true });
  });

  it("keeps private Desktop diagnostics out of chat and recommends a local correction", async () => {
    for (const [failure, advice] of [["invalid_plan", "SVG"], ["too_long", "Shorten"], ["too_large", "attachment"],
      ["busy", "in progress"], ["private native error", "Do not switch"]] as const) {
      const result = await run({ prepareComputerRender: async () => async () => ({ failure, detail: "private native error" }) });
      expect(result).toMatchObject({ error: expect.stringContaining(advice) });
      expect(JSON.stringify(result)).not.toContain("private native error");
    }
    expect(attachWorkspaceFileToThread).not.toHaveBeenCalled();
  });

  it("is unavailable when the engine directory is not configured", async () => {
    vi.stubEnv("MYCELLIOS_ANIMATION_ENGINE_DIR", "");
    expect(await run()).toMatchObject({ error: expect.stringContaining("not available") });
    expect(await readFile(path.join(engineDir, "render.mjs"), "utf8")).toContain("renderAnimation");
  });
});

describe("Desktop delivery and Credit boundaries", () => {
  const card = resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, undefined, {}, { id: "ownerPC", creditVideo: true })!;
  const other = resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, undefined, {}, { id: "anotherPC" })!;
  const quote = { ...approved, requestVideoQuote: true as const };
  it("binds the free local approval to this PC, with no administrative setup", () => {
    expect(card.engine).toBe("local-animation");
    expect(card.digest).not.toEqual(other.digest);
    expect(resolveAppLaunchOffer(DEMO_VIDEO_APP_ID, undefined, { MYCELLIOS_APP_LAUNCH_CARDS: "false" }, { id: "ownerPC" })).toBeNull();
  });
  it("keeps quote requests separate from charges, images and local approvals", () => {
    const answer = (choice: unknown) => JSON.stringify({ appLaunch: choice });
    expect(resolveAppLaunchAnswer(card, answer(quote))).toEqual(quote);
    expect(resolveAppLaunchAnswer(other, answer(quote))).toBeNull();
    expect(resolveAppLaunchAnswer(card, answer({ ...quote, maximumMicrounits: 1 }))).toBeNull();
    expect(studioMediaRequest({ card, choice: quote }, card, "generate_video", true)).toEqual({ prompt: "A lighthouse\nVisual style: Noir" });
    for (const name of ["generate_image", "make_demo_video", "generate_video"]) {
      expect(studioMediaRequest({ card, choice: approved }, card, name, true)).toHaveProperty("error");
      expect(studioMediaRequest({ card, choice: null }, card, name, true)).toHaveProperty("error");
      expect(studioMediaRequest({ card, choice: quote }, card, name, false)).toHaveProperty("error");
      expect(studioMediaRequest({ card, choice: quote }, other, name, true)).toHaveProperty("error");
    }
  });
  it("refuses a corrupt, oversized, substituted or too long MP4 from the host", () => {
    const bytes = Buffer.from("0000ftypisommp42");
    const value = { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), content: bytes.toString("base64"), seconds: 8 };
    expect(readAnimationResult(value, 32, 10)).toEqual({ bytes, seconds: 8 });
    expect(readAnimationResult(value, 15, 10)).toBeNull();
    for (const patch of [{ content: "bad" }, { bytes: 9 }, { sha256: "bad" }, { seconds: 11 }, { seconds: 0 }])
      expect(readAnimationResult({ ...value, ...patch }, 32, 10)).toBeNull();
  });
});
