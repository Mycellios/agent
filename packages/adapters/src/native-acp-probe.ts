import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AcpAgentEngine, NativeEngineModelInfo, NativeSignInMethod } from "@mycellios/contracts";
import { NativeEngineModelSchema, NativeSignInMethodSchema } from "@mycellios/contracts";
import { isAcpSignInRequired } from "./native-acp-agents.js";
import type { NativeCommand } from "./native-agent-process.js";
import { NativeAgentProcess } from "./native-agent-process.js";

/**
 * What an ACP CLI says about itself without a model turn (specs/native-engines/spec.md phase 5):
 * `initialize` lists its sign-in methods, and `session/new` in a throwaway folder either answers
 * with the models it offers (someone is signed in) or with "Authentication required". The session
 * gets no MCP server and no prompt, so nothing is spent. Only allowlisted fields leave this module:
 * method ids, names and kinds, model ids and labels, and a boolean.
 */
export type AcpAgentState = {
  /** Undefined when the CLI could not say (it failed, timed out or answered something else). */
  signedIn?: boolean;
  models?: NativeEngineModelInfo[];
  methods?: NativeSignInMethod[];
};

const PROBE_MS = 10_000;
const FRESH_MS = 60_000;
/** While a sign-in may finish outside Mycellios, the CLI is asked again at most this often. */
const WATCH_FRESH_MS = 10_000;
const FIRST_WAIT_MS = 1_500;
const MAX_MODELS = 128;
const MAX_METHODS = 8;

const fields = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const oneLine = (value: unknown, max: number) =>
  typeof value === "string" && value.trim() && !/[\r\n]/.test(value) ? value.trim().slice(0, max) : undefined;

/**
 * The sign-in methods an ACP `initialize` answer advertises, as the person may start them from
 * Mycellios: one the CLI runs itself (`agent`, its default), or its own program with the given
 * arguments in a visible terminal. Methods that need a key in the environment are left out:
 * Mycellios never types or stores a credential.
 */
export function acpSignInMethods(initialized: unknown): NativeSignInMethod[] {
  const methods = fields(initialized).authMethods;
  if (!Array.isArray(methods)) return [];
  return methods.slice(0, 32).flatMap(value => {
    const method = fields(value);
    const type = method.type ?? "agent";
    if (type !== "agent" && type !== "terminal") return [];
    if (type === "terminal" && !acpTerminalArgs(method)) return [];
    const parsed = NativeSignInMethodSchema.safeParse({ id: method.id, name: oneLine(method.name, 80),
      kind: type === "terminal" ? "terminal" : "browser" });
    return parsed.success ? [parsed.data] : [];
  }).slice(0, MAX_METHODS);
}

/** A terminal method's arguments: short plain strings, and no environment of its own to set. */
export function acpTerminalArgs(method: Record<string, unknown>): string[] | undefined {
  const args = method.args ?? [];
  if (method.env !== undefined && Object.keys(fields(method.env)).length) return undefined;
  if (!Array.isArray(args) || args.length > 16) return undefined;
  return args.every(arg => typeof arg === "string" && arg.length > 0 && arg.length <= 200) ? args as string[] : undefined;
}

/**
 * The models a `session/new` (or `session/load`) answer offers (`models.availableModels`, the ACP
 * session model list), the current one marked default. An answer without them lists nothing.
 */
export function acpSessionModels(session: unknown): { models: NativeEngineModelInfo[]; current?: string } {
  const listing = fields(fields(session).models);
  const available = listing.availableModels;
  if (!Array.isArray(available)) return { models: [] };
  const current = typeof listing.currentModelId === "string" ? listing.currentModelId : undefined;
  const seen = new Set<string>();
  const models = available.slice(0, MAX_MODELS * 2).flatMap(value => {
    const model = fields(value);
    const id = typeof model.modelId === "string" ? model.modelId : undefined;
    if (!id || seen.has(id)) return [];
    seen.add(id);
    const parsed = NativeEngineModelSchema.safeParse({ id, label: oneLine(model.name, 200) ?? id,
      isDefault: id === current, thinkingLevels: [], fast: false });
    return parsed.success ? [parsed.data] : [];
  }).slice(0, MAX_MODELS);
  return { models, ...(current && seen.has(current) ? { current } : {}) };
}

/** Starts the CLI, reads what it advertises and closes it again; never a prompt, never a tool. */
export async function probeAcpAgent(command: NativeCommand, timeoutMs = PROBE_MS): Promise<AcpAgentState> {
  const folder = await mkdtemp(join(tmpdir(), "mycellios-acp-probe-"));
  let child: NativeAgentProcess | undefined;
  try {
    child = new NativeAgentProcess(command, [], folder, () => undefined, () => undefined);
    const initialized = await child.request("initialize", {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "mycellios-probe", version: "0.1.0" },
    }, timeoutMs);
    const methods = acpSignInMethods(initialized);
    try {
      const session = await child.request("session/new", { cwd: folder, mcpServers: [] }, timeoutMs);
      const { models } = acpSessionModels(session);
      return { signedIn: true, models, methods };
    } catch (error) {
      return { ...(isAcpSignInRequired(error) ? { signedIn: false } : {}), methods };
    }
  } catch {
    return {};
  } finally {
    await child?.stop().catch(() => undefined);
    await rm(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }).catch(() => undefined);
  }
}

type Entry = { at: number; value?: AcpAgentState; pending?: Promise<AcpAgentState> };
const cache = new Map<string, Entry>();
const watched = new Map<string, number>();
const cacheKey = (engine: AcpAgentEngine, command: NativeCommand) =>
  JSON.stringify([engine, command.command, command.args ?? []]);

/** Drops the cached answer, so the next read asks the CLI again (after a sign-in or an install). */
export function forgetAcpAgentState(engine: AcpAgentEngine, command?: NativeCommand) {
  if (command) cache.delete(cacheKey(engine, command));
  else for (const key of [...cache.keys()]) if (JSON.parse(key)[0] === engine) cache.delete(key);
}

/** Until `until`, reads ask the CLI again every few seconds instead of once a minute. */
export function watchAcpSignIn(engine: AcpAgentEngine, command: NativeCommand, until: number) {
  watched.set(cacheKey(engine, command), until);
  forgetAcpAgentState(engine, command);
}

/**
 * The CLI's cached answer, so discovery stays fast: a fresh one is reused for a minute, an older one
 * is given at once while the CLI is asked again, and a first read is awaited briefly and otherwise
 * keeps running for the next one.
 */
export async function acpAgentState(engine: AcpAgentEngine, command: NativeCommand,
  options: { probe?: (command: NativeCommand) => Promise<AcpAgentState>; now?: () => number; waitMs?: number } = {},
): Promise<AcpAgentState> {
  const now = options.now ?? Date.now;
  const key = cacheKey(engine, command);
  const entry = cache.get(key);
  const watchedUntil = watched.get(key) ?? 0;
  if (watchedUntil && watchedUntil <= now()) watched.delete(key);
  const fresh = watchedUntil > now() ? WATCH_FRESH_MS : FRESH_MS;
  if (entry?.value && !entry.pending && now() - entry.at < fresh) return entry.value;
  let pending = entry?.pending;
  if (!pending) {
    pending = (options.probe ?? probeAcpAgent)(command).catch(() => ({}));
    const started: Entry = { at: entry?.at ?? 0, value: entry?.value, pending };
    cache.set(key, started);
    void pending.then(value => { if (cache.get(key) === started) cache.set(key, { at: now(), value }); });
  }
  if (entry?.value && watchedUntil <= now()) return entry.value;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">(resolve => { timer = setTimeout(() => resolve("late"), options.waitMs ?? FIRST_WAIT_MS); });
  const result = await Promise.race([pending, late]).finally(() => clearTimeout(timer));
  return result === "late" ? entry?.value ?? {} : result;
}

/** Tests only. */
export function resetAcpAgentStateCache() { cache.clear(); watched.clear(); }
