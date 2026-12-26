import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  findPasswordManagerCli,
  PasswordManagerError,
  PasswordManagerSource,
  passwordManagerEnvironment,
  type SecretApprovalRequest,
  secretRedactionForms,
} from "./password-manager.js";

// Fake CLIs: each call records its arguments and environment names (never values) and answers
// from a JSON vault, as `op` and `bw` would.
const FAKE_OP = `
const fs = require("node:fs");
const state = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, "utf8"));
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, env: Object.keys(process.env) }) + "\\n");
const out = (value) => process.stdout.write(typeof value === "string" ? value : JSON.stringify(value));
if (args[0] === "whoami") { if (!state.signedIn) { process.stderr.write("not signed in"); process.exit(1); } out({ email: "owner@example.test" }); }
else if (args[0] === "item" && args[1] === "list") out(state.items.map(({ secrets, ...item }) => item));
else if (args[0] === "item" && args[1] === "get") {
  const item = state.items.find((entry) => entry.id === args[2]);
  const label = args[args.indexOf("--fields") + 1].replace(/^label=/, "");
  if (!item || !(label in item.secrets)) { process.stderr.write("no field " + JSON.stringify(item)); process.exit(1); }
  out(item.secrets[label] + "\\n");
} else if (args[0] === "read") {
  const [, , vault, id, field] = args[2].split("/");
  const item = state.items.find((entry) => entry.id === id && entry.vault.id === vault);
  if (!item || !(field in item.secrets)) process.exit(1);
  out(item.secrets[field]);
} else process.exit(2);
`;

const FAKE_BW = `
const fs = require("node:fs");
const state = JSON.parse(fs.readFileSync(process.env.FAKE_STATE, "utf8"));
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ args, env: Object.keys(process.env) }) + "\\n");
const unlocked = process.env.BW_SESSION === state.session;
const out = (value) => process.stdout.write(typeof value === "string" ? value : JSON.stringify(value));
if (args[0] === "status") out({ status: unlocked ? "unlocked" : "locked" });
else if (args[0] === "unlock") {
  if (process.env.MYCELLIOS_BW_PASSWORD !== state.master) { process.stderr.write("Invalid master password."); process.exit(1); }
  out(state.session);
} else if (!unlocked) { process.stderr.write("Vault is locked."); process.exit(1); }
else if (args[0] === "list") out(state.items.filter((item) => item.name.toLowerCase().includes(args[3])));
else if (args[0] === "get" && args[1] === "item") out(state.items.find((item) => item.id === args[2]) ?? process.exit(1));
else if (args[0] === "get") {
  const item = state.items.find((entry) => entry.id === args[2]);
  const value = item?.login?.[args[1]];
  if (!value) process.exit(1);
  out(value);
} else process.exit(2);
`;

const OP_ITEM = "abcdefghijklmnopqrstuvwxyz";
const OP_VAULT = "zyxwvutsrqponmlkjihgfedcba";
const BW_ITEM = "0f8fad5b-d9cb-469f-a165-70867728950e";
const OP_SECRET = "op-fake-password-1234";
const BW_SECRET = "bw-fake-password-5678";
const BW_FIELD_SECRET = "bw-fake-api-key-9999";

describe("password manager credential source", () => {
  let root: string;
  let log: string;
  let approvals: SecretApprovalRequest[];
  let allow: boolean;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "mycellios-password-manager-"));
    log = path.join(root, "calls.log");
    writeFileSync(log, "");
    approvals = [];
    allow = true;
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function source(kind: "1password" | "bitwarden", state: unknown) {
    const script = path.join(root, `${kind}.cjs`);
    const stateFile = path.join(root, `${kind}.json`);
    writeFileSync(script, kind === "1password" ? FAKE_OP : FAKE_BW);
    writeFileSync(stateFile, JSON.stringify(state));
    return new PasswordManagerSource({
      kind,
      command: { file: process.execPath, args: [script] },
      env: { ...passwordManagerEnvironment(), FAKE_STATE: stateFile, FAKE_LOG: log },
      approve: async (request) => {
        approvals.push(request);
        return allow;
      },
      timeoutMs: 20_000,
    });
  }

  function calls() {
    return readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { args: string[]; env: string[] });
  }

  const onePassword = () =>
    source("1password", {
      signedIn: true,
      items: [
        { id: OP_ITEM, title: "Staging database", category: "LOGIN", vault: { id: OP_VAULT, name: "Work" }, secrets: { password: OP_SECRET, username: "deploy" } },
        { id: "bbbbbbbbbbbbbbbbbbbbbbbbbb", title: "Home wifi", category: "PASSWORD", vault: { id: OP_VAULT, name: "Home" }, secrets: { password: "x" } },
      ],
    });

  it("lists 1Password items as titles and field labels only", async () => {
    const op = onePassword();
    expect(await op.status()).toBe("ready");
    const items = await op.search("staging");
    expect(items).toEqual([
      { manager: "1password", id: OP_ITEM, title: "Staging database", vault: "Work", vaultId: OP_VAULT, fields: ["username", "password"] },
    ]);
    expect(JSON.stringify(items)).not.toContain(OP_SECRET);
  });

  it("reads a 1Password field only after the owner approves that item and field", async () => {
    const op = onePassword();
    const [item] = await op.search("staging");
    const secret = await op.read(item!, "password", "Connect to the staging database");
    expect(approvals).toEqual([
      { manager: "1password", itemId: OP_ITEM, title: "Staging database", field: "password", purpose: "Connect to the staging database" },
    ]);
    expect(secret.reveal()).toBe(OP_SECRET);
    // Printing, serializing or interpolating the value by accident shows nothing.
    expect(String(secret)).toBe("[redacted]");
    expect(JSON.stringify({ secret })).toBe('{"secret":"[redacted]"}');
    expect(inspect(secret)).not.toContain(OP_SECRET);
    expect(secret.redactions).toContain(OP_SECRET);
    expect(secret.redactions).toContain(Buffer.from(OP_SECRET).toString("base64"));
    // The value never travels in an argument, and the read used the item's exact reference.
    const read = calls().find((call) => call.args[0] === "read")!;
    expect(read.args).toEqual(["read", "--no-newline", `op://${OP_VAULT}/${OP_ITEM}/password`]);
    expect(calls().some((call) => call.args.join(" ").includes(OP_SECRET))).toBe(false);
  });

  it("falls back to the item's field when no vault is known", async () => {
    const op = onePassword();
    const secret = await op.read({ id: OP_ITEM, title: "Staging database" }, "username", "Sign in");
    expect(secret.reveal()).toBe("deploy");
  });

  it("never runs the CLI for a refused or malformed request", async () => {
    const op = onePassword();
    allow = false;
    await expect(op.read({ id: OP_ITEM, title: "Staging database" }, "password", "x")).rejects.toMatchObject({ code: "denied" });
    await expect(op.read({ id: "../../etc", title: "x" }, "password", "x")).rejects.toMatchObject({ code: "invalid" });
    await expect(op.read({ id: OP_ITEM, title: "x" }, "pass/../word", "x")).rejects.toMatchObject({ code: "invalid" });
    await expect(op.read({ id: OP_ITEM, title: "x", vaultId: "bad vault" }, "password", "x")).rejects.toMatchObject({ code: "invalid" });
    expect(calls().filter((call) => call.args[0] === "read" || call.args[1] === "get")).toEqual([]);
    expect(approvals).toHaveLength(1);
  });

  it("keeps CLI diagnostics, which can quote item data, out of errors", async () => {
    const op = onePassword();
    const failure = await op.read({ id: OP_ITEM, title: "Staging database" }, "missing", "x").catch((error) => error);
    expect(failure).toBeInstanceOf(PasswordManagerError);
    expect(failure.code).toBe("not_found");
    expect(failure.message).not.toContain(OP_SECRET);
    expect(failure.message).not.toContain("Staging");
  });

  it("reports a signed-out 1Password CLI", async () => {
    const op = source("1password", { signedIn: false, items: [] });
    expect(await op.status()).toBe("signed_out");
  });

  const bitwarden = () =>
    source("bitwarden", {
      master: "fake master password",
      session: "c2Vzc2lvbi1rZXktZmFrZS0xMjM0NTY3OA==",
      items: [
        {
          id: BW_ITEM,
          name: "Payments API",
          login: { username: "svc", password: BW_SECRET },
          fields: [{ name: "api key", value: BW_FIELD_SECRET }, { name: "../bad", value: "x" }],
        },
      ],
    });

  it("unlocks Bitwarden through the environment, keeps the session in memory and reads approved fields", async () => {
    const bw = bitwarden();
    expect(await bw.status()).toBe("locked");
    await expect(bw.unlock("wrong")).rejects.toMatchObject({ code: "locked" });
    await bw.unlock("fake master password");
    expect(await bw.status()).toBe("ready");
    const [item] = await bw.search("payments");
    expect(item).toEqual({ manager: "bitwarden", id: BW_ITEM, title: "Payments API", fields: ["username", "password", "api key"] });
    expect(JSON.stringify(item)).not.toContain(BW_SECRET);
    expect((await bw.read(item!, "password", "Charge a test card")).reveal()).toBe(BW_SECRET);
    expect((await bw.read(item!, "api key", "Call the API")).reveal()).toBe(BW_FIELD_SECRET);
    for (const call of calls()) {
      expect(call.args.join(" ")).not.toContain("fake master password");
      expect(call.args.join(" ")).not.toContain("c2Vzc2lvbi1rZXktZmFrZS0xMjM0NTY3OA==");
    }
    expect(calls().find((call) => call.args[0] === "unlock")!.env).toContain("MYCELLIOS_BW_PASSWORD");
    bw.lock();
    expect(await bw.status()).toBe("locked");
  });
});

describe("password manager helpers", () => {
  it("covers encoded and per-line forms of a value for redaction", () => {
    const forms = secretRedactionForms("line-one\nline-two");
    expect(forms).toEqual(expect.arrayContaining(["line-one\nline-two", "line-one", "line-two", encodeURIComponent("line-one\nline-two")]));
    expect(secretRedactionForms("ab")).toEqual([]);
  });

  it("pins the Windows automation adapter even when WinGet is first", () => {
    const adapter = "C:\\Users\\fixture\\AppData\\Local\\ExampleVendor\\1PasswordAutomation\\op.exe";
    const env = { USERPROFILE: "C:\\Users\\fixture", MIGRATION_OP_BINARY: adapter, Path: "C:\\WinGet" };
    const exists = (file: string) => file === adapter || file === "C:\\WinGet\\op.exe";
    const find = () => findPasswordManagerCli("1password", { platform: "win32", env, exists });
    expect(find()).toBe(adapter);
    expect(findPasswordManagerCli("1password", { platform: "win32", env, exists: (file) => file !== adapter })).toBeUndefined();
    env.MIGRATION_OP_BINARY = adapter.toUpperCase().replaceAll("\\", "/");
    expect(findPasswordManagerCli("1password", { platform: "win32", env, exists: () => true })).toBe(adapter.toUpperCase());
    for (const other of ["", "C:\\WinGet\\op.exe", adapter.replace("fixture", "other"), adapter + ".bak",
      adapter.replace("ExampleVendor", ".."), adapter.replace("ExampleVendor", "nested\\folder"),
      adapter.replace("1PasswordAutomation", "Other"), adapter.replace("ExampleVendor", "bad:stream")]) {
      env.MIGRATION_OP_BINARY = other;
      expect(findPasswordManagerCli("1password", { platform: "win32", env, exists: () => true })).toBeUndefined();
    }
  });

  it("finds only real executables on PATH, never npm's bw.cmd on Windows", () => {
    const files = new Set(["C:\\Tools\\op.exe", "C:\\npm\\bw.cmd", "/usr/local/bin/bw"]);
    const exists = (file: string) => files.has(file);
    expect(findPasswordManagerCli("1password", { platform: "win32", env: { Path: "relative;C:\\Tools" }, exists })).toBe("C:\\Tools\\op.exe");
    expect(findPasswordManagerCli("bitwarden", { platform: "win32", env: { PATH: "C:\\npm" }, exists })).toBeUndefined();
    expect(findPasswordManagerCli("bitwarden", { platform: "linux", env: { PATH: "/usr/bin:/usr/local/bin" }, exists })).toBe("/usr/local/bin/bw");
  });

  it("forwards only the variables the CLIs need, never unrelated secrets", () => {
    const env = passwordManagerEnvironment({ PATH: "/bin", OP_ACCOUNT: "team", DATABASE_URL: "postgres://fake", OP_SERVICE_ACCOUNT_TOKEN: "fake", BW_SESSION: "fake" });
    expect(env).toEqual({ PATH: "/bin", OP_ACCOUNT: "team" });
  });
});
