import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
  scrypt,
} from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import type { TransferEnvelopeHeader, TransferPayload, TransferScope } from "@mycellios/contracts";
import {
  TRANSFER_FORMAT,
  TRANSFER_MAX_PAYLOAD_BYTES,
  TRANSFER_VERSION,
  TransferEnvelopeSchema,
  TransferPayloadSchema,
} from "@mycellios/contracts";

/** scrypt cost for new files: 2^15 × 8 × 128 bytes = 32 MiB per derivation. */
const DEFAULT_LOG_N = 15;

export class TransferFileError extends Error {
  constructor(
    readonly reason: "wrong_passphrase" | "unreadable" | "unsupported_version" | "too_large",
  ) {
    super(reason);
  }
}

function deriveKey(passphrase: string, salt: Buffer, logN: number): Promise<Buffer> {
  const N = 2 ** logN;
  return new Promise((resolve, reject) =>
    scrypt(
      passphrase.normalize("NFC"),
      salt,
      32,
      { N, r: 8, p: 1, maxmem: 256 * N * 8 + 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );
}

/**
 * The header is authenticated as GCM additional data in a fixed field order, so changing the
 * scope, bundle id or KDF settings of a file makes it unreadable instead of reinterpreted.
 */
function headerAad(
  header: Omit<TransferEnvelopeHeader, "cipher"> & { cipher: { name: string; iv: string } },
): Buffer {
  return Buffer.from(
    JSON.stringify([
      header.format,
      header.version,
      header.bundleId,
      header.scope,
      header.createdAt,
      header.kdf.name,
      header.kdf.logN,
      header.kdf.r,
      header.kdf.p,
      header.kdf.salt,
      header.cipher.name,
      header.cipher.iv,
      header.compression,
    ]),
    "utf8",
  );
}

/** Canonical JSON (sorted keys) so the same payload always has the same digest. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The confirmation an import must repeat: a digest of exactly what the preview showed. */
export function payloadDigest(payload: TransferPayload): string {
  return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

export function newBundleId(): string {
  return randomUUID();
}

export async function sealTransfer(
  payload: TransferPayload,
  passphrase: string,
  options: { logN?: number; now?: Date } = {},
): Promise<string> {
  const parsed = TransferPayloadSchema.parse(payload);
  const plaintext = Buffer.from(JSON.stringify(parsed), "utf8");
  if (plaintext.byteLength > TRANSFER_MAX_PAYLOAD_BYTES) throw new TransferFileError("too_large");
  const logN = options.logN ?? DEFAULT_LOG_N;
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await deriveKey(passphrase, salt, logN);
  const base: Omit<TransferEnvelopeHeader, "cipher"> = {
    format: TRANSFER_FORMAT,
    version: TRANSFER_VERSION,
    bundleId: parsed.bundleId,
    scope: parsed.scope as TransferScope,
    createdAt: (options.now ?? new Date()).toISOString(),
    kdf: {
      name: "scrypt" as const,
      logN,
      r: 8 as const,
      p: 1 as const,
      salt: salt.toString("base64"),
    },
    compression: "gzip" as const,
  };
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(headerAad({ ...base, cipher: { name: "aes-256-gcm", iv: iv.toString("base64") } }));
  const ciphertext = Buffer.concat([cipher.update(gzipSync(plaintext)), cipher.final()]);
  const envelope = {
    ...base,
    cipher: {
      name: "aes-256-gcm" as const,
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
    },
    ciphertext: ciphertext.toString("base64"),
  };
  return `${JSON.stringify(envelope, null, 1)}\n`;
}

/** Reads the readable header only; it carries no content and needs no passphrase. */
export function readTransferHeader(text: string): TransferEnvelopeHeader {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new TransferFileError("unreadable");
  }
  if (raw && typeof raw === "object" && "format" in raw && "version" in raw) {
    const { format, version } = raw as { format: unknown; version: unknown };
    if (format === TRANSFER_FORMAT && version !== TRANSFER_VERSION)
      throw new TransferFileError("unsupported_version");
  }
  const parsed = TransferEnvelopeSchema.safeParse(raw);
  if (!parsed.success) throw new TransferFileError("unreadable");
  const { ciphertext: _ciphertext, ...header } = parsed.data;
  return header;
}

export async function openTransfer(
  text: string,
  passphrase: string,
): Promise<{ payload: TransferPayload; digest: string }> {
  readTransferHeader(text);
  const envelope = TransferEnvelopeSchema.parse(JSON.parse(text));
  const key = await deriveKey(
    passphrase,
    Buffer.from(envelope.kdf.salt, "base64"),
    envelope.kdf.logN,
  );
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.cipher.iv, "base64"));
  decipher.setAAD(headerAad(envelope));
  decipher.setAuthTag(Buffer.from(envelope.cipher.tag, "base64"));
  let compressed: Buffer;
  try {
    compressed = Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, "base64")),
      decipher.final(),
    ]);
  } catch {
    // GCM cannot tell a wrong passphrase from a modified file; both fail here.
    throw new TransferFileError("wrong_passphrase");
  }
  let json: Buffer;
  try {
    json = gunzipSync(compressed, { maxOutputLength: TRANSFER_MAX_PAYLOAD_BYTES });
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ERR_BUFFER_TOO_LARGE"
    )
      throw new TransferFileError("too_large");
    throw new TransferFileError("unreadable");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(json.toString("utf8"));
  } catch {
    throw new TransferFileError("unreadable");
  }
  const parsed = TransferPayloadSchema.safeParse(raw);
  if (!parsed.success) throw new TransferFileError("unreadable");
  // The sealed payload must describe the same transfer as its authenticated header.
  if (parsed.data.bundleId !== envelope.bundleId || parsed.data.scope !== envelope.scope)
    throw new TransferFileError("unreadable");
  return { payload: parsed.data, digest: payloadDigest(parsed.data) };
}
