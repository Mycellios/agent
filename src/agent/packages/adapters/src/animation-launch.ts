import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  type AppLaunchAsk,
  type AppLaunchChoice,
  resolveAppLaunchAnswer,
  VIDEO_STUDIO_APP_ID,
  ATTACHMENT_MAX_BYTES,
  type LaunchValues,
  type MessageBlock,
  MessageBlock as MessageBlockSchema,
  isAuto,
} from "@mycellios/contracts";
import type { PrismaClient } from "@mycellios/db";
import { attachWorkspaceFileToThread } from "./thread-artifacts.js";
import type { ArtifactStore } from "@mycellios/adapter-kit";

/** The model tool that turns an approved animation card into a video made on this computer. */
export const RENDER_ANIMATION_TOOL = "render_animation";

/** Explicit CLI/development route. Installed Desktops use their authenticated PC transport. */
export function animationEngineDir(env: Record<string, string | undefined> = process.env): string | null {
  const dir = env.MYCELLIOS_ANIMATION_ENGINE_DIR?.trim();
  if (!dir || !path.isAbsolute(dir) || !existsSync(path.join(dir, "render.mjs"))) return null;
  return dir;
}

export interface AnimationEngine {
  renderAnimation(
    plan: unknown,
    options: { outFile: string; workDir: string; signal?: AbortSignal; maxBytes?: number; log?: (line: string) => void },
  ): Promise<{ file: string; bytes: number; sha256: string; seconds: number; scenes: number; speedUp: number }>;
  AnimationError: new (code: string, message: string) => Error & { code: string };
}

export async function loadAnimationEngine(dir: string): Promise<AnimationEngine> {
  return (await import(pathToFileURL(path.join(dir, "render.mjs")).href)) as AnimationEngine;
}

// The engine's looks (scripts/animation-video/looks.mjs); a test keeps this list and the card in step.
export const ENGINE_STYLES = ["2d", "3d", "cartoon", "noir", "synthwave", "galaxy", "glass", "paper", "popart", "vhs", "forest", "rednoir"];
/** A card label such as "Pop art" or "Red noir" to the engine id ("popart", "rednoir"). */
const styleId = (label: string) => label.toLowerCase().replace(/[\s_-]+/g, "");

/**
 * The engine's plan: the settings come only from what the person approved on the card; the model
 * supplies the story and, only when they chose Automatic, the style. The engine validates it again.
 */
export function planFromApproval(
  approved: AppLaunchChoice,
  args: Record<string, unknown>,
): { ok: true; plan: Record<string, unknown> } | { ok: false; error: string } {
  const values: LaunchValues = approved.values;
  const chosen = typeof values.style === "string" ? styleId(values.style) : undefined;
  const proposed = typeof args.style === "string" ? styleId(args.style) : undefined;
  const style = chosen ?? (isAuto(values.style) ? proposed : undefined);
  if (!style || !ENGINE_STYLES.includes(style))
    return { ok: false, error: `Choose a style: ${ENGINE_STYLES.join(", ")}.` };
  if (!Array.isArray(args.scenes)) return { ok: false, error: "scenes must be a list of { title, narration, art? }." };
  const scenes = args.scenes.map((scene) => {
    const entry = scene !== null && typeof scene === "object" ? (scene as Record<string, unknown>) : {};
    // The picture is optional; the engine checks it against its own allowlist.
    return { title: entry.title, narration: entry.narration, ...(entry.art !== undefined ? { art: entry.art } : {}) };
  });
  return {
    ok: true,
    plan: {
      style,
      format: values.format,
      seconds: values.seconds,
      voice: typeof values.voice === "string" ? values.voice.toLowerCase() : undefined,
      music: values.music ?? true,
      subtitles: values.subtitles ?? true,
      finish: values.finish ?? true,
      scenes,
    },
  };
}

/** The most recent card wins, including when dismissed. Never revive an earlier approval. */
export async function latestStudioCard(prisma: PrismaClient, where: { threadId: string; runId: string }) {
  const messages = await prisma.message.findMany({
    where: {
      threadId: where.threadId, runId: where.runId, role: "bot",
      // Only structural keys are plaintext. appLaunch is decrypted by the DB
      // client, and a separate media approval can follow the original card.
      blocks: { array_contains: [{ kind: "ask" }] },
    },
    orderBy: { seq: "desc" },
    select: { blocks: true },
  });
  for (const message of messages) {
    const parsed = MessageBlockSchema.array().safeParse(message.blocks);
    if (!parsed.success) throw new Error("The prior studio card cannot be verified.");
    for (const block of parsed.data.reverse()) {
      if (block.kind === "ask" && block.appLaunch?.appId === VIDEO_STUDIO_APP_ID) {
        const card = block.appLaunch;
        const choice = block.status === "answered" && card.approved
          ? resolveAppLaunchAnswer(card, JSON.stringify({ appLaunch: card.approved })) : null;
        return { card, choice, newestAsk: message === messages[0] };
      }
    }
  }
  return null;
}

export async function approvedLaunchOfRun(prisma: PrismaClient, where: { threadId: string; runId: string }) {
  const current = await latestStudioCard(prisma, where);
  if (!current?.choice) return null;
  const { card, choice } = current;
  return { appId: card.appId, digest: card.digest, choice, engine: card.engine };
}

/** A local approval and a request for an AI quote are mutually exclusive. A quote
 * never approves payment. The regular managed media price card is still mandatory. */
export function studioMediaRequest(
  latest: { card: AppLaunchAsk; choice: AppLaunchChoice | null } | null,
  current: AppLaunchAsk | null,
  name: string,
  managed: boolean,
): { error: string } | { prompt: string } | null {
  if (!latest) return null;
  const { card, choice } = latest;
  if (!choice?.requestVideoQuote || !card.creditVideo || card.engine !== "local-animation" ||
      current?.digest !== card.digest || name !== "generate_video" || !managed)
    return { error: "No AI video price was requested for this card or the managed service is unavailable. Do not try a different service." };
  const { topic, style } = choice.values;
  return { prompt: String(topic).trim() + (typeof style === "string" ? "\nVisual style: " + style : "") };
}

type RenderOnComputer = (request: { plan: Record<string, unknown>; maxBytes: number }) => Promise<unknown>;
type ComputerRenderBlocked = { error: string; code: "COMPUTER_BUSY" };

async function renderLocally(dir: string, plan: Record<string, unknown>, maxBytes: number, signal?: AbortSignal) {
  const engine = await loadAnimationEngine(dir);
  const work = await mkdtemp(path.join(os.tmpdir(), "mycellios-animation-"));
  try {
    const outFile = path.join(work, "video.mp4");
    const { seconds, bytes, sha256 } = await engine.renderAnimation(plan, { outFile, workDir: path.join(work, "stage"), signal, maxBytes });
    return { seconds, bytes, sha256, content: await readFile(outFile, "base64") };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

export function readAnimationResult(value: unknown, maxBytes: number, seconds: number) {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.content !== "string" || raw.content.length > 4 * Math.ceil(maxBytes / 3) ||
      typeof raw.seconds !== "number" || !Number.isFinite(raw.seconds) || raw.seconds <= 0 || raw.seconds > seconds + 0.05) return null;
  const bytes = Buffer.from(raw.content, "base64");
  if (bytes.length !== raw.bytes || bytes.length < 16 || bytes.length > maxBytes ||
      bytes.toString("ascii", 4, 8) !== "ftyp" || bytes.toString("base64") !== raw.content ||
      createHash("sha256").update(bytes).digest("hex") !== raw.sha256) return null;
  return { bytes, seconds: raw.seconds };
}

/** The unique key of the one video a run attaches. */
export const animationReceiptNonce = (runId: string) => "animation:" + createHash("sha256").update(runId).digest("hex");

// Run leases serialize workers. The unique artifact receipt below also survives restarts.
const rendering = new Set<string>();

export async function renderApprovedAnimation(input: {
  prisma: PrismaClient;
  artifacts: ArtifactStore;
  maxUploadSizeBytes?: number;
  spaceId: string;
  userId: string;
  botId: string;
  groupId?: string;
  threadId: string;
  runId: string;
  executionId: string;
  args: Record<string, unknown>;
  signal?: AbortSignal;
  currentOffer: AppLaunchAsk | null;
  prepareComputerRender?: () => Promise<RenderOnComputer | ComputerRenderBlocked>;
}): Promise<{ error: string; code?: "COMPUTER_BUSY" } | { ok: true; artifactId: string; seconds: number; bytes: number; block: Extract<MessageBlock, { kind: "image" | "file" }> }> {
  const dir = input.prepareComputerRender ? null : animationEngineDir();
  if ((!dir && !input.prepareComputerRender) || input.groupId) return { error: "The local animation engine is not available on this computer." };
  const approval = await approvedLaunchOfRun(input.prisma, input);
  if (!approval || approval.engine !== "local-animation" || approval.choice.requestVideoQuote || approval.choice.maximumMicrounits !== 0)
    return { error: "There is no approved animation card in this request. Offer the app first and wait for the approval." };
  if (!input.currentOffer || input.currentOffer.engine !== "local-animation" || approval.digest !== input.currentOffer.digest ||
      !resolveAppLaunchAnswer(input.currentOffer, JSON.stringify({ appLaunch: approval.choice })))
    return { error: "The approved card is out of date. Offer the app again." };
  const planned = planFromApproval(approval.choice, input.args);
  if (!planned.ok) return { error: planned.error };
  const duplicate = { error: "This request already made its video." };
  if (rendering.has(input.runId)) return duplicate;
  rendering.add(input.runId);
  try {
    const clientNonce = animationReceiptNonce(input.runId);
    const { spaceId, userId } = input;
    if (await input.prisma.artifact.findUnique({ where: { spaceId_userId_clientNonce: { spaceId, userId, clientNonce } }, select: { id: true } }))
      return duplicate;
    const maxBytes = Math.min((input.maxUploadSizeBytes ?? ATTACHMENT_MAX_BYTES) - 64 * 1024, 8 * 1024 * 1024);
    if (maxBytes <= 0) return { error: "The video cannot fit the attachment limit." };
    input.signal?.throwIfAborted();
    const computerRender = await input.prepareComputerRender?.();
    input.signal?.throwIfAborted();
    if (computerRender && typeof computerRender !== "function") return computerRender;
    const output = computerRender
      ? await computerRender({ plan: planned.plan, maxBytes })
      : await renderLocally(dir!, planned.plan, maxBytes, input.signal);
    input.signal?.throwIfAborted();
    // Native errors can include paths and untrusted scene text. Only relay fixed
    // advice for a small set of recoverable failures on the authorized PC.
    if (output && typeof output === "object" && "failure" in output) {
      switch (output.failure) {
        case "too_long": return { error: "Shorten the narration to fit the approved duration and use the local renderer." };
        case "too_large": return { error: "The video exceeds the chat attachment limit. Ask for a shorter local video." };
        case "invalid_plan": return { error: "Check the scene lengths and SVG allowlist. Simplify the offending illustration or omit its art and use the local renderer." };
        case "busy": return { error: "Another local render is in progress. Wait until it finishes before trying again." };
        default: return { error: "Check local storage and the first-use voice and video downloads. Do not switch to a paid service." };
      }
    }
    const result = readAnimationResult(output, maxBytes, Number(planned.plan.seconds));
    if (!result) return { error: "The animation failed verification. No video was attached." };
    const attached = await attachWorkspaceFileToThread(
      { prisma: input.prisma, artifacts: input.artifacts, maxUploadSizeBytes: input.maxUploadSizeBytes },
      {
        spaceId, userId, botId: input.botId, runId: input.runId,
        filePath: "video.mp4", bytes: result.bytes, operationId: input.executionId, name: "video.mp4",
        onAttached: async (tx, artifact) => {
          await tx.artifact.update({ where: { id: artifact.id }, data: { clientNonce } });
        },
      },
    );
    return { ok: true, artifactId: attached.artifactId, seconds: result.seconds, bytes: result.bytes.length, block: attached.block };
  } catch (error) {
    input.signal?.throwIfAborted();
    const code = (error as { code?: string }).code;
    return { error: code === "too_long" || code === "invalid_plan" ? `${code}: ${(error as Error).message}` :
      "The video could not be made on this computer. Do not switch to a paid service." };
  } finally {
    rendering.delete(input.runId);
  }
}
