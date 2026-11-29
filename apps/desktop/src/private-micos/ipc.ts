import { constants } from "node:fs";
import { copyFile, lstat, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import type { IpcMainInvokeEvent } from "electron";
import type { AgentRuntime } from "@mycellios/adapter-kit";
import type { CommandSandboxSettings } from "@mycellios/adapters/command-sandbox";
import { visiblePrivateMcpArgs, type PrivateMcpServerLaunch } from "@mycellios/adapters/private-mico-tools";
import type {
  PrivateAttachment,
  PrivateCloudCopy,
  PrivateCreditModel,
  PrivateMcpServer,
  PrivateMico,
  PrivateMicoArchive,
  PrivateMicoEngineOptions,
  PrivateMicoEvent,
  PrivateMicosStatus,
} from "@mycellios/contracts";
import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_MAX_COUNT,
  DEVICE_MODEL_PROVIDER_ID,
  PRIVATE_ATTACHMENT_DIR,
  PRIVATE_MCP_MAX_SERVERS,
  PRIVATE_MICO_KEY_PROVIDERS,
  PrivateCloudImportSchema,
  PrivateConversationIdSchema,
  PrivateCreditsSchema,
  PrivateMcpServerIdSchema,
  PrivateMcpServerInputSchema,
  PrivateExportSchema,
  PrivateImportFileSchema,
  PrivateKeySchema,
  PrivateMessagesInputSchema,
  PrivateMicoCreateSchema,
  PrivateMicoIdSchema,
  PrivateMicoKeyProviderSchema,
  PrivateMicoUpdateSchema,
  PrivateNoteSchema,
  PrivateNoteTargetSchema,
  PrivateSendSchema,
  privateAttachmentMimeType,
  privateEndpointIsLoopback,
} from "@mycellios/contracts";
import type { PrivateMicoBridge as DirectPrivateMicoBridge } from "../../../../packages/contracts/src/direct-channel/private-mico.js";
import { openPrivateExport, PRIVATE_EXPORT_MAX_BYTES, sealPrivateExport } from "./export-file.js";
import { PrivateMicoLanes, type PrivateModelAccess, type PrivateToolSet } from "./lanes.js";
import { PrivateMicoStore, removePrivateStores, type PrivateMcpLaunch, type SqliteOpen } from "./store.js";

/** A confirmed move to the cloud may finish within this time; later it asks again. */
const CLOUD_MOVE_WINDOW_MS = 30 * 60_000;
/** Without this PC's computer access, the signed-in account is checked again after this time. */
const ACCOUNT_CHECK_MS = 10 * 60_000;
type Schema<T> = { safeParse(value: unknown): { success: true; data: T } | { success: false } };

export interface PrivateMicosDeps {
  ipcMain: { handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void };
  /** The configured app's own main frame on its owned origin. */
  trusted(event: IpcMainInvokeEvent): boolean;
  /** The account that allowed this PC's computer access (host-computer executionScope), or undefined. */
  scope(): string | undefined;
  /**
   * The account signed in to the main window, read from the server session when this PC's
   * computer access is off. Private Micos do not depend on that access: revoking it keeps
   * them on this PC for the same account. Undefined when nobody is signed in.
   */
  signedInScope?(): Promise<string | undefined>;
  /** Desktop profile folder for the stores and the Micos' folders. */
  dir: string;
  /** The 32-byte store key, wrapped by the OS keychain (local-data-key.ts). */
  key(protectedDataExists: boolean): Promise<Buffer>;
  /** Removes the key record together with the stores. */
  removeKey(): Promise<void>;
  sqlite(): Promise<SqliteOpen | null>;
  /** The OS keychain for API keys; usable() is false without a real store. */
  secrets: { usable(): boolean; encrypt(value: string): Uint8Array; decrypt(value: Uint8Array): string };
  runtime: AgentRuntime;
  tools(options: {
    home: string;
    stateDir: string;
    notes: { read(path: string): string | undefined; save(path: string, content: string): void };
    /** The owner's command sandbox when it is on (flag and per-PC setting); writes stay in `home`. */
    commandSandbox: () => CommandSandboxSettings | undefined;
    /** The local MCP servers this Mico enabled, with their launch settings. */
    mcpServers: PrivateMcpServerLaunch[];
    onMcpFailed(names: string[]): void;
  }): PrivateToolSet | Promise<PrivateToolSet>;
  /** The OS command sandbox for agent commands when the flag and the owner's setting turn it on. */
  commandSandbox(): CommandSandboxSettings | undefined;
  engines(): Promise<Pick<PrivateMicoEngineOptions, "native" | "device">>;
  /**
   * The cloud's Credit model calls for Private Micos that allowed them (credits.ts). It is asked
   * only for such a Mico; absent in builds that cannot reach the private model route.
   */
  credits?: {
    models(): Promise<PrivateCreditModel[]>;
    model(modelId: string): Promise<PrivateModelAccess>;
  };
  emit(event: PrivateMicoEvent): void;
  confirm(event: IpcMainInvokeEvent, prompt: { message: string; detail: string; confirm: string }): Promise<boolean>;
  chooseSave(event: IpcMainInvokeEvent, defaultName: string): Promise<string | null>;
  chooseOpen(event: IpcMainInvokeEvent): Promise<string | null>;
  /** Desktop's file dialog for chat attachments (several files, the chat's own types). */
  chooseAttachments(event: IpcMainInvokeEvent): Promise<string[]>;
  /** True while this process exports telemetry that could carry turn content. */
  telemetryActive(): boolean;
}

function parse<T>(schema: Schema<T>, value: unknown): T {
  const result = schema.safeParse(value);
  // The rejected value is never echoed: it may be private content.
  if (!result.success) throw new Error("Invalid Private Mico request.");
  return result.data;
}

const keyName = (provider: string) => `key:${provider}`;
const fileName = (name: string) =>
  `${name.normalize("NFKD").replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "mico"}.mycellios-private`;

/** A copied attachment's name: the original one, made safe, keeping its extension. */
function attachmentName(original: string, attempt: number) {
  const parsed = path.parse(path.basename(original));
  const stem = parsed.name.normalize("NFKC").replace(/[^\p{L}\p{N} ._-]+/gu, "-").replace(/^[.\s-]+|[.\s]+$/g, "").slice(0, 100) || "file";
  const extension = parsed.ext.toLowerCase().replace(/[^.a-z0-9]/g, "").slice(0, 11);
  return `${stem}${attempt > 1 ? ` (${attempt})` : ""}${extension}`;
}

const visibleMcpServer = (server: PrivateMcpLaunch): PrivateMcpServer => ({
  id: server.id,
  name: server.name,
  command: server.command,
  args: visiblePrivateMcpArgs(server),
  envNames: Object.keys(server.env).sort(),
  createdAt: server.createdAt,
});

/**
 * Native side of the Private Mico bridge (specs/private-mico/spec.md). Every handler answers
 * only the owned main frame, opens the store of the account signed in on this PC and deletes
 * any other account's store first. Content travels only between this process and that frame.
 */
export function installPrivateMicos(deps: PrivateMicosDeps) {
  // The window and any direct device session (specs/direct-device-channel) see the same events.
  const listeners = new Set<(event: PrivateMicoEvent) => void>();
  const emit = (event: PrivateMicoEvent) => {
    deps.emit(event);
    for (const listener of listeners) {
      try { listener(event); } catch { /* A closing session never breaks the window's feed. */ }
    }
  };
  let current: { scope: string; store: PrivateMicoStore; lanes: PrivateMicoLanes } | undefined;
  let opening: Promise<NonNullable<typeof current>> | undefined;
  const cloudMoves = new Map<string, number>();
  /** The signed-in account last read from the server while computer access is off. */
  let checked: { scope: string; at: number } | undefined;

  const workspaceRoot = (scope: string) => path.join(deps.dir, "workspaces", scope);
  const validScope = (value: string | undefined) => (value && /^[a-f0-9]{64}$/.test(value) ? value : undefined);
  /** The account whose Private Micos may be open right now (synchronous, for running turns). */
  const scopeNow = () => validScope(deps.scope()) ?? checked?.scope;

  /**
   * Computer access names the account when it is on. Without it (never allowed, or revoked from
   * the File menu) the main window's own session does: Private Micos stay with their account.
   * Offline, the account checked last in this run keeps them open.
   */
  async function resolveScope(): Promise<string | undefined> {
    const host = validScope(deps.scope());
    if (host || !deps.signedInScope) return host;
    if (checked && Date.now() - checked.at < ACCOUNT_CHECK_MS) return checked.scope;
    let signedIn: string | undefined;
    try {
      signedIn = validScope(await deps.signedInScope());
    } catch {
      return checked?.scope;
    }
    checked = signedIn ? { scope: signedIn, at: Date.now() } : undefined;
    return signedIn;
  }

  async function close() {
    const previous = current;
    current = undefined;
    if (!previous) return;
    await previous.lanes.close();
    previous.store.close();
  }

  async function open(): Promise<NonNullable<typeof current>> {
    const scope = await resolveScope();
    if (!scope) throw new Error("Sign in on this PC to use Private Micos.");
    if (current?.scope === scope) return current;
    opening ??= (async () => {
      const sqlite = await deps.sqlite();
      if (!sqlite) throw new Error("This version of Mycellios Desktop cannot keep Private Micos. Update it to continue.");
      await close();
      // Another account's Private Micos never stay on this PC once a new account opens them.
      await removePrivateStores(deps.dir, scope);
      const exists = await stat(path.join(deps.dir, `${scope}.db`)).then(() => true, () => false);
      const key = await deps.key(exists);
      const store = await PrivateMicoStore.open({ dir: deps.dir, scope, key, sqlite });
      key.fill(0);
      if (scopeNow() !== scope) {
        store.close();
        throw new Error("The account on this PC changed.");
      }
      const enabledServers = (mico: PrivateMico) => {
        const wanted = new Set(mico.mcpServerIds);
        return store.mcpLaunches().filter((server) => wanted.has(server.id));
      };
      const lanes = new PrivateMicoLanes({
        store: () => {
          if (current?.store !== store || scopeNow() !== scope) throw new Error("The account on this PC changed.");
          return store;
        },
        runtime: deps.runtime,
        workspace: (micoId) => path.join(workspaceRoot(scope), PrivateMicoIdSchema.parse(micoId)),
        tools: (mico, home, conversationId) => deps.tools({
          home,
          stateDir: path.join(workspaceRoot(scope), ".state"),
          notes: {
            read: (notePath) => store.listNotes(mico.id).find((note) => note.path === notePath)?.content,
            save: (notePath, content) => {
              const note = parse(PrivateNoteSchema, { micoId: mico.id, path: notePath, content });
              store.saveNote(note.micoId, note.path, note.content);
              emit({ type: "changed" });
            },
          },
          commandSandbox: () => deps.commandSandbox(),
          mcpServers: enabledServers(mico).map(({ id, name, command, args, env }) => ({ id, name, command, args, env })),
          // Only the configured names: a server's own output may hold anything.
          onMcpFailed: (names) =>
            emit({ type: "activity", conversationId, text: `Did not start: ${names.join(", ")}`.slice(0, 200) }),
        }),
        // A new sandbox choice or server setup starts new sessions (the folder rules travel with them).
        toolsKey: (mico) =>
          createHash("sha256")
            .update(JSON.stringify([deps.commandSandbox() ?? null, enabledServers(mico).map((server) => [server.id, server.createdAt])]))
            .digest("hex"),
        model: (mico) => modelFor(store, mico),
        emit: emit,
      });
      current = { scope, store, lanes };
      return current;
    })().finally(() => { opening = undefined; });
    return opening;
  }

  async function modelFor(store: PrivateMicoStore, mico: PrivateMico): Promise<PrivateModelAccess> {
    // A configured exporter would record turn content; a Private Mico does not run then.
    if (deps.telemetryActive()) throw new Error("Telemetry export is on in this Desktop, so Private Micos are paused.");
    const engine = mico.engine;
    if (engine.kind === "native") {
      return {
        agentEngine: engine.engine,
        nativeConfig: engine.modelId ? { modelId: engine.modelId } : null,
        model: { provider: `native-${engine.engine}`, id: "default" },
      };
    }
    if (engine.kind === "device") return { model: { provider: DEVICE_MODEL_PROVIDER_ID, id: engine.modelId } };
    if (engine.kind === "credits") {
      // Content leaves this PC only for a Mico whose person allowed it in Desktop's dialog.
      if (!mico.creditsAllowedAt) throw new Error("Allow Mycellios Credits for this Private Mico first.");
      if (!deps.credits) throw new Error("Mycellios Credits are not available for Private Micos yet.");
      if (!engine.modelId) throw new Error("Choose a Credits model for this Private Mico.");
      return deps.credits.model(engine.modelId);
    }
    const loopback = Boolean(engine.baseUrl && privateEndpointIsLoopback(engine.baseUrl));
    const wrapped = store.getSecret(keyName(engine.provider));
    if (!wrapped && !(engine.provider === "openai-compatible" && loopback))
      throw new Error("Add your own key for this provider in the Private Mico settings.");
    return {
      model: {
        provider: engine.provider,
        id: engine.modelId,
        // A local server without authentication still receives a placeholder key.
        apiKey: wrapped ? deps.secrets.decrypt(wrapped) : "local",
        ...(engine.baseUrl ? { baseUrl: engine.baseUrl } : {}),
        ...(loopback ? { allowPrivateEndpoint: true } : {}),
        thinkingLevel: null,
      },
    };
  }

  async function removeMico(state: NonNullable<typeof current>, id: string) {
    await state.lanes.forget(id);
    state.store.deleteMico(id);
    await rm(path.join(workspaceRoot(state.scope), id), { recursive: true, force: true });
    emit({ type: "changed" });
  }

  /**
   * Deletes every Private Mico on this PC: sign-out or a new account. Revoking this PC's
   * computer access only closes the store (`close`); the data stays for the same account.
   */
  async function wipe() {
    cloudMoves.clear();
    checked = undefined;
    await opening?.catch(() => undefined);
    await close();
    await removePrivateStores(deps.dir);
    await deps.removeKey();
    emit({ type: "changed" });
  }

  function handle(channel: string, run: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) {
    deps.ipcMain.handle(`desktop.privateMicos.${channel}`, async (event, ...args) => {
      if (!deps.trusted(event)) throw new Error("Private Micos are available only in the Mycellios window.");
      return run(event, ...args);
    });
  }

  handle("status", async (): Promise<PrivateMicosStatus> => {
    if (!(await deps.sqlite())) return { available: false, reason: "unsupported" };
    if (!(await resolveScope())) return { available: false, reason: "signed-out" };
    try {
      await open();
      return { available: true };
    } catch {
      return { available: false, reason: "locked" };
    }
  });
  handle("list", async () => (await open()).store.listMicos());
  handle("create", async (_event, input) => {
    const value = parse(PrivateMicoCreateSchema, input);
    const mico = (await open()).store.createMico(value);
    emit({ type: "changed" });
    return mico;
  });
  handle("update", async (_event, input) => {
    const value = parse(PrivateMicoUpdateSchema, input);
    const mico = (await open()).store.updateMico(value);
    emit({ type: "changed" });
    return mico;
  });
  handle("remove", async (event, id) => {
    const micoId = parse(PrivateMicoIdSchema, id), state = await open();
    const mico = state.store.getMico(micoId);
    const confirmed = await deps.confirm(event, {
      message: `Delete ${mico.name}?`,
      detail: "Its conversations, notes and folder on this PC are deleted. This cannot be undone.",
      confirm: "Delete",
    });
    if (!confirmed || current !== state) return false;
    await removeMico(state, micoId);
    return true;
  });
  handle("conversations", async (_event, id) => (await open()).store.listConversations(parse(PrivateMicoIdSchema, id)));
  handle("createConversation", async (_event, id) => {
    const conversation = (await open()).store.createConversation(parse(PrivateMicoIdSchema, id));
    emit({ type: "changed" });
    return conversation;
  });
  handle("messages", async (_event, input) => {
    const value = parse(PrivateMessagesInputSchema, input);
    return (await open()).store.messages(value.conversationId, value.afterSeq ?? 0);
  });
  /** Checks each named file again: inside this Mico's attachments folder, a plain file, in bounds. */
  async function storedAttachments(state: NonNullable<typeof current>, micoId: string, paths: readonly string[]) {
    const folder = path.join(workspaceRoot(state.scope), micoId);
    const files: PrivateAttachment[] = [];
    for (const relative of new Set(paths)) {
      const name = relative.slice(PRIVATE_ATTACHMENT_DIR.length + 1);
      const mimeType = privateAttachmentMimeType(name);
      const info = await lstat(path.join(folder, PRIVATE_ATTACHMENT_DIR, name)).catch(() => undefined);
      if (!mimeType || !info?.isFile() || info.size > ATTACHMENT_MAX_BYTES) throw new Error("An attached file is no longer available.");
      files.push({ path: relative, name, mimeType, bytes: info.size });
    }
    return files;
  }

  handle("send", async (_event, input) => {
    const value = parse(PrivateSendSchema, input), state = await open();
    const conversation = state.store.getConversation(value.conversationId);
    const attachments = value.attachments?.length ? await storedAttachments(state, conversation.micoId, value.attachments) : undefined;
    const { message, created } = state.store.appendMessage(value.conversationId, {
      role: "user", text: value.text, clientId: value.clientId, ...(attachments ? { attachments } : {}),
    });
    if (created) {
      emit({ type: "message", message });
      state.lanes.enqueue(conversation.micoId, conversation.id, "person");
    }
    return message;
  });
  handle("attach", async (event, id): Promise<PrivateAttachment[]> => {
    const conversationId = parse(PrivateConversationIdSchema, id), state = await open();
    const { micoId } = state.store.getConversation(conversationId);
    const chosen = await deps.chooseAttachments(event);
    if (!chosen.length || current !== state) return [];
    if (chosen.length > ATTACHMENT_MAX_COUNT) throw new Error("Attach at most 20 files at once.");
    // Every file is checked before any is copied, so a refusal leaves nothing behind.
    const sources = await Promise.all(chosen.map(async (source) => {
      const mimeType = privateAttachmentMimeType(source);
      const info = await stat(source).catch(() => undefined);
      if (!mimeType) throw new Error("This type of file cannot be attached.");
      if (!info?.isFile()) throw new Error("This file could not be read.");
      if (info.size > ATTACHMENT_MAX_BYTES) throw new Error("This file is larger than 10 MiB.");
      return { source, mimeType };
    }));
    const folder = path.join(workspaceRoot(state.scope), micoId, PRIVATE_ATTACHMENT_DIR);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const copied: PrivateAttachment[] = [];
    for (const { source, mimeType } of sources) {
      for (let attempt = 1; ; attempt += 1) {
        const name = attachmentName(source, attempt);
        try {
          // Never replaces an existing file in the Mico's folder.
          await copyFile(source, path.join(folder, name), constants.COPYFILE_EXCL);
          const bytes = (await stat(path.join(folder, name))).size;
          copied.push({ path: `${PRIVATE_ATTACHMENT_DIR}/${name}`, name, mimeType, bytes });
          break;
        } catch (error) {
          if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST") || attempt >= 100)
            throw new Error("This file could not be attached.");
        }
      }
    }
    return copied;
  });
  handle("stop", async (_event, id) => {
    await (await open()).lanes.stop(parse(PrivateConversationIdSchema, id));
  });
  handle("notes", async (_event, id) => (await open()).store.listNotes(parse(PrivateMicoIdSchema, id)));
  handle("saveNote", async (_event, input) => {
    const value = parse(PrivateNoteSchema, input);
    const note = (await open()).store.saveNote(value.micoId, value.path, value.content);
    emit({ type: "changed" });
    return note;
  });
  handle("removeNote", async (_event, input) => {
    const value = parse(PrivateNoteTargetSchema, input);
    (await open()).store.removeNote(value.micoId, value.path);
    emit({ type: "changed" });
  });
  handle("engines", async (): Promise<PrivateMicoEngineOptions> => {
    const state = await open();
    const saved = new Set(state.store.secretNames());
    const local = await deps.engines().catch(() => ({ native: [], device: [] }));
    return {
      ...local,
      keys: PRIVATE_MICO_KEY_PROVIDERS.filter((provider) => saved.has(keyName(provider))),
      credits: Boolean(deps.credits),
    };
  });
  handle("setKey", async (_event, input) => {
    const value = parse(PrivateKeySchema, input);
    // Keys go into the OS keychain or nowhere; an owner-only file is not enough for them.
    if (!deps.secrets.usable()) throw new Error("This PC has no system keychain for your key.");
    (await open()).store.setSecret(keyName(value.provider), deps.secrets.encrypt(value.key));
  });
  handle("removeKey", async (_event, provider) => {
    (await open()).store.removeSecret(keyName(parse(PrivateMicoKeyProviderSchema, provider)));
  });
  handle("setCredits", async (event, input) => {
    const value = parse(PrivateCreditsSchema, input), state = await open();
    const mico = state.store.getMico(value.id);
    if (value.allowed) {
      // The page cannot answer this dialog: only the person allows content to leave this PC.
      const confirmed = await deps.confirm(event, {
        message: `Use Mycellios Credits for ${mico.name}?`,
        detail:
          "While this is on, every model call of this Private Mico goes through the Mycellios cloud and is paid with " +
          "your Credits. The conversation's messages, notes and tool results leave this PC for those calls. The cloud " +
          "keeps only the usual usage records (model, tokens and cost), not the conversation, which stays stored on " +
          "this PC. You can turn this off at any time.",
        confirm: "Use Credits",
      });
      if (!confirmed || current !== state) return false;
    }
    state.store.setCredits(mico.id, value.allowed);
    emit({ type: "changed" });
    return true;
  });
  handle("creditModels", async (_event, id): Promise<PrivateCreditModel[]> => {
    const mico = (await open()).store.getMico(parse(PrivateMicoIdSchema, id));
    // Nothing is asked of the server for a Mico that did not allow Credits.
    if (!mico.creditsAllowedAt) throw new Error("Allow Mycellios Credits for this Private Mico first.");
    if (!deps.credits) throw new Error("Mycellios Credits are not available for Private Micos yet.");
    return deps.credits.models();
  });
  handle("mcpServers", async () => (await open()).store.mcpLaunches().map(visibleMcpServer));
  handle("addMcpServer", async (event, input): Promise<PrivateMcpServer | null> => {
    const value = parse(PrivateMcpServerInputSchema, input), state = await open();
    if (state.store.mcpLaunches().length >= PRIVATE_MCP_MAX_SERVERS) throw new Error("This PC already has the most local MCP servers.");
    const shown = visiblePrivateMcpArgs(value);
    const names = Object.keys(value.env).sort();
    // The page cannot answer this dialog: a command runs on this PC only after the person agrees here.
    const confirmed = await deps.confirm(event, {
      message: `Let Private Micos start ${value.name} on this PC?`,
      detail:
        `Command: ${[value.command, ...shown].join(" ").slice(0, 1_000)}\n` +
        (names.length ? `Environment: ${names.join(", ")} (values stay in the encrypted store)\n` : "") +
        "\nIt runs with your permissions whenever a Private Mico you enable it for answers. Only add commands you trust.",
      confirm: "Add server",
    });
    if (!confirmed || current !== state) return null;
    const server = state.store.addMcpServer(value);
    emit({ type: "changed" });
    return visibleMcpServer(server);
  });
  handle("removeMcpServer", async (_event, id) => {
    const serverId = parse(PrivateMcpServerIdSchema, id), state = await open();
    state.store.removeMcpServer(serverId);
    emit({ type: "changed" });
  });
  handle("exportFile", async (event, input) => {
    const value = parse(PrivateExportSchema, input), state = await open();
    const archive = state.store.archive(value.id);
    const file = await deps.chooseSave(event, fileName(archive.name));
    if (!file) return false;
    await writeFile(file, await sealPrivateExport(archive, value.passphrase), { mode: 0o600 });
    return true;
  });
  handle("importFile", async (event, input) => {
    const value = parse(PrivateImportFileSchema, input), state = await open();
    const file = await deps.chooseOpen(event);
    if (!file) return null;
    if ((await stat(file)).size > PRIVATE_EXPORT_MAX_BYTES) throw new Error("This file is too large.");
    const archive = await openPrivateExport(await readFile(file, "utf8"), value.passphrase);
    const mico = state.store.importArchive(archive);
    emit({ type: "changed" });
    return mico;
  });
  handle("importFromCloud", async (_event, input) => {
    const value = parse(PrivateCloudImportSchema, input), state = await open();
    const archive: PrivateMicoArchive = {
      name: value.name,
      instructions: value.instructions,
      engine: value.engine,
      notes: value.notes,
      conversations: value.messages.length
        ? [{ title: "", createdAt: value.messages[0]!.createdAt, messages: value.messages }]
        : [],
    };
    const mico = state.store.importArchive(archive);
    emit({ type: "changed" });
    return mico;
  });
  handle("prepareCloudMove", async (event, id): Promise<PrivateCloudCopy | null> => {
    const micoId = parse(PrivateMicoIdSchema, id), state = await open();
    const archive = state.store.archive(micoId);
    // The page cannot answer this dialog: content leaves the PC only after the person confirms here.
    const confirmed = await deps.confirm(event, {
      message: `Move ${archive.name} to the cloud?`,
      detail:
        "Its instructions, notes and conversations are uploaded to your Mycellios account and removed from this PC. " +
        "Conversations become notes there.",
      confirm: "Move to the cloud",
    });
    if (!confirmed || current !== state) return null;
    cloudMoves.set(micoId, Date.now());
    return {
      name: archive.name,
      instructions: archive.instructions,
      notes: archive.notes,
      conversations: archive.conversations.map(({ title, messages }) => ({
        title,
        messages: messages.map(({ role, text, createdAt }) => ({ role, text, createdAt })),
      })),
    };
  });
  handle("finishCloudMove", async (_event, id) => {
    const micoId = parse(PrivateMicoIdSchema, id), state = await open();
    const confirmedAt = cloudMoves.get(micoId);
    if (confirmedAt === undefined || Date.now() - confirmedAt > CLOUD_MOVE_WINDOW_MS)
      throw new Error("Confirm the move again.");
    cloudMoves.delete(micoId);
    await removeMico(state, micoId);
  });
  handle("signedOut", async () => {
    await wipe();
  });

  /**
   * The same store and lanes for the phone or web over the direct encrypted channel. A run is
   * named by its conversation: one turn runs per conversation, and stop acts on it.
   */
  const directBridge: DirectPrivateMicoBridge = {
    async list(signal) {
      signal.throwIfAborted();
      const state = await open();
      const micos = state.store.listMicos();
      return {
        micos: micos.map((mico) => ({ id: mico.id, name: mico.name })),
        conversations: micos.flatMap((mico) => state.store.listConversations(mico.id).map((conversation) => ({
          id: conversation.id, micoId: conversation.micoId, title: conversation.title, updatedAt: conversation.updatedAt,
        }))),
      };
    },
    async send(input, signal) {
      signal.throwIfAborted();
      if (input.fileIds?.length) throw new Error("Files are not available for Private Micos yet.");
      const state = await open();
      const micoId = parse(PrivateMicoIdSchema, input.micoId);
      const conversation = input.conversationId
        ? state.store.getConversation(parse(PrivateConversationIdSchema, input.conversationId))
        : state.store.createConversation(micoId);
      if (conversation.micoId !== micoId) throw new Error("This conversation belongs to another Private Mico.");
      const value = parse(PrivateSendSchema, { conversationId: conversation.id, text: input.text, clientId: input.clientNonce });
      const { message, created } = state.store.appendMessage(conversation.id, { role: "user", text: value.text, clientId: value.clientId });
      if (created) {
        emit({ type: "message", message });
        state.lanes.enqueue(conversation.micoId, conversation.id, "person");
      }
      return { conversationId: conversation.id, runId: conversation.id };
    },
    async stream(input, push) {
      const state = await open();
      const conversationId = parse(PrivateConversationIdSchema, input.conversationId);
      state.store.getConversation(conversationId);
      const listener = (event: PrivateMicoEvent) => {
        if (event.type === "message" && event.message.conversationId === conversationId) {
          push({ kind: "message", conversationId, data: event.message });
        } else if (event.type === "draft" && event.conversationId === conversationId) {
          push({ kind: "delta", conversationId, data: { text: event.text } });
        } else if (event.type === "activity" && event.conversationId === conversationId) {
          push({ kind: "status", conversationId, data: { activity: event.text } });
        } else if (event.type === "state" && event.conversationId === conversationId) {
          push({ kind: event.state === "idle" ? "done" : "status", conversationId,
            data: { state: event.state, waiting: event.waiting, ...(event.error ? { error: event.error } : {}) } });
        }
      };
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async stop(input, signal) {
      signal.throwIfAborted();
      await (await open()).lanes.stop(parse(PrivateConversationIdSchema, input.runId));
      return { stopped: true };
    },
  };

  return {
    directBridge,
    wipe,
    close,
    /** A turn still running or waiting: updates and quitting wait for it. */
    isBusy: () => current?.lanes.isBusy() ?? false,
  };
}
