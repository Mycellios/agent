import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { inspect } from "node:util";

/**
 * Password manager credential source for Desktop (specs/agent-command-sandbox/spec.md,
 * "Password managers"). It reads one field of one item from the 1Password CLI (`op`) or the
 * Bitwarden CLI (`bw`) already installed and signed in on the owner's PC, only after the owner
 * approves that exact item and field. Values never appear in arguments, errors or logs; a read
 * value is wrapped so that serializing or printing it shows "[redacted]", and it carries the
 * forms the existing secret-redaction path must register before the value reaches a command.
 */

export type PasswordManagerKind = "1password" | "bitwarden";
export type PasswordManagerStatus = "ready" | "locked" | "signed_out" | "unavailable";
export type PasswordManagerErrorCode = "unavailable" | "locked" | "signed_out" | "not_found" | "denied" | "invalid" | "failed" | "timeout";

export class PasswordManagerError extends Error {
  constructor(readonly code: PasswordManagerErrorCode, message: string) {
    super(message);
    this.name = "PasswordManagerError";
  }
}

/** Item metadata only: never a value. */
export interface PasswordManagerItem {
  manager: PasswordManagerKind;
  id: string;
  title: string;
  vault?: string;
  vaultId?: string;
  /** Field labels the agent may ask for, such as "username" or "password". */
  fields: string[];
}

export interface SecretApprovalRequest {
  manager: PasswordManagerKind;
  itemId: string;
  title: string;
  field: string;
  /** Why the Mico needs it, shown to the owner verbatim as untrusted text. */
  purpose: string;
  /** The Mico asking and the item's vault, when the caller knows them, for the owner's prompt. */
  mico?: string;
  vault?: string;
  /** Where an allowed value goes, such as an environment variable of the next commands. */
  destination?: string;
  /** Ends a pending prompt when the request that asked for it ends. */
  signal?: AbortSignal;
}

export type ApproveSecret = (request: SecretApprovalRequest) => Promise<boolean>;

export interface CliResult {
  code: number;
  stdout: string;
}

export type CliRunner = (
  file: string,
  args: string[],
  options: { env: Record<string, string>; timeoutMs: number; maxBytes: number },
) => Promise<CliResult>;

const REDACTED = "[redacted]";

/** Raw, encoded and per-line forms, so an echoed, encoded or wrapped value is still redacted. */
export function secretRedactionForms(value: string) {
  const forms = new Set<string>();
  // Shorter values would redact ordinary text; such a value is not a usable credential anyway.
  if (value.length < 4) return [];
  const add = (form: string) => {
    if (form.length >= 4) forms.add(form);
  };
  add(value);
  add(Buffer.from(value).toString("base64"));
  add(Buffer.from(value).toString("base64url"));
  add(encodeURIComponent(value));
  for (const line of value.split(/\r?\n/)) add(line.trim());
  return [...forms];
}

/** A revealed value that refuses to be printed, serialized or logged by accident. */
export class RevealedSecret {
  readonly #value: string;
  readonly redactions: readonly string[];
  constructor(value: string, readonly source: { manager: PasswordManagerKind; itemId: string; field: string }) {
    this.#value = value;
    this.redactions = Object.freeze(secretRedactionForms(value));
  }
  /** The value itself, for the one destination the owner approved. */
  reveal() {
    return this.#value;
  }
  toString() {
    return REDACTED;
  }
  toJSON() {
    return REDACTED;
  }
  [inspect.custom]() {
    return `RevealedSecret(${this.source.manager}:${this.source.field}) ${REDACTED}`;
  }
}

/** Only what the CLIs need to find their configuration and the desktop app integration. */
const FORWARDED_ENV = [
  "PATH", "PATHEXT", "HOME", "USER", "LOGNAME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA",
  "XDG_CONFIG_HOME", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "SystemRoot", "SystemDrive", "windir", "TEMP", "TMP", "TMPDIR",
  "LANG", "OP_ACCOUNT", "OP_CONFIG_DIR", "BITWARDENCLI_APPDATA_DIR", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE",
];

export function passwordManagerEnvironment(env: NodeJS.ProcessEnv = process.env) {
  const result: Record<string, string> = {};
  const wanted = new Set(FORWARDED_ENV.map((name) => name.toUpperCase()));
  for (const [name, value] of Object.entries(env)) if (value !== undefined && wanted.has(name.toUpperCase())) result[name] = value;
  return result;
}

/** Spawns without a shell, bounded in time and output; output never reaches an error message. */
export const defaultCliRunner: CliRunner = (file, args, options) =>
  new Promise((resolve, reject) => {
    const child = spawn(file, args, { env: options.env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const finish = (result: CliResult | PasswordManagerError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (result instanceof PasswordManagerError) reject(result);
      else resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(new PasswordManagerError("timeout", "The password manager did not answer in time."));
    }, options.timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > options.maxBytes) {
        child.kill("SIGKILL");
        finish(new PasswordManagerError("failed", "The password manager answer was too large."));
        return;
      }
      chunks.push(chunk);
    });
    // Diagnostics can quote item data; they are drained and dropped.
    child.stderr.resume();
    child.on("error", () => finish(new PasswordManagerError("unavailable", "The password manager CLI could not start.")));
    child.on("close", (code) => finish({ code: code ?? 1, stdout: Buffer.concat(chunks).toString("utf8") }));
  });

const CLI_NAMES: Record<PasswordManagerKind, string[]> = {
  "1password": ["op"],
  bitwarden: ["bw"],
};

// Only the trusted host configuration supplies the installation directory.
// Accept a single vendor segment under this profile and the exact adapter suffix.
export function windowsAutomationAdapter(home: string | undefined, configured: string | undefined) {
  if (!home || !/^[a-z]:[\\/]/i.test(home) || !configured) return undefined;
  const file = configured.replaceAll("/", "\\");
  const prefix = path.win32.join(home, "AppData", "Local") + "\\";
  if (!file.toLowerCase().startsWith(prefix.toLowerCase())) return undefined;
  if (!/^[a-z0-9][a-z0-9_-]*\\1PasswordAutomation\\op\.exe$/i.test(file.slice(prefix.length)))
    return undefined;
  return file;
}

/**
 * Finds an installed CLI on PATH. Windows needs a real executable: npm's `bw.cmd` script
 * cannot run without a shell, so only the standalone `bw.exe` qualifies.
 */
export function findPasswordManagerCli(
  kind: PasswordManagerKind,
  options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; exists?: (file: string) => boolean } = {},
) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  const operations = platform === "win32" ? path.win32 : path.posix;
  if (kind === "1password" && platform === "win32" && env.MIGRATION_OP_BINARY !== undefined) {
    const adapter = windowsAutomationAdapter(env.USERPROFILE, env.MIGRATION_OP_BINARY);
    return adapter && exists(adapter) ? adapter : undefined;
  }
  const pathValue = Object.entries(env).find(([name]) => name.toUpperCase() === "PATH")?.[1] ?? "";
  for (const directory of pathValue.split(platform === "win32" ? ";" : ":")) {
    if (!directory || !operations.isAbsolute(directory)) continue;
    for (const name of CLI_NAMES[kind]) {
      const candidate = operations.join(directory, platform === "win32" ? `${name}.exe` : name);
      if (exists(candidate)) return candidate;
    }
  }
  return undefined;
}

const ONEPASSWORD_ID = /^[a-z0-9]{26}$/;
const BITWARDEN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELD_LABEL = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;
const BITWARDEN_BUILTIN_FIELDS = new Set(["username", "password", "totp"]);

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new PasswordManagerError("failed", "The password manager answer could not be read.");
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function boundedText(value: unknown, max = 256) {
  return typeof value === "string" ? value.slice(0, max) : "";
}

export interface PasswordManagerSourceOptions {
  kind: PasswordManagerKind;
  /** Absolute CLI path, or an interpreter and script for tests. */
  command: { file: string; args?: string[] };
  approve: ApproveSecret;
  run?: CliRunner;
  env?: Record<string, string>;
  timeoutMs?: number;
  now?: () => number;
}

/** How long a Bitwarden session that Mycellios opened stays usable before it must unlock again. */
export const BITWARDEN_SESSION_TTL_MS = 30 * 60_000;

export class PasswordManagerSource {
  /** Bitwarden's unlock session: memory only, never persisted, logged or sent anywhere. */
  #session?: string;
  #sessionUntil = 0;
  constructor(private readonly options: PasswordManagerSourceOptions) {}

  #now() {
    return (this.options.now ?? Date.now)();
  }

  /** The live session, dropped once its lifetime ends. */
  #liveSession() {
    if (this.#session && this.#now() >= this.#sessionUntil) this.lock();
    return this.#session;
  }

  /** Whether Mycellios holds an open Bitwarden session (never the session itself). */
  get unlocked() {
    return Boolean(this.#liveSession());
  }

  get kind() {
    return this.options.kind;
  }

  private async cli(args: string[], extraEnv: Record<string, string> = {}, maxBytes = 1024 * 1024) {
    const env = { ...(this.options.env ?? passwordManagerEnvironment()), ...extraEnv };
    const session = this.options.kind === "bitwarden" ? this.#liveSession() : undefined;
    if (session) env.BW_SESSION = session;
    try {
      return await (this.options.run ?? defaultCliRunner)(this.options.command.file, [...(this.options.command.args ?? []), ...args], {
        env,
        timeoutMs: this.options.timeoutMs ?? 30_000,
        maxBytes,
      });
    } catch (error) {
      if (error instanceof PasswordManagerError) throw error;
      throw new PasswordManagerError("unavailable", "The password manager CLI could not start.");
    }
  }

  async status(): Promise<PasswordManagerStatus> {
    try {
      if (this.options.kind === "1password") {
        const result = await this.cli(["whoami", "--format", "json"]);
        return result.code === 0 ? "ready" : "signed_out";
      }
      const result = await this.cli(["status", "--raw"]);
      if (result.code !== 0) return "unavailable";
      const status = record(parseJson(result.stdout)).status;
      return status === "unlocked" ? "ready" : status === "locked" ? "locked" : "signed_out";
    } catch (error) {
      if (error instanceof PasswordManagerError && error.code === "unavailable") return "unavailable";
      throw error;
    }
  }

  /**
   * Bitwarden only: the owner types the master password into a native Desktop prompt; it goes
   * to the CLI through one environment variable, never an argument, and the session it returns
   * stays in memory until lock(), the end of its lifetime or the app quits.
   */
  async unlock(masterPassword: string, options: { ttlMs?: number } = {}) {
    if (this.options.kind !== "bitwarden") throw new PasswordManagerError("invalid", "Only Bitwarden is unlocked here.");
    if (!masterPassword) throw new PasswordManagerError("invalid", "Enter the master password.");
    const result = await this.cli(["unlock", "--raw", "--passwordenv", "MYCELLIOS_BW_PASSWORD"], { MYCELLIOS_BW_PASSWORD: masterPassword }, 4096);
    const session = result.stdout.trim();
    if (result.code !== 0 || !/^[A-Za-z0-9+/=_-]{16,512}$/.test(session))
      throw new PasswordManagerError("locked", "Bitwarden stayed locked.");
    this.#session = session;
    this.#sessionUntil = this.#now() + Math.max(1, Math.min(options.ttlMs ?? BITWARDEN_SESSION_TTL_MS, BITWARDEN_SESSION_TTL_MS));
  }

  /**
   * Forgets the session. One Mycellios opened is also closed in the CLI (`bw lock`), so the
   * vault goes back to the locked state it was found in; the answer is not awaited.
   */
  lock() {
    const opened = this.#session;
    this.#session = undefined;
    this.#sessionUntil = 0;
    if (opened && this.options.kind === "bitwarden") void this.cli(["lock"], {}, 4096).catch(() => undefined);
  }

  async hasManagedCandidate(name: string): Promise<boolean> {
    if (this.options.kind !== "1password") throw new PasswordManagerError("invalid", "Unsupported manager.");
    const result = await this.cli(["item", "list", "--vault", "IA", "--format", "json"], {}, 8 * 1024 * 1024);
    const items = result.code === 0 ? parseJson(result.stdout) : undefined;
    if (!Array.isArray(items)) throw new PasswordManagerError("failed", "Managed vault unavailable.");
    const key = (value: string) => value.toLowerCase().replace(/[\p{Zs}\p{Pd}_]/gu, "_");
    return items.some((value) => {
      const item = record(value);
      if (record(item.vault).name !== "IA" || typeof item.title !== "string" ||
          !ONEPASSWORD_ID.test(boundedText(item.id)) || (item.state !== undefined && item.state !== "ACTIVE"))
        throw new PasswordManagerError("failed", "Unconfirmed managed metadata.");
      return key(item.title) === key(name) && ["LOGIN", "PASSWORD", "API_CREDENTIAL"].includes(String(item.category));
    });
  }

  /** Item titles and field labels matching the query; values are dropped as soon as they are parsed. */
  async search(query: string, limit = 20): Promise<PasswordManagerItem[]> {
    const needle = query.trim().toLowerCase().slice(0, 128);
    const bound = Math.max(1, Math.min(50, Math.floor(limit)));
    if (this.options.kind === "1password") {
      const result = await this.cli(["item", "list", "--format", "json"], {}, 8 * 1024 * 1024);
      if (result.code !== 0) throw new PasswordManagerError("signed_out", "Sign in to 1Password on this PC first.");
      const items = parseJson(result.stdout);
      if (!Array.isArray(items)) throw new PasswordManagerError("failed", "The password manager answer could not be read.");
      return items
        .map(record)
        .filter((item) => ONEPASSWORD_ID.test(boundedText(item.id)) && boundedText(item.title).toLowerCase().includes(needle))
        .slice(0, bound)
        .map((item) => ({
          manager: "1password" as const,
          id: boundedText(item.id),
          title: boundedText(item.title),
          vault: boundedText(record(item.vault).name),
          vaultId: boundedText(record(item.vault).id),
          // The list has no fields; these are the standard ones, others are named by label.
          fields: item.category === "LOGIN" ? ["username", "password"] : item.category === "PASSWORD" ? ["password"] : ["credential"],
        }));
    }
    const result = await this.cli(["list", "items", "--search", needle], {}, 8 * 1024 * 1024);
    if (result.code !== 0) throw new PasswordManagerError("locked", "Unlock Bitwarden on this PC first.");
    const items = parseJson(result.stdout);
    if (!Array.isArray(items)) throw new PasswordManagerError("failed", "The password manager answer could not be read.");
    return items
      .map(record)
      .filter((item) => BITWARDEN_ID.test(boundedText(item.id)))
      .slice(0, bound)
      .map((item) => {
        const login = record(item.login);
        const fields = [
          ...(login.username ? ["username"] : []),
          ...(login.password ? ["password"] : []),
          ...(login.totp ? ["totp"] : []),
          ...(Array.isArray(item.fields)
            ? item.fields.map((field) => boundedText(record(field).name, 64)).filter((name) => FIELD_LABEL.test(name))
            : []),
        ];
        return { manager: "bitwarden" as const, id: boundedText(item.id), title: boundedText(item.name), fields: [...new Set(fields)] };
      });
  }

  /**
   * Reads one field after the owner approves this item and field. The caller registers
   * `redactions` with the secret-redaction path before the value reaches any command or model.
   */
  async read(
    item: Pick<PasswordManagerItem, "id" | "title"> & { vaultId?: string },
    field: string,
    purpose: string,
    prompt: Pick<SecretApprovalRequest, "mico" | "vault" | "destination" | "signal"> = {},
  ): Promise<RevealedSecret> {
    const kind = this.options.kind;
    const validId = kind === "1password" ? ONEPASSWORD_ID.test(item.id) : BITWARDEN_ID.test(item.id);
    if (!validId || !FIELD_LABEL.test(field) || (item.vaultId && !ONEPASSWORD_ID.test(item.vaultId)))
      throw new PasswordManagerError("invalid", "That item or field cannot be read.");
    const approved = await this.options.approve({
      manager: kind,
      itemId: item.id,
      title: boundedText(item.title),
      field,
      purpose: boundedText(purpose, 500),
      ...(prompt.mico ? { mico: boundedText(prompt.mico, 200) } : {}),
      ...(prompt.vault ? { vault: boundedText(prompt.vault, 256) } : {}),
      ...(prompt.destination ? { destination: boundedText(prompt.destination, 128) } : {}),
      ...(prompt.signal ? { signal: prompt.signal } : {}),
    });
    if (approved !== true) throw new PasswordManagerError("denied", "The owner did not allow this credential.");
    let value: string | undefined;
    if (kind === "1password") {
      const args = item.vaultId
        ? ["read", "--no-newline", `op://${item.vaultId}/${item.id}/${field}`]
        : ["item", "get", item.id, "--fields", `label=${field}`, "--reveal"];
      const result = await this.cli(args, {}, 64 * 1024);
      if (result.code !== 0) throw new PasswordManagerError("not_found", "1Password could not read that field.");
      value = item.vaultId ? result.stdout : result.stdout.replace(/\r?\n$/, "");
    } else if (BITWARDEN_BUILTIN_FIELDS.has(field)) {
      const result = await this.cli(["get", field, item.id], {}, 64 * 1024);
      if (result.code !== 0) throw new PasswordManagerError("not_found", "Bitwarden could not read that field.");
      value = result.stdout.replace(/\r?\n$/, "");
    } else {
      const result = await this.cli(["get", "item", item.id], {}, 1024 * 1024);
      if (result.code !== 0) throw new PasswordManagerError("not_found", "Bitwarden could not read that field.");
      const fields = record(parseJson(result.stdout)).fields;
      const match = Array.isArray(fields) ? fields.map(record).find((entry) => entry.name === field) : undefined;
      value = typeof match?.value === "string" ? match.value : undefined;
    }
    if (!value) throw new PasswordManagerError("not_found", "That field is empty.");
    return new RevealedSecret(value, { manager: kind, itemId: item.id, field });
  }
}
