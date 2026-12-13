import { createCipheriv, createDecipheriv, randomBytes, scrypt } from "node:crypto";
import { promisify } from "node:util";
import type { PrivateMicoArchive } from "@mycellios/contracts";
import { PrivateMicoArchiveSchema } from "@mycellios/contracts";

/**
 * The encrypted backup of one Private Mico. The key comes from the person's passphrase
 * (scrypt), never from this PC's keychain, so the file opens on another PC. Header fields are
 * authenticated as associated data. API keys and the Mico's files are never part of it.
 */
export const PRIVATE_EXPORT_FORMAT = "mycellios-private-mico";
export const PRIVATE_EXPORT_MAX_BYTES = 256 * 1024 * 1024;
const KDF = { name: "scrypt", N: 32_768, r: 8, p: 1 } as const;

const derive = promisify(scrypt) as (password: string, salt: Buffer, keylen: number, options: object) => Promise<Buffer>;

export class PrivateExportError extends Error {
  constructor(readonly code: "passphrase" | "format") {
    super(code === "passphrase" ? "The passphrase does not open this file." : "This is not a Private Mico backup.");
  }
}

type Header = { format: string; version: number; kdf: { name: string; N: number; r: number; p: number; salt: string }; iv: string };

const aad = (header: Header) =>
  Buffer.from(JSON.stringify([header.format, header.version, header.kdf, header.iv]), "utf8");

async function keyFor(passphrase: string, salt: Buffer) {
  return derive(passphrase.normalize("NFC"), salt, 32, { N: KDF.N, r: KDF.r, p: KDF.p, maxmem: 64 * 1024 * 1024 });
}

export async function sealPrivateExport(archive: PrivateMicoArchive, passphrase: string): Promise<string> {
  const salt = randomBytes(16), iv = randomBytes(12);
  const header: Header = {
    format: PRIVATE_EXPORT_FORMAT,
    version: 1,
    kdf: { ...KDF, salt: salt.toString("base64") },
    iv: iv.toString("base64"),
  };
  const cipher = createCipheriv("aes-256-gcm", await keyFor(passphrase, salt), iv);
  cipher.setAAD(aad(header));
  const data = Buffer.concat([cipher.update(JSON.stringify(archive), "utf8"), cipher.final()]);
  return JSON.stringify({ ...header, tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") });
}

function parseHeader(contents: string) {
  const value = JSON.parse(contents) as Record<string, unknown>;
  const kdf = value.kdf as Record<string, unknown> | undefined;
  if (
    value.format !== PRIVATE_EXPORT_FORMAT || value.version !== 1 || !kdf ||
    kdf.name !== KDF.name || kdf.N !== KDF.N || kdf.r !== KDF.r || kdf.p !== KDF.p ||
    typeof kdf.salt !== "string" || typeof value.iv !== "string" ||
    typeof value.tag !== "string" || typeof value.data !== "string"
  )
    throw new PrivateExportError("format");
  const header: Header = {
    format: PRIVATE_EXPORT_FORMAT,
    version: 1,
    kdf: { name: KDF.name, N: KDF.N, r: KDF.r, p: KDF.p, salt: kdf.salt },
    iv: value.iv,
  };
  return { header, tag: value.tag, data: value.data };
}

export async function openPrivateExport(contents: string, passphrase: string): Promise<PrivateMicoArchive> {
  if (contents.length > PRIVATE_EXPORT_MAX_BYTES * 2) throw new PrivateExportError("format");
  let parsed: ReturnType<typeof parseHeader>;
  try {
    parsed = parseHeader(contents);
  } catch {
    throw new PrivateExportError("format");
  }
  const salt = Buffer.from(parsed.header.kdf.salt, "base64"), iv = Buffer.from(parsed.header.iv, "base64");
  const tag = Buffer.from(parsed.tag, "base64");
  if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16) throw new PrivateExportError("format");
  let plaintext: string;
  try {
    const decipher = createDecipheriv("aes-256-gcm", await keyFor(passphrase, salt), iv);
    decipher.setAAD(aad(parsed.header));
    decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(Buffer.from(parsed.data, "base64")), decipher.final()]).toString("utf8");
  } catch {
    throw new PrivateExportError("passphrase");
  }
  const archive = PrivateMicoArchiveSchema.safeParse((() => {
    try { return JSON.parse(plaintext); } catch { return null; }
  })());
  if (!archive.success) throw new PrivateExportError("format");
  return archive.data;
}
