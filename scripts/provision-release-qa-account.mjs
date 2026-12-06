#!/usr/bin/env node
// Generates the release QA account password and writes both sides without printing it:
//   - the QA runner's Infisical secrets QA_EMAIL and QA_PASSWORD;
//   - the Agent API's value-only files MYCELLIOS_QA_ACCOUNT_EMAIL and
//     MYCELLIOS_QA_ACCOUNT_PASSWORD_HASH (a scrypt hash, never the password).
// Self-contained (Node 20+, no dependencies) so it runs on the host that holds the API secrets.
// Rerunning rotates the password; the API picks up the new hash on its next deploy.
//
// Usage:
//   INFISICAL_API_URL=https://<infisical> INFISICAL_TOKEN_FILE=<file with a write token> \
//   node provision-release-qa-account.mjs --email <qa address> --secret-dir <value-only file dir>
// Optional: INFISICAL_PROJECT_ID, INFISICAL_ENVIRONMENT (prod), INFISICAL_SECRET_PATH
// (/apps/mycellios-agent). INFISICAL_TOKEN is accepted instead of INFISICAL_TOKEN_FILE.
import { randomBytes, scrypt as scryptCallback } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const EMAIL_FILE = "MYCELLIOS_QA_ACCOUNT_EMAIL";
export const HASH_FILE = "MYCELLIOS_QA_ACCOUNT_PASSWORD_HASH";
const DEFAULT_PROJECT_ID = "70237f99-fc55-4da6-82ac-8cd86bac141e";
// Must match packages/auth/src/qa-sign-in.ts; its test checks this script's output.
const COST = { N: 16_384, r: 8, p: 1 };

/** 64 URL-safe characters (384 random bits); the API requires at least 48. */
export function generatePassword() {
  return randomBytes(48).toString("base64url");
}

export function hashPassword(password) {
  const salt = randomBytes(16);
  return new Promise((resolve, reject) => {
    scryptCallback(
      password.normalize("NFKC"),
      salt,
      32,
      { ...COST, maxmem: 256 * COST.N * COST.r },
      (error, key) =>
        error
          ? reject(error)
          : resolve(
              [
                "scrypt",
                COST.N,
                COST.r,
                COST.p,
                salt.toString("base64url"),
                key.toString("base64url"),
              ].join(":"),
            ),
    );
  });
}

function argument(name) {
  const index = process.argv.indexOf(name);
  const value = index > 0 ? process.argv[index + 1] : undefined;
  if (!value || value.startsWith("--")) throw new Error(`${name} is required`);
  return value;
}

async function infisicalToken() {
  if (process.env.INFISICAL_TOKEN_FILE)
    return (await readFile(process.env.INFISICAL_TOKEN_FILE, "utf8")).trim();
  if (process.env.INFISICAL_TOKEN) return process.env.INFISICAL_TOKEN.trim();
  throw new Error("INFISICAL_TOKEN_FILE or INFISICAL_TOKEN is required");
}

/** Creates or updates one shared secret; the value travels only in the request body. */
async function putSecret(api, token, scope, name, value) {
  const url = new URL(`/api/v3/secrets/raw/${encodeURIComponent(name)}`, api);
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const lookup = new URL(url);
  lookup.searchParams.set("workspaceId", scope.workspaceId);
  lookup.searchParams.set("environment", scope.environment);
  lookup.searchParams.set("secretPath", scope.secretPath);
  const existing = await fetch(lookup, { headers, signal: AbortSignal.timeout(15_000) });
  if (existing.status !== 200 && existing.status !== 404)
    throw new Error(`Infisical lookup of ${name} failed with HTTP ${existing.status}`);
  const response = await fetch(url, {
    method: existing.status === 200 ? "PATCH" : "POST",
    headers,
    body: JSON.stringify({ ...scope, secretValue: value, type: "shared" }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok)
    throw new Error(`Infisical write of ${name} failed with HTTP ${response.status}`);
}

/** Value-only file, owner read/write only, replaced atomically. */
async function writeValueFile(directory, name, value) {
  const target = path.join(directory, name);
  const temporary = `${target}.${process.pid}.tmp`;
  await writeFile(temporary, value, { mode: 0o600, flag: "wx" });
  await chmod(temporary, 0o600);
  await rename(temporary, target);
}

async function main() {
  const email = argument("--email").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new Error("--email must be an email address");
  const directory = path.resolve(argument("--secret-dir"));
  const api = process.env.INFISICAL_API_URL;
  if (!api) throw new Error("INFISICAL_API_URL is required");
  const scope = {
    workspaceId: process.env.INFISICAL_PROJECT_ID ?? DEFAULT_PROJECT_ID,
    environment: process.env.INFISICAL_ENVIRONMENT ?? "prod",
    secretPath: process.env.INFISICAL_SECRET_PATH ?? "/apps/mycellios-agent",
  };
  const token = await infisicalToken();
  const password = generatePassword();
  const hash = await hashPassword(password);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  // The runner side first: if it fails, the API keeps its previous hash and nothing diverges.
  await putSecret(api, token, scope, "QA_EMAIL", email);
  await putSecret(api, token, scope, "QA_PASSWORD", password);
  await writeValueFile(directory, EMAIL_FILE, email);
  await writeValueFile(directory, HASH_FILE, hash);
  process.stdout.write(
    `Wrote QA_EMAIL and QA_PASSWORD to Infisical ${scope.environment}:${scope.secretPath}\n` +
      `Wrote ${EMAIL_FILE} and ${HASH_FILE} in ${directory}\n` +
      "The API uses the new hash after its next deploy.\n",
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    // Messages never contain the password, the hash or the token.
    process.stderr.write(`${error instanceof Error ? error.message : "Provisioning failed"}\n`);
    process.exit(1);
  });
}
