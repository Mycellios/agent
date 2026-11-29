import { t } from "@lingui/core/macro";
import type {
  ExportManifest,
  PrivateCloudCopy,
  PrivateCloudImport,
  PrivateMicoEngine,
  PrivateMicoEngineOptions,
  PrivateMicosBridge,
} from "@mycellios/contracts";
import {
  BOT_INSTRUCTIONS_MAX_LENGTH,
  BOT_NAME_MAX_LENGTH,
  PRIVATE_IMPORT_MAX_MESSAGES,
  PRIVATE_IMPORT_MAX_NOTES,
  PRIVATE_MESSAGE_MAX_LENGTH,
  PRIVATE_NOTE_MAX_LENGTH,
  PRIVATE_NOTE_PATH_MAX_LENGTH,
  referencesPrivateMico,
} from "@mycellios/contracts";
import { desktopBridge } from "./desktop";
import type { RpcClient } from "./rpc";

/** Desktop's Private Micos (specs/private-mico/spec.md); absent in browsers and older Desktops. */
export function privateMicosBridge(): PrivateMicosBridge | undefined {
  return desktopBridge()?.privateMicos;
}

/** Thrown before a request leaves the app when it names a Private Mico. */
export class PrivateMicoBoundaryError extends Error {
  constructor() {
    super("A Private Mico stays on this PC.");
    this.name = "PrivateMicoBoundaryError";
  }
}

/**
 * The cloud boundary: no request to a server may name a Private Mico, its conversations or
 * messages. Every RPC passes here before it is sent.
 */
export function assertNoPrivateMicoReference(input: unknown) {
  if (referencesPrivateMico(input)) throw new PrivateMicoBoundaryError();
}

/** Main-process refusals arrive wrapped by Electron; show their own text in the person's language. */
export function privateErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : "";
  const message = raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
  const known: Record<string, () => string> = {
    "Sign in on this PC to use Private Micos.": () => t`Sign in on this PC to use Private Micos.`,
    "This version of Mycellios Desktop cannot keep Private Micos. Update it to continue.": () =>
      t`This version of Mycellios Desktop cannot keep Private Micos. Update it to continue.`,
    "Add your own key for this provider in the Private Mico settings.": () =>
      t`Add your own key for this provider in the Private Mico settings.`,
    "This PC has no system keychain for your key.": () => t`This PC has no system keychain for your key.`,
    "The passphrase does not open this file.": () => t`The passphrase does not open this file.`,
    "This is not a Private Mico backup.": () => t`This is not a Private Mico backup.`,
    "This Private Mico changed since you opened it. Reopen it and try again.": () =>
      t`This Private Mico changed since you opened it. Reopen it and try again.`,
    "Telemetry export is on in this Desktop, so Private Micos are paused.": () =>
      t`Telemetry export is on in this Desktop, so Private Micos are paused.`,
    "The model did not answer.": () => t`The model did not answer.`,
    "Allow Mycellios Credits for this Private Mico first.": () => t`Allow Mycellios Credits for this Private Mico first.`,
    "Mycellios Credits are not available for Private Micos yet.": () => t`Mycellios Credits are not available for Private Micos yet.`,
    "An attached file is no longer available.": () => t`An attached file is no longer available.`,
    "Attach at most 20 files at once.": () => t`Attach at most 20 files at once.`,
    "This type of file cannot be attached.": () => t`This type of file cannot be attached.`,
    "This file could not be read.": () => t`This file could not be read.`,
    "This file is larger than 10 MiB.": () => t`This file is larger than 10 MiB.`,
    "This file could not be attached.": () => t`This file could not be attached.`,
    "This PC already has the most local MCP servers.": () => t`This PC already has the most local MCP servers.`,
    "Add Mycellios Credits in Billing to use them here.": () => t`Add Mycellios Credits in Billing to use them here.`,
    "Your Mycellios Credits are unavailable right now.": () => t`Your Mycellios Credits are unavailable right now.`,
    "This Credits model is not available for your account.": () => t`This Credits model is not available for your account.`,
    "Sign in again to use Mycellios Credits.": () => t`Sign in again to use Mycellios Credits.`,
    "Choose a Credits model for this Private Mico.": () => t`Choose a Credits model for this Private Mico.`,
    "Too many Credit model calls right now. Try again shortly.": () => t`Too many Credit model calls right now. Try again shortly.`,
    "This model call was already made. Its result is not sent again.": () => t`This model call was already made. Its result is not sent again.`,
    "The Credits model could not answer.": () => t`The Credits model could not answer.`,
    "A Credits model call may have run without an answer, so it was not sent again.": () =>
      t`A Credits model call may have run without an answer, so it was not sent again.`,
  };
  if (Object.hasOwn(known, message)) return known[message]!();
  return message && message.length <= 300 && !message.includes("\n") ? message : t`Something went wrong. Try again.`;
}

/** Desktop's short activity lines, in the person's language when Desktop wrote them itself. */
export function privateActivityText(text: string): string {
  const failed = /^Did not start: (.+)$/.exec(text);
  if (failed) {
    const names = failed[1]!;
    return t`Did not start: ${names}`;
  }
  return text;
}

/** Arguments one per line; environment as NAME=value lines. Blank lines are ignored. */
export function parseMcpServerForm(argsText: string, envText: string): { args: string[]; env: Record<string, string> } | null {
  const args = argsText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const env: Record<string, string> = {};
  for (const line of envText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match) return null;
    env[match[1]!] = match[2]!;
  }
  return { args, env };
}

export const NATIVE_ENGINE_LABELS = { codex: "Codex", claude: "Claude Code", opencode: "OpenCode", gemini: "Gemini CLI", cursor: "Cursor", kimi: "Kimi Code" } as const;
export const KEY_PROVIDER_LABELS = {
  anthropic: "Anthropic", openai: "OpenAI", openrouter: "OpenRouter", "openai-compatible": "OpenAI-compatible",
} as const;

/**
 * The engines that work with nothing more to set up: CLIs signed in on this PC and installed
 * local models. Own keys need a model name, so they are chosen in the Private Mico's settings.
 */
export function privateEngineChoices(options: PrivateMicoEngineOptions): Array<{ key: string; label: string; engine: PrivateMicoEngine }> {
  return [
    ...options.native.map((engine) => {
      const name = NATIVE_ENGINE_LABELS[engine];
      return { key: `native:${engine}`, label: t`${name} on this PC`, engine: { kind: "native" as const, engine, modelId: null } };
    }),
    ...options.device.map((model) => {
      const name = model.label;
      return { key: `device:${model.id}`, label: t`${name} (local model)`, engine: { kind: "device" as const, modelId: model.id } };
    }),
  ];
}

export function engineLabel(engine: PrivateMicoEngine) {
  if (engine.kind === "native") {
    const name = NATIVE_ENGINE_LABELS[engine.engine];
    return t`${name} on this PC`;
  }
  if (engine.kind === "device") {
    const name = engine.modelId;
    return t`${name} (local model)`;
  }
  if (engine.kind === "credits") {
    const model = engine.modelId;
    return t`${model} with Mycellios Credits`;
  }
  const name = KEY_PROVIDER_LABELS[engine.provider], model = engine.modelId;
  return t`${model} with your ${name} key`;
}

const safeNotePath = (value: string) =>
  value
    .split("/")
    .map((part) => part.trim().replace(/^\.+$/, "_"))
    .filter(Boolean)
    .join("/")
    .slice(0, PRIVATE_NOTE_PATH_MAX_LENGTH) || "MEMORY.md";

/** What a cloud Mico's export becomes on this PC: profile, notes and its main conversation. */
export function cloudImportFromManifest(manifest: ExportManifest, engine: PrivateMicoEngine): PrivateCloudImport {
  const messages: PrivateCloudImport["messages"] = [];
  for (const message of manifest.history) {
    if (message.role === "system" || message.progress) continue;
    const text = message.blocks
      .flatMap((block) => (block.kind === "text" ? [block.text] : []))
      .join("\n\n")
      .trim();
    if (!text) continue;
    messages.push({ role: message.role === "user" ? "user" : "assistant", text: text.slice(0, PRIVATE_MESSAGE_MAX_LENGTH), createdAt: message.createdAt });
  }
  const profile = [manifest.bot.title, manifest.bot.description].filter((part) => part?.trim()).join("\n");
  const instructions = (manifest.bot.instructions || profile).slice(0, BOT_INSTRUCTIONS_MAX_LENGTH);
  return {
    name: manifest.bot.name.trim().slice(0, BOT_NAME_MAX_LENGTH) || "Mico",
    instructions,
    engine,
    notes: manifest.memory
      .slice(0, PRIVATE_IMPORT_MAX_NOTES)
      .map((note) => ({ path: safeNotePath(note.path), content: note.content.slice(0, PRIVATE_NOTE_MAX_LENGTH) })),
    messages: messages.slice(-PRIVATE_IMPORT_MAX_MESSAGES),
  };
}

/** The cloud has no conversation import: each conversation becomes Markdown notes there. */
export function cloudNotesFromCopy(copy: PrivateCloudCopy, labels = { you: "You", mico: copy.name }) {
  const notes = copy.notes.map((note) => ({ path: note.path, content: note.content }));
  copy.conversations.forEach((conversation, index) => {
    if (!conversation.messages.length) return;
    const title = conversation.title.trim() || `Conversation ${index + 1}`;
    const slug = title.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "conversation";
    const lines = conversation.messages.map((message) =>
      `**${message.role === "user" ? labels.you : labels.mico}** (${message.createdAt})\n\n${message.text}\n`);
    let part = 1, body = `# ${title}\n\n`;
    const flush = () => {
      notes.push({ path: `conversations/${index + 1}-${slug}${part > 1 ? `-${part}` : ""}.md`, content: body });
      part += 1;
      body = `# ${title} (${part})\n\n`;
    };
    for (const line of lines) {
      for (let start = 0; start < line.length; start += PRIVATE_NOTE_MAX_LENGTH - 200) {
        const piece = line.slice(start, start + PRIVATE_NOTE_MAX_LENGTH - 200);
        if (body.length + piece.length > PRIVATE_NOTE_MAX_LENGTH) flush();
        body += `${piece}\n`;
      }
    }
    flush();
  });
  return notes;
}

type MoveRpc = { export: Pick<RpcClient["export"], "bot">; bots: Pick<RpcClient["bots"], "remove" | "create">; memory: Pick<RpcClient["memory"], "create"> };

/**
 * Cloud → Private, after the person confirmed: read the cloud Mico, keep it on this PC, read the
 * private copy back and only then remove the cloud copy. Content flows only toward the PC.
 */
export async function moveCloudMicoToPrivate(rpc: MoveRpc, botId: string, engine: PrivateMicoEngine, bridge = privateMicosBridge()) {
  if (!bridge) throw new Error(t`Open Mycellios Desktop on this PC to keep a Private Mico.`);
  const manifest = await rpc.export.bot({ botId });
  const mico = await bridge.importFromCloud(cloudImportFromManifest(manifest, engine));
  if (!(await bridge.list()).some((item) => item.id === mico.id)) throw new Error(t`The private copy could not be saved. The Mico stays in the cloud.`);
  try {
    await rpc.bots.remove({ botId, deleteMemories: true });
    return { mico, cloudRemoved: true };
  } catch {
    return { mico, cloudRemoved: false };
  }
}

/**
 * Private → Cloud. Desktop asks for confirmation in its own dialog before it hands over any
 * content; the private copy is removed only after every part reached the cloud.
 */
export async function movePrivateMicoToCloud(rpc: MoveRpc, micoId: string, bridge = privateMicosBridge()) {
  if (!bridge) throw new Error(t`Open Mycellios Desktop on this PC to keep a Private Mico.`);
  const copy = await bridge.prepareCloudMove(micoId);
  if (!copy) return null;
  const bot = await rpc.bots.create({
    name: copy.name,
    instructions: copy.instructions,
    // A new key per move, unrelated to the private id, which never reaches the cloud.
    spawnKey: `private-move-${crypto.randomUUID()}`,
  });
  for (const note of cloudNotesFromCopy(copy, { you: t`You`, mico: copy.name }))
    await rpc.memory.create({ scope: "bot", botId: bot.id, path: note.path, content: note.content });
  await bridge.finishCloudMove(micoId);
  return bot;
}
