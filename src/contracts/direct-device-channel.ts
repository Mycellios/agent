/**
 * Direct device channel (specs/direct-device-channel/spec.md): the wire contract between a
 * phone or web client, the Agent API (tickets and signaling only) and the owner's Desktop.
 * Plain data and parsers only, with no imports: the API, Desktop main and the browser all
 * read the same shapes. The content of a session never travels through the API.
 */

export const DIRECT_CHANNEL_VERSION = 1;
/** A ticket admits one session start; the client asks for a new one to reauthenticate. */
export const DIRECT_TICKET_TTL_MS = 120_000;
export const DIRECT_TICKET_MAX_CHARS = 4_096;
/** Tolerated clock difference between the API and a PC when checking a ticket's times. */
export const DIRECT_CLOCK_SKEW_MS = 30_000;
/** An open session must present a fresh ticket this often, or the PC closes it. */
export const DIRECT_SESSION_AUTH_MS = 15 * 60_000;
/** SDP and ICE candidates are bounded; the API never parses them further. */
export const DIRECT_SIGNAL_PAYLOAD_MAX_CHARS = 16_384;
/** Signals one direction of one signaling session may queue. */
export const DIRECT_SIGNALS_PER_SESSION = 64;
/** Largest text frame on any data channel (below every browser's SCTP message limit). */
export const DIRECT_FRAME_MAX_CHARS = 64 * 1024;
export const DIRECT_FILE_CHUNK_BYTES = 16 * 1024;
/** Chunks a sender may have unacknowledged. */
export const DIRECT_FILE_WINDOW = 8;
export const DIRECT_FILE_MAX_BYTES = 25 * 1024 * 1024;
/** Transfers in flight per direction of one session. */
export const DIRECT_FILE_CONCURRENCY = 2;
/** Events a PC keeps per session for a resync. */
export const DIRECT_EVENT_BUFFER = 256;
export const DIRECT_RPC_CONCURRENCY = 8;
export const DIRECT_KEEPALIVE_MS = 15_000;
export const DIRECT_IDLE_MS = 45_000;
/** The handshake must finish this long after the control channel opens. */
export const DIRECT_HANDSHAKE_MS = 10_000;

/** The data channels a client opens, all ordered and reliable. */
export const DIRECT_CHANNEL_LABELS = ["control", "rpc", "events", "files"] as const;
export type DirectChannelLabel = (typeof DIRECT_CHANNEL_LABELS)[number];

export const DIRECT_ROLES = ["owner", "viewer"] as const;
export type DirectRole = (typeof DIRECT_ROLES)[number];
export const DIRECT_PERMISSIONS = ["privateMico.read", "privateMico.write", "files.read", "files.write"] as const;
export type DirectPermission = (typeof DIRECT_PERMISSIONS)[number];

/** What a role may do on the PC. A viewer (a watch, a shared screen) only reads. */
export function directRolePermissions(role: DirectRole): DirectPermission[] {
  return role === "owner" ? [...DIRECT_PERMISSIONS] : ["privateMico.read", "files.read"];
}

/** Versions of the three session features. A peer that lacks one never uses it. */
export interface DirectCapabilities {
  rpc?: 1;
  events?: 1;
  files?: 1;
}

export function negotiateDirectCapabilities(a: DirectCapabilities, b: DirectCapabilities): DirectCapabilities {
  const result: DirectCapabilities = {};
  if (a.rpc === 1 && b.rpc === 1) result.rpc = 1;
  if (a.events === 1 && b.events === 1) result.events = 1;
  if (a.files === 1 && b.files === 1) result.files = 1;
  return result;
}

/**
 * Claims the API signs (Ed25519, key `kid`). `sub` is the account, `dev` the client's own
 * device id, `pc` and `pck` the PC and its device key, `ck` the client's device key. The PC
 * accepts a session only from the holder of `ck`, and the client only from the holder of `pck`.
 */
export interface DirectTicketClaims {
  v: 1;
  kid: string;
  jti: string;
  sub: string;
  spc: string;
  dev: string;
  pc: string;
  pck: string;
  ck: string;
  role: DirectRole;
  iat: number;
  exp: number;
}

export type DirectRefusalCode =
  | "bad_frame"
  | "bad_ticket"
  | "ticket_expired"
  | "ticket_replayed"
  | "wrong_pc"
  | "wrong_account"
  | "bad_signature"
  | "unsupported_version"
  | "auth_expired"
  | "timeout";

const ID = /^[A-Za-z0-9_.:-]{1,128}$/;
/** An Ed25519 public key or a 32-byte nonce in base64url. */
const KEY = /^[A-Za-z0-9_-]{43}$/;
/** An Ed25519 signature in base64url. */
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
const NONCE = /^[A-Za-z0-9_-]{22,64}$/;
const FINGERPRINT = /^sha-256 (?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/;
const METHOD = /^[a-z][A-Za-z0-9]{0,31}(?:\.[a-z][A-Za-z0-9]{0,31}){1,2}$/;
const TOPIC = /^[a-z][A-Za-z0-9]{0,31}(?::[A-Za-z0-9_.-]{1,128})?$/;

export class DirectContractError extends Error {
  constructor(readonly code: DirectRefusalCode, message = code) {
    super(message);
    this.name = "DirectContractError";
  }
}

function fail(code: DirectRefusalCode = "bad_frame"): never {
  throw new DirectContractError(code);
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : fail();
}

function text(value: unknown, pattern: RegExp, code: DirectRefusalCode = "bad_frame"): string {
  return typeof value === "string" && pattern.test(value) ? value : fail(code);
}

function integer(value: unknown, min: number, max: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max ? value : fail();
}

function optionalText(value: unknown, max: number): string | undefined {
  if (value === undefined) return undefined;
  return typeof value === "string" && value.length <= max ? value : fail();
}

export function isDirectId(value: unknown): value is string {
  return typeof value === "string" && ID.test(value);
}

export function isDirectKey(value: unknown): value is string {
  return typeof value === "string" && KEY.test(value);
}

export function parseDirectCapabilities(value: unknown): DirectCapabilities {
  const input = record(value);
  const result: DirectCapabilities = {};
  if (input.rpc === 1) result.rpc = 1;
  if (input.events === 1) result.events = 1;
  if (input.files === 1) result.files = 1;
  return result;
}

export function parseDirectTicketClaims(value: unknown): DirectTicketClaims {
  const input = record(value);
  if (input.v !== DIRECT_CHANNEL_VERSION) fail("unsupported_version");
  const role = input.role === "owner" || input.role === "viewer" ? input.role : fail("bad_ticket");
  const iat = integer(input.iat, 0, Number.MAX_SAFE_INTEGER);
  const exp = integer(input.exp, 0, Number.MAX_SAFE_INTEGER);
  if (exp <= iat || exp - iat > DIRECT_TICKET_TTL_MS) fail("bad_ticket");
  return {
    v: 1,
    kid: text(input.kid, ID, "bad_ticket"),
    jti: text(input.jti, ID, "bad_ticket"),
    sub: text(input.sub, ID, "bad_ticket"),
    spc: text(input.spc, ID, "bad_ticket"),
    dev: text(input.dev, ID, "bad_ticket"),
    pc: text(input.pc, ID, "bad_ticket"),
    pck: text(input.pck, KEY, "bad_ticket"),
    ck: text(input.ck, KEY, "bad_ticket"),
    role,
    iat,
    exp,
  };
}

/** A ticket is `base64url(claims JSON).base64url(signature)`; the signature covers the first part. */
export function splitDirectTicket(ticket: unknown): { payload: string; signature: string; claims: DirectTicketClaims } {
  if (typeof ticket !== "string" || ticket.length > DIRECT_TICKET_MAX_CHARS) fail("bad_ticket");
  const [payload, signature, extra] = ticket.split(".");
  if (extra !== undefined || !payload || !signature || !/^[A-Za-z0-9_-]+$/.test(payload) || !SIGNATURE.test(signature))
    fail("bad_ticket");
  let claims: unknown;
  try {
    claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(payload)));
  } catch {
    fail("bad_ticket");
  }
  return { payload, signature, claims: parseDirectTicketClaims(claims) };
}

/** Whether claims hold at `now`, with the tolerated skew. */
export function directTicketTimeError(claims: Pick<DirectTicketClaims, "iat" | "exp">, now: number): DirectRefusalCode | null {
  if (claims.iat > now + DIRECT_CLOCK_SKEW_MS) return "bad_ticket";
  if (claims.exp + DIRECT_CLOCK_SKEW_MS <= now) return "ticket_expired";
  return null;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function base64UrlEncode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1] ?? 0;
    const c = bytes[i + 2] ?? 0;
    const n = (a << 16) | (b << 8) | c;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!;
    if (i + 1 < bytes.length) out += B64[(n >> 6) & 63]!;
    if (i + 2 < bytes.length) out += B64[n & 63]!;
  }
  return out;
}

export function base64UrlDecode(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) fail("bad_frame");
  const out = new Uint8Array(Math.floor((value.length * 3) / 4));
  let bits = 0;
  let buffer = 0;
  let index = 0;
  for (const char of value) {
    buffer = (buffer << 6) | B64.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index++] = (buffer >> bits) & 0xff;
    }
  }
  return out.subarray(0, index);
}

/**
 * The text each side signs with its device key. It binds the ticket, both nonces and both
 * DTLS certificate fingerprints, so a peer that relayed the SDP and terminated DTLS itself
 * (a compromised signaling path) cannot complete the handshake.
 */
export function directTranscript(
  kind: "client" | "pc" | "reauth",
  fields: { jti: string; pcNonce: string; clientNonce: string; clientFingerprint: string; pcFingerprint: string },
): string {
  return [
    "mycellios-direct-v1",
    kind,
    fields.jti,
    fields.pcNonce,
    fields.clientNonce,
    fields.clientFingerprint,
    fields.pcFingerprint,
  ].join("\n");
}

/** The DTLS SHA-256 fingerprint an SDP announces, normalized; null when it has none or several. */
export function sdpFingerprint(sdp: string): string | null {
  const found = new Set<string>();
  for (const line of sdp.split(/\r?\n/)) {
    const match = /^a=fingerprint:(sha-256) ([0-9A-Fa-f:]+)\s*$/i.exec(line.trim());
    if (match) found.add(`sha-256 ${match[2]!.toUpperCase()}`);
  }
  if (found.size !== 1) return null;
  const value = [...found][0]!;
  return FINGERPRINT.test(value) ? value : null;
}

// Signaling bodies (HTTP, between a client or a PC and the API).

export type DirectSignalKind = "offer" | "answer" | "candidate" | "bye";
/** A signal as the API delivers it: the session it belongs to, never anything it learned from it. */
export interface DirectSignal {
  session: string;
  kind: DirectSignalKind;
  payload?: string;
}

/** `reauth` asks for a ticket for an open session: no new signaling session is opened. */
export function parseDirectTicketRequest(value: unknown): { clientKey: string; deviceId: string; pcId?: string; role: DirectRole; reauth: boolean } {
  const input = record(value);
  const role = input.role === undefined ? "owner" : input.role === "owner" || input.role === "viewer" ? input.role : fail();
  const pcId = input.pcId === undefined ? undefined : text(input.pcId, ID);
  return {
    clientKey: text(input.clientKey, KEY), deviceId: text(input.deviceId, ID), role, reauth: input.reauth === true,
    ...(pcId ? { pcId } : {}),
  };
}

function signalPayload(kind: DirectSignalKind, payload: unknown): string | undefined {
  if (kind === "bye") return optionalText(payload, 64);
  if (typeof payload !== "string" || !payload.length || payload.length > DIRECT_SIGNAL_PAYLOAD_MAX_CHARS) fail();
  return payload;
}

export function parseDirectClientSignal(value: unknown): { ticket: string; kind: "offer" | "candidate" | "bye"; payload?: string } {
  const input = record(value);
  const kind = input.kind === "offer" || input.kind === "candidate" || input.kind === "bye" ? input.kind : fail();
  if (typeof input.ticket !== "string" || input.ticket.length > DIRECT_TICKET_MAX_CHARS) fail("bad_ticket");
  const payload = signalPayload(kind, input.payload);
  return { ticket: input.ticket, kind, ...(payload !== undefined ? { payload } : {}) };
}

export function parseDirectPcSignal(value: unknown): { deviceId: string; session: string; kind: "answer" | "candidate" | "bye"; payload?: string } {
  const input = record(value);
  const kind = input.kind === "answer" || input.kind === "candidate" || input.kind === "bye" ? input.kind : fail();
  const payload = signalPayload(kind, input.payload);
  return { deviceId: text(input.deviceId, ID), session: text(input.session, ID), kind, ...(payload !== undefined ? { payload } : {}) };
}

export function parseDirectPcRegistration(value: unknown): { deviceId: string; publicKey: string; caps: DirectCapabilities } {
  const input = record(value);
  return { deviceId: text(input.deviceId, ID), publicKey: text(input.publicKey, KEY), caps: parseDirectCapabilities(input.caps ?? {}) };
}

/** A PC's poll or leave: its device id, and whether to hold the poll open. */
export function parseDirectPcDevice(value: unknown): { deviceId: string; wait: boolean } {
  const input = record(value);
  return { deviceId: text(input.deviceId, ID), wait: input.wait === true };
}

export function parseDirectPoll(value: unknown): { wait: boolean } {
  const input = record(value);
  return { wait: input.wait === true };
}

// Data channel frames.

export type DirectControlFrame =
  | { t: "hello"; v: number; nonce: string; caps: DirectCapabilities }
  | { t: "auth"; v: number; ticket: string; nonce: string; caps: DirectCapabilities; sig: string }
  | { t: "welcome"; caps: DirectCapabilities; permissions: DirectPermission[]; sig: string }
  | { t: "refuse"; code: DirectRefusalCode }
  | { t: "reauth"; ticket: string; sig: string }
  | { t: "reauthed"; exp: number }
  | { t: "ping" }
  | { t: "pong" };

const REFUSALS: readonly DirectRefusalCode[] = [
  "bad_frame", "bad_ticket", "ticket_expired", "ticket_replayed", "wrong_pc", "wrong_account",
  "bad_signature", "unsupported_version", "auth_expired", "timeout",
];

function frameRecord(frame: unknown): Record<string, unknown> {
  if (typeof frame !== "string" || frame.length > DIRECT_FRAME_MAX_CHARS) fail();
  try {
    return record(JSON.parse(frame));
  } catch (error) {
    if (error instanceof DirectContractError) throw error;
    fail();
  }
}

export function parseDirectControlFrame(frame: unknown): DirectControlFrame {
  const input = frameRecord(frame);
  switch (input.t) {
    case "hello":
      return { t: "hello", v: integer(input.v, 1, 1_000), nonce: text(input.nonce, NONCE), caps: parseDirectCapabilities(input.caps) };
    case "auth":
      if (typeof input.ticket !== "string" || input.ticket.length > DIRECT_TICKET_MAX_CHARS) fail("bad_ticket");
      return {
        t: "auth", v: integer(input.v, 1, 1_000), ticket: input.ticket, nonce: text(input.nonce, NONCE),
        caps: parseDirectCapabilities(input.caps), sig: text(input.sig, SIGNATURE),
      };
    case "welcome": {
      const permissions = Array.isArray(input.permissions) ? input.permissions : fail();
      if (!permissions.every((p): p is DirectPermission => (DIRECT_PERMISSIONS as readonly unknown[]).includes(p))) fail();
      return { t: "welcome", caps: parseDirectCapabilities(input.caps), permissions: [...new Set(permissions)], sig: text(input.sig, SIGNATURE) };
    }
    case "refuse":
      return { t: "refuse", code: REFUSALS.includes(input.code as DirectRefusalCode) ? (input.code as DirectRefusalCode) : "bad_frame" };
    case "reauth":
      if (typeof input.ticket !== "string" || input.ticket.length > DIRECT_TICKET_MAX_CHARS) fail("bad_ticket");
      return { t: "reauth", ticket: input.ticket, sig: text(input.sig, SIGNATURE) };
    case "reauthed":
      return { t: "reauthed", exp: integer(input.exp, 0, Number.MAX_SAFE_INTEGER) };
    case "ping":
    case "pong":
      return { t: input.t };
    default:
      return fail();
  }
}

export type DirectRpcFrame =
  | { t: "call"; id: number; m: string; p?: unknown }
  | { t: "ok"; id: number; r?: unknown }
  | { t: "err"; id: number; code: string; message?: string }
  | { t: "cancel"; id: number };

export function isDirectMethod(value: unknown): value is string {
  return typeof value === "string" && METHOD.test(value);
}

export function parseDirectRpcFrame(frame: unknown): DirectRpcFrame {
  const input = frameRecord(frame);
  const id = integer(input.id, 1, 2 ** 31);
  switch (input.t) {
    case "call":
      return { t: "call", id, m: text(input.m, METHOD), ...(input.p !== undefined ? { p: input.p } : {}) };
    case "ok":
      return { t: "ok", id, ...(input.r !== undefined ? { r: input.r } : {}) };
    case "err": {
      const message = optionalText(input.message, 300);
      return { t: "err", id, code: text(input.code, /^[a-z][a-z0-9_]{0,63}$/), ...(message !== undefined ? { message } : {}) };
    }
    case "cancel":
      return { t: "cancel", id };
    default:
      return fail();
  }
}

export type DirectEventFrame =
  | { t: "ev"; seq: number; topic: string; data?: unknown; replay?: true }
  | { t: "resync"; after: number }
  | { t: "synced"; seq: number }
  | { t: "reset"; seq: number }
  | { t: "head"; seq: number };

export function isDirectTopic(value: unknown): value is string {
  return typeof value === "string" && TOPIC.test(value);
}

export function parseDirectEventFrame(frame: unknown): DirectEventFrame {
  const input = frameRecord(frame);
  switch (input.t) {
    case "ev":
      return {
        t: "ev", seq: integer(input.seq, 1, Number.MAX_SAFE_INTEGER), topic: text(input.topic, TOPIC),
        ...(input.data !== undefined ? { data: input.data } : {}), ...(input.replay === true ? { replay: true as const } : {}),
      };
    case "resync":
      return { t: "resync", after: integer(input.after, 0, Number.MAX_SAFE_INTEGER) };
    case "synced":
    case "reset":
    case "head":
      return { t: input.t, seq: integer(input.seq, 0, Number.MAX_SAFE_INTEGER) };
    default:
      return fail();
  }
}

export type DirectFileFrame =
  | { t: "offer"; x: number; name: string; size: number; sha256: string; mime?: string; ref?: string }
  | { t: "accept"; x: number }
  | { t: "reject"; x: number; code: string }
  | { t: "ack"; x: number; i: number }
  | { t: "end"; x: number }
  | { t: "done"; x: number; fileId?: string }
  | { t: "fail"; x: number; code: string }
  | { t: "abort"; x: number; code: string };

const CODE = /^[a-z][a-z0-9_]{0,63}$/;

export function parseDirectFileFrame(frame: unknown): DirectFileFrame {
  const input = frameRecord(frame);
  const x = integer(input.x, 1, 2 ** 32 - 1);
  switch (input.t) {
    case "offer": {
      const name = typeof input.name === "string" && input.name.length >= 1 && input.name.length <= 255 && !/[\\/\0]/.test(input.name)
        ? input.name : fail();
      const mime = input.mime === undefined ? undefined : text(input.mime, /^[a-z0-9.+-]{1,64}\/[a-z0-9.+-]{1,127}$/i);
      const ref = input.ref === undefined ? undefined : text(input.ref, ID);
      return {
        t: "offer", x, name, size: integer(input.size, 0, Number.MAX_SAFE_INTEGER), sha256: text(input.sha256, /^[a-f0-9]{64}$/),
        ...(mime !== undefined ? { mime } : {}), ...(ref !== undefined ? { ref } : {}),
      };
    }
    case "accept":
    case "end":
      return { t: input.t, x };
    case "ack":
      return { t: "ack", x, i: integer(input.i, 0, 2 ** 32 - 1) };
    case "done": {
      const fileId = input.fileId === undefined ? undefined : text(input.fileId, ID);
      return { t: "done", x, ...(fileId !== undefined ? { fileId } : {}) };
    }
    case "reject":
    case "fail":
    case "abort":
      return { t: input.t, x, code: text(input.code, CODE) };
    default:
      return fail();
  }
}

/** A file chunk: version byte 1, transfer number and chunk index (big-endian u32), then data. */
export function encodeDirectChunk(x: number, index: number, data: Uint8Array): Uint8Array {
  if (data.byteLength > DIRECT_FILE_CHUNK_BYTES) fail();
  const out = new Uint8Array(9 + data.byteLength);
  const view = new DataView(out.buffer);
  out[0] = 1;
  view.setUint32(1, x);
  view.setUint32(5, index);
  out.set(data, 9);
  return out;
}

export function decodeDirectChunk(bytes: Uint8Array): { x: number; index: number; data: Uint8Array } {
  if (bytes.byteLength < 9 || bytes.byteLength > 9 + DIRECT_FILE_CHUNK_BYTES || bytes[0] !== 1) fail();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const x = view.getUint32(1);
  if (x === 0) fail();
  return { x, index: view.getUint32(5), data: bytes.subarray(9) };
}
