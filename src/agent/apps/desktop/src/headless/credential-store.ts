import { chmod, mkdir, rm } from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { readPrivateFile, writePrivateFile } from "../setup-store.js";

export const DEFAULT_SERVER_STATE_DIR = "/var/lib/mycellios-server";
export const DEFAULT_SERVER_URL = "https://www.mycellios.com/agent";

const CREDENTIAL_FILE = "device-credential.json";
const STATUS_FILE = "status.json";
const DEVICE_TOKEN_RE = /^mcs_dev_[A-Za-z0-9_-]{32,128}$/;
const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const DEVICE_KEY_RE = /^[a-f0-9]{64}$/;
const DEVICE_NAME_RE = /^[^\x00-\x1f\x7f]{1,128}$/;

export interface HeadlessCredential {
  version: 1;
  serverUrl: string;
  token: string;
  userId: string;
  deviceId: string;
  deviceKey: string;
  name?: string;
  enrolledAt: string;
}

export type HeadlessDaemonState = "starting" | "online" | "reconnecting" | "revoked" | "stopped";

export interface HeadlessRuntimeStatus {
  version: 1;
  pid: number;
  state: HeadlessDaemonState;
  serverUrl: string;
  deviceKey: string;
  name: string;
  updatedAt: string;
  lastError?: string;
  /** Version of the installed server package, read from `server-version.json` next to the bundle. */
  appVersion?: string;
  /** Run activity, so a host updater knows when a restart is safe. */
  activeRuns?: number;
  activityGeneration?: number;
  idleSince?: string | null;
  safeToRestart?: boolean;
}

export function resolveStateDir(override?: string): string {
  const value = override?.trim() || process.env.MYCELLIOS_SERVER_STATE_DIR?.trim() || DEFAULT_SERVER_STATE_DIR;
  return path.resolve(value);
}

/** Validates and normalizes the Mycellios Agent server base URL (HTTPS, or loopback HTTP for dev/tests). */
export function normalizeHeadlessServerUrl(raw: string): string {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid server URL.");
  }
  const loopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) {
    throw new Error("Server URL must use HTTPS (HTTP is allowed only on loopback for local testing).");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("Server URL must not include credentials, query parameters or fragments.");
  }
  const pathname = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${pathname}`;
}

export function validateDeviceName(raw: string): string {
  const cleaned = raw.trim();
  if (!cleaned || !DEVICE_NAME_RE.test(cleaned)) {
    throw new Error("Device name must be 1 to 128 printable characters.");
  }
  return cleaned;
}

export function defaultDeviceName(): string {
  const cleaned = hostname().replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, 128);
  return cleaned || "linux-server";
}

export async function ensureStateDir(stateDir: string): Promise<void> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  await chmod(stateDir, 0o700).catch(() => undefined);
}

export async function readHeadlessCredential(stateDir: string): Promise<HeadlessCredential | null> {
  const raw = await readPrivateFile(path.join(stateDir, CREDENTIAL_FILE), 8_192);
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const value = parsed as Record<string, unknown>;
  if (
    value.version !== 1 ||
    typeof value.serverUrl !== "string" ||
    typeof value.token !== "string" ||
    !DEVICE_TOKEN_RE.test(value.token) ||
    typeof value.userId !== "string" ||
    !value.userId ||
    value.userId.length > 256 ||
    typeof value.deviceId !== "string" ||
    !UUID_RE.test(value.deviceId) ||
    typeof value.deviceKey !== "string" ||
    !DEVICE_KEY_RE.test(value.deviceKey) ||
    typeof value.enrolledAt !== "string"
  ) {
    return null;
  }
  let serverUrl: string;
  try {
    serverUrl = normalizeHeadlessServerUrl(value.serverUrl);
  } catch {
    return null;
  }
  const name =
    typeof value.name === "string" && DEVICE_NAME_RE.test(value.name.trim()) ? value.name.trim() : undefined;
  return {
    version: 1,
    serverUrl,
    token: value.token,
    userId: value.userId,
    deviceId: value.deviceId,
    deviceKey: value.deviceKey,
    ...(name ? { name } : {}),
    enrolledAt: value.enrolledAt,
  };
}

export async function writeHeadlessCredential(stateDir: string, credential: HeadlessCredential): Promise<void> {
  await ensureStateDir(stateDir);
  await writePrivateFile(path.join(stateDir, CREDENTIAL_FILE), `${JSON.stringify(credential, null, 2)}\n`);
}

export async function clearHeadlessCredential(stateDir: string): Promise<void> {
  await Promise.all([
    rm(path.join(stateDir, CREDENTIAL_FILE), { force: true }),
    rm(path.join(stateDir, STATUS_FILE), { force: true }),
    rm(path.join(stateDir, "host-computer-consent"), { force: true }),
    rm(path.join(stateDir, "host-computer-account-consent"), { force: true }),
  ]);
}

export async function writeRuntimeStatus(stateDir: string, status: HeadlessRuntimeStatus): Promise<void> {
  await ensureStateDir(stateDir);
  await writePrivateFile(path.join(stateDir, STATUS_FILE), `${JSON.stringify(status, null, 2)}\n`);
}

export async function readRuntimeStatus(stateDir: string): Promise<HeadlessRuntimeStatus | null> {
  const raw = await readPrivateFile(path.join(stateDir, STATUS_FILE), 4_096);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<HeadlessRuntimeStatus> | null;
    if (
      !value ||
      value.version !== 1 ||
      typeof value.pid !== "number" ||
      !Number.isInteger(value.pid) ||
      typeof value.state !== "string" ||
      typeof value.serverUrl !== "string" ||
      typeof value.deviceKey !== "string" ||
      typeof value.name !== "string" ||
      typeof value.updatedAt !== "string"
    ) {
      return null;
    }
    return value as HeadlessRuntimeStatus;
  } catch {
    return null;
  }
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && typeof error === "object" && "code" in error && error.code === "EPERM");
  }
}

/** Where the host reaches the owner's T3 Code bridge (specs/agent-t3-code-threads/spec.md). */
export interface T3CodeConfig {
  version: 1;
  /** The bridge's socket, served by mycellios-t3-bridge@<user>.socket. */
  socket: string;
  /** The OS user whose T3 Code the bridge runs. */
  user: string;
}

const T3_CODE_CONFIG_FILE = "t3-code.json";
export const T3_CODE_CONSENT_FILE = "t3-code-consent";
const T3_USER = /^[a-z_][a-z0-9_-]{0,31}$/;

export function t3BridgeSocketPath(user: string): string {
  if (!T3_USER.test(user)) throw new Error("Invalid user name for the T3 Code bridge.");
  return `/run/mycellios-t3/${user}.sock`;
}

export async function readT3CodeConfig(stateDir: string): Promise<T3CodeConfig | null> {
  const raw = await readPrivateFile(path.join(stateDir, T3_CODE_CONFIG_FILE), 1_024);
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<T3CodeConfig> | null;
    if (!value || value.version !== 1 || typeof value.user !== "string" || !T3_USER.test(value.user)) return null;
    if (typeof value.socket !== "string" || !path.isAbsolute(value.socket) || value.socket.length > 256) return null;
    return { version: 1, socket: value.socket, user: value.user };
  } catch {
    return null;
  }
}

/** Turns T3 Code on for this server's account (the account scope) or off (null). */
export async function writeT3CodeOptIn(stateDir: string, value: { config: T3CodeConfig; account: string } | null) {
  if (value) {
    await writePrivateFile(path.join(stateDir, T3_CODE_CONFIG_FILE), JSON.stringify(value.config));
    await writePrivateFile(path.join(stateDir, T3_CODE_CONSENT_FILE), value.account);
  } else {
    await writePrivateFile(path.join(stateDir, T3_CODE_CONSENT_FILE), "");
  }
}

export async function readT3CodeOptIn(stateDir: string): Promise<string | null> {
  return readPrivateFile(path.join(stateDir, T3_CODE_CONSENT_FILE), 128);
}
