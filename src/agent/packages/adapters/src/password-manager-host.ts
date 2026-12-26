import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  type CliRunner,
  findPasswordManagerCli,
  windowsAutomationAdapter,
  PasswordManagerError,
  type PasswordManagerItem,
  type PasswordManagerKind,
  PasswordManagerSource,
  type PasswordManagerStatus,
  type RevealedSecret,
  type SecretApprovalRequest,
} from "./password-manager.js";

/**
 * The Desktop side of the Mico password tools (specs/agent-command-sandbox/spec.md,
 * "Password managers"). A Mico finds an item by title, then asks to use one field of it; the
 * owner answers a native prompt on this PC for every use. An allowed value never goes back to
 * the model or the server: it becomes an environment variable of the same run's next commands
 * on this PC, and those commands' output is redacted with its encoded forms.
 */

export const PASSWORD_MANAGER_TOOL_NAMES = ["password_search", "password_use"] as const;
export const PASSWORD_MANAGER_KINDS = ["1password", "bitwarden"] as const satisfies readonly PasswordManagerKind[];

/** An allowed value lasts for the rest of its run, and never longer than this. */
export const PASSWORD_SECRET_TTL_MS = 30 * 60_000;
const SEARCH_TTL_MS = 30 * 60_000;
const MAX_SECRETS_PER_RUN = 8;
const MAX_FOUND_PER_RUN = 200;
const MAX_RUNS = 64;
const MAX_WAITING_PROMPTS = 2;

/** Names a command already depends on, or that change how programs start, are never replaced. */
const RESERVED_NAMES = new Set([
  "PATH", "PATHEXT", "HOME", "USER", "USERNAME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA",
  "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PSMODULEPATH", "TEMP", "TMP", "TMPDIR", "SHELL", "PWD", "LANG",
  "PROGRAMDATA", "PROGRAMFILES", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR", "BW_SESSION",
]);
const RESERVED_PREFIXES = ["MYCELLIOS_", "NODE_", "NPM_", "LD_", "DYLD_", "PYTHON", "ELECTRON_", "GIT_", "SSH_", "OP_", "BW_"];

export const passwordEnvName = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]{2,63}$/, "Use an upper-case name such as SITE_PASSWORD.")
  .refine(
    (name) => !RESERVED_NAMES.has(name) && !RESERVED_PREFIXES.some((prefix) => name.startsWith(prefix)),
    "Choose another variable name; that one is reserved.",
  );

const manager = z.enum(PASSWORD_MANAGER_KINDS);
export const passwordManagerRequest = z.discriminatedUnion("op", [
  z.object({ op: z.literal("check_ia"), query: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/) }),
  z.object({ op: z.literal("search"), query: z.string().trim().min(1).max(128), manager: manager.optional() }),
  z.object({
    op: z.literal("use"),
    manager,
    itemId: z.string().min(1).max(64),
    field: z.string().min(1).max(64),
    purpose: z.string().trim().min(1).max(500),
    env: passwordEnvName,
  }),
]);
export type PasswordManagerRequest = z.infer<typeof passwordManagerRequest>;

/** What the owner sees in the native prompt: the title and vault come from the CLI, the purpose from the Mico. */
export interface PasswordUseApproval extends SecretApprovalRequest {
  mico: string;
  /** The variable the value would be given to, so the owner knows where it goes. */
  env: string;
}

/**
 * Opens the 1Password app (its own URL scheme) so the owner can unlock it or turn on its CLI
 * integration. The scheme is not documented beyond opening the app, so Desktop never relies on a
 * deeper link; the owner finishes in 1Password itself.
 */
export const ONEPASSWORD_APP_URL = "onepassword://settings";

/** What the owner reads when a manager is not ready, in the tool error and in Settings. */
export const PASSWORD_MANAGER_GUIDANCE: Record<PasswordManagerKind, Partial<Record<PasswordManagerStatus, string>>> = {
  "1password": {
    signed_out:
      "1Password is locked on this PC or its CLI integration is off. The owner can choose Open 1Password in Mycellios Desktop (Settings, Computer), unlock the app and turn on Settings > Developer > Integrate with 1Password CLI, then ask again.",
    unavailable: "The 1Password CLI (op) could not start on this PC.",
  },
  bitwarden: {
    locked:
      "Bitwarden is locked on this PC. The owner can unlock it in the Mycellios Desktop prompt or with Unlock Bitwarden in Settings, Computer, then ask again.",
    signed_out:
      "Bitwarden is not signed in on this PC. The owner signs in once with bw login in their own terminal, then unlocks it from Mycellios Desktop.",
    unavailable: "The Bitwarden CLI (bw) could not start on this PC.",
  },
};

/**
 * The native Bitwarden unlock prompt in Desktop main. `attempt` sends one master password to
 * the CLI and answers whether the vault opened; the prompt resolves true only after a success.
 */
export interface BitwardenUnlockRequest {
  /** The Mico whose request found the vault locked; absent when the owner unlocks from Settings. */
  mico?: string;
  signal?: AbortSignal;
  attempt: (masterPassword: string) => Promise<boolean>;
}

export type PasswordToolResult =
  | { ok: true; [key: string]: unknown }
  | { ok: false; code: string; error: string };

interface RunSecrets {
  botId: string;
  at: number;
  /** The owner closed the unlock prompt in this run: it is not shown again for the same run. */
  unlockDeclined?: boolean;
  found: Map<string, PasswordManagerItem>;
  secrets: Map<string, { secret: RevealedSecret; at: number }>;
}

export interface PasswordManagerHostOptions {
  /** The native prompt in Desktop main. Must resolve true only on the owner's explicit Allow. */
  approve: (request: PasswordUseApproval) => Promise<boolean>;
  /** The native Bitwarden unlock prompt; absent means a locked vault only gets guidance. */
  unlock?: (request: BitwardenUnlockRequest) => Promise<boolean>;
  /** Finds an installed CLI; tests replace it. */
  find?: (kind: PasswordManagerKind) => string | undefined;
  /** CLI interpreter prefix for tests (for example node and a fake script). */
  command?: (kind: PasswordManagerKind, file: string) => { file: string; args?: string[] };
  run?: CliRunner;
  env?: Record<string, string>;
  now?: () => number;
}

const NAMES: Record<PasswordManagerKind, string> = { "1password": "1Password", bitwarden: "Bitwarden" };

function failure(error: unknown): PasswordToolResult {
  if (error instanceof PasswordManagerError) return { ok: false, code: error.code, error: error.message };
  if ((error as { name?: unknown } | undefined)?.name === "AbortError")
    return { ok: false, code: "denied", error: "The request ended before the owner answered." };
  return { ok: false, code: "failed", error: "The password manager could not answer." };
}

export class PasswordManagerHost {
  readonly #sources = new Map<PasswordManagerKind, PasswordManagerSource>();
  readonly #runs = new Map<string, RunSecrets>();
  #prompts: Promise<unknown> = Promise.resolve();
  #waiting = 0;
  /** The run whose request opened the Bitwarden session ("settings" for the owner's own unlock). */
  #bitwardenOpener?: { botId?: string; key?: string };
  constructor(private readonly options: PasswordManagerHostOptions) {}

  #now() {
    return (this.options.now ?? Date.now)();
  }

  /** The password manager CLIs installed on this PC, checked each time (installs can change). */
  managers(): PasswordManagerKind[] {
    return PASSWORD_MANAGER_KINDS.filter((kind) => Boolean(this.#cli(kind)));
  }

  // Never switch the existing CLI identity or search a personal vault automatically.
  managedVault(file = this.#cli("1password")) {
    if (this.options.command || !file) return false;
    if (process.platform === "win32") {
      const expected = windowsAutomationAdapter(homedir(), process.env.MIGRATION_OP_BINARY);
      return !!expected && file.replaceAll("/", "\\").toLowerCase() === expected.toLowerCase();
    }
    const expected = path.join(homedir(), ".local/bin/op");
    return process.platform === "linux" && file === expected && process.env.MIGRATION_OP_BINARY === expected;
  }

  #cli(kind: PasswordManagerKind) {
    return (this.options.find ?? ((value) => findPasswordManagerCli(value)))(kind);
  }

  #source(kind: PasswordManagerKind) {
    const file = this.#cli(kind);
    if (!file) return undefined;
    let source = this.#sources.get(kind);
    if (!source) {
      source = new PasswordManagerSource({
        kind,
        command: this.options.command?.(kind, file) ?? { file },
        // read() asks the owner before it reaches the CLI, for that exact item and field.
        approve: (request) =>
          this.options.approve({ ...request, mico: request.mico || "A Mico", env: request.destination ?? "" }),
        ...(this.options.run ? { run: this.options.run } : {}),
        ...(this.options.env ? { env: this.options.env } : {}),
        ...(this.options.now ? { now: this.options.now } : {}),
      });
      this.#sources.set(kind, source);
    }
    return source;
  }

  #run(botId: string, runId: string, create: boolean) {
    const key = JSON.stringify([botId, runId]);
    let run = this.#runs.get(key);
    if (run && this.#now() - run.at > PASSWORD_SECRET_TTL_MS) {
      this.#runs.delete(key);
      run = undefined;
    }
    if (!run && create) {
      if (this.#runs.size >= MAX_RUNS) this.#runs.delete(this.#runs.keys().next().value!);
      run = { botId, at: this.#now(), found: new Map(), secrets: new Map() };
      this.#runs.set(key, run);
    }
    return run;
  }

  async handle(
    scope: { botId: string; runId?: string; botName?: string },
    request: PasswordManagerRequest,
    signal: AbortSignal,
  ): Promise<PasswordToolResult> {
    if (!scope.runId) return { ok: false, code: "invalid", error: "Passwords can only be used inside a Mico's turn." };
    try {
      if (request.op === "check_ia") {
        if (!this.managedVault() || signal.aborted)
          return { ok: false, code: "unavailable", error: "Managed vault unavailable." };
        const file = this.#cli("1password");
        if (!file || !this.managedVault(file))
          return { ok: false, code: "unavailable", error: "Managed vault unavailable." };
        const source = new PasswordManagerSource({
          kind: "1password", command: { file }, approve: async () => false,
          ...(this.options.run ? { run: this.options.run } : {}),
        });
        const match = await source.hasManagedCandidate(request.query);
        if (signal.aborted || !this.managedVault())
          return { ok: false, code: "unavailable", error: "Managed vault unavailable." };
        return { ok: true, match };
      }
      return request.op === "search"
        ? await this.#search({ botId: scope.botId, runId: scope.runId, botName: scope.botName }, request, signal)
        : await this.#use({ botId: scope.botId, runId: scope.runId, botName: scope.botName }, request, signal);
    } catch (error) {
      return failure(error);
    }
  }

  /** One prompt at a time for the whole PC; undefined when too many requests already wait. */
  #serial<T>(prompt: () => Promise<T>): Promise<T> | undefined {
    if (this.#waiting >= MAX_WAITING_PROMPTS) return undefined;
    this.#waiting++;
    const turn = this.#prompts.then(prompt);
    this.#prompts = turn.catch(() => undefined);
    return turn.finally(() => {
      this.#waiting--;
    });
  }

  /**
   * A manager's state, after offering the owner the native Bitwarden unlock when the vault is
   * locked (once per run). The master password goes from the prompt to the CLI only.
   */
  async #ready(
    kind: PasswordManagerKind,
    source: PasswordManagerSource,
    scope: { botId: string; runId: string; botName?: string } | undefined,
    signal: AbortSignal | undefined,
  ): Promise<PasswordManagerStatus> {
    const status = await source.status();
    if (status !== "locked" || kind !== "bitwarden" || !this.options.unlock) return status;
    const run = scope ? this.#run(scope.botId, scope.runId, true)! : undefined;
    if (run?.unlockDeclined) return status;
    const unlocked = await this.#serial(async () => {
      signal?.throwIfAborted();
      // Another request may have opened the vault while this one waited.
      if ((await source.status()) === "ready") return true;
      return this.options.unlock!({
        ...(scope ? { mico: scope.botName?.trim() || "A Mico" } : {}),
        ...(signal ? { signal } : {}),
        attempt: async (masterPassword) => {
          try {
            await source.unlock(masterPassword);
            return true;
          } catch (error) {
            if (error instanceof PasswordManagerError && error.code === "locked") return false;
            throw error;
          }
        },
      });
    });
    if (unlocked !== true || !source.unlocked) {
      // Closed without a success: the same run does not ask again. A failed attempt never
      // stores a session, so nothing is left open.
      if (run && unlocked === false) run.unlockDeclined = true;
      return "locked";
    }
    this.#bitwardenOpener = scope ? { botId: scope.botId, key: JSON.stringify([scope.botId, scope.runId]) } : {};
    return "ready";
  }

  /** The state of each installed manager, without prompting (for Settings). */
  async statuses() {
    const result: Partial<Record<PasswordManagerKind, PasswordManagerStatus>> = {};
    for (const kind of this.managers()) {
      try {
        result[kind] = (await this.#source(kind)?.status()) ?? "unavailable";
      } catch {
        result[kind] = "unavailable";
      }
    }
    return result;
  }

  /** The owner unlocks Bitwarden from Settings; true when the vault is open afterwards. */
  async unlockBitwarden(signal?: AbortSignal) {
    const source = this.#source("bitwarden");
    if (!source) return false;
    return (await this.#ready("bitwarden", source, undefined, signal)) === "ready";
  }

  async #search(
    scope: { botId: string; runId: string; botName?: string },
    request: Extract<PasswordManagerRequest, { op: "search" }>,
    signal: AbortSignal,
  ): Promise<PasswordToolResult> {
    const kinds = request.manager ? [request.manager] : this.managers();
    if (!kinds.length) return { ok: false, code: "unavailable", error: "No password manager CLI is installed on this PC." };
    const run = this.#run(scope.botId, scope.runId, true)!;
    const items: Array<{ manager: PasswordManagerKind; item_id: string; title: string; vault?: string; fields: string[] }> = [];
    const managers: Array<{ manager: PasswordManagerKind; status: string; guidance?: string }> = [];
    for (const kind of kinds) {
      const source = this.#source(kind);
      if (!source) {
        managers.push({ manager: kind, status: "unavailable" });
        continue;
      }
      const status = await this.#ready(kind, source, scope, signal);
      const guidance = PASSWORD_MANAGER_GUIDANCE[kind][status];
      managers.push({ manager: kind, status, ...(guidance ? { guidance } : {}) });
      if (status !== "ready") continue;
      for (const item of await source.search(request.query, 20)) {
        const key = `${kind}:${item.id}`;
        run.found.delete(key);
        if (run.found.size >= MAX_FOUND_PER_RUN) run.found.delete(run.found.keys().next().value!);
        run.found.set(key, item);
        items.push({ manager: kind, item_id: item.id, title: item.title, ...(item.vault ? { vault: item.vault } : {}), fields: item.fields });
      }
    }
    return { ok: true, items, managers };
  }

  async #use(
    scope: { botId: string; runId: string; botName?: string },
    request: Extract<PasswordManagerRequest, { op: "use" }>,
    signal: AbortSignal,
  ): Promise<PasswordToolResult> {
    const run = this.#run(scope.botId, scope.runId, false);
    const item = run && this.#now() - run.at <= SEARCH_TTL_MS ? run.found.get(`${request.manager}:${request.itemId}`) : undefined;
    // The prompt names the item as the manager titled it, never as the Mico describes it.
    if (!run || !item)
      return { ok: false, code: "invalid", error: "Find the item with password_search in this turn first, then use its item_id." };
    if (!run.secrets.has(request.env) && run.secrets.size >= MAX_SECRETS_PER_RUN)
      return { ok: false, code: "invalid", error: `A turn can use at most ${MAX_SECRETS_PER_RUN} passwords.` };
    const source = this.#source(request.manager);
    if (!source) return { ok: false, code: "unavailable", error: `${NAMES[request.manager]} is not installed on this PC.` };
    const status = await this.#ready(request.manager, source, scope, signal);
    if (status !== "ready")
      return {
        ok: false,
        code: status,
        error: PASSWORD_MANAGER_GUIDANCE[request.manager][status] ?? `${NAMES[request.manager]} is not ready on this PC.`,
      };
    // One prompt at a time: the owner answers each request on its own.
    const turn = this.#serial(() => this.#ask(scope, request, item, source, signal));
    if (!turn)
      return { ok: false, code: "denied", error: "Another password request is waiting for the owner. Wait for that answer first." };
    {
      const secret = await turn;
      // Turning the tools off, a cancelled run or an expired search while the prompt was open
      // ends the request: the value is not kept for a run that is gone.
      if (this.#run(scope.botId, scope.runId, false) !== run)
        return { ok: false, code: "denied", error: "Passwords were turned off or this turn ended before the owner answered." };
      run.secrets.set(request.env, { secret, at: this.#now() });
      return {
        ok: true,
        env: request.env,
        title: item.title,
        field: request.field,
        note: `The owner allowed it. Your next commands on this PC in this turn get it as the environment variable ${request.env}; their output hides it. Never print, save or send it anywhere the owner did not ask for.`,
      };
    }
  }

  async #ask(
    scope: { botId: string; botName?: string },
    request: Extract<PasswordManagerRequest, { op: "use" }>,
    item: PasswordManagerItem,
    source: PasswordManagerSource,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const secret = await source.read(item, request.field, request.purpose, {
      mico: scope.botName?.trim() || "A Mico",
      destination: request.env,
      ...(item.vault ? { vault: item.vault } : {}),
      signal,
    });
    // An answer that arrives after the turn ended is never kept.
    signal.throwIfAborted();
    return secret;
  }

  /** The allowed values of this run for its next command, with every form to redact. */
  commandSecrets(botId: string, runId: string | undefined) {
    if (!runId) return undefined;
    const run = this.#run(botId, runId, false);
    if (!run?.secrets.size) return undefined;
    const env: Record<string, string> = {};
    const redactions: string[] = [];
    for (const [name, entry] of run.secrets) {
      if (this.#now() - entry.at > PASSWORD_SECRET_TTL_MS) {
        run.secrets.delete(name);
        continue;
      }
      env[name] = entry.secret.reveal();
      redactions.push(...entry.secret.redactions);
    }
    return Object.keys(env).length ? { env, redactions } : undefined;
  }

  /** Whether bytes hold a value this Mico was allowed, so a file cannot carry it back out. */
  contains(botId: string, bytes: Uint8Array) {
    if (!this.#runs.size || !bytes.byteLength) return false;
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (const run of this.#runs.values()) {
      if (run.botId !== botId) continue;
      for (const { secret } of run.secrets.values())
        if (secret.redactions.some((form) => buffer.includes(form))) return true;
    }
    return false;
  }

  /** Closes the Bitwarden session a run (or one Mico's runs) opened, with its values. */
  #lockOpenedBy(match: (opener: { botId?: string; key?: string }) => boolean) {
    if (this.#bitwardenOpener && match(this.#bitwardenOpener)) {
      this.#bitwardenOpener = undefined;
      this.#sources.get("bitwarden")?.lock();
    }
  }

  forgetRun(botId: string, runId: string) {
    const key = JSON.stringify([botId, runId]);
    this.#runs.delete(key);
    this.#lockOpenedBy((opener) => opener.key === key);
  }

  forgetBot(botId: string) {
    for (const [key, run] of this.#runs) if (run.botId === botId) this.#runs.delete(key);
    this.#lockOpenedBy((opener) => opener.botId === botId);
  }

  /** Ends every allowed value and search; also locks Bitwarden again. */
  forgetAll() {
    this.#runs.clear();
    this.#bitwardenOpener = undefined;
    for (const source of this.#sources.values()) source.lock();
  }
}
