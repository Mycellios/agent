import { mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BITWARDEN_SESSION_TTL_MS, type CliRunner, PasswordManagerSource } from "./password-manager.js";
import {
  type BitwardenUnlockRequest,
  PASSWORD_MANAGER_GUIDANCE,
  PasswordManagerHost,
  passwordEnvName,
  passwordManagerRequest,
  type PasswordUseApproval,
} from "./password-manager-host.js";
import { startHostComputerServer } from "./host-computer-server.js";

const OP_ITEM = "abcdefghijklmnopqrstuvwxyz";
const OP_VAULT = "zyxwvutsrqponmlkjihgfedcba";
const SECRET = "fake-site-password-4242";

/** An in-process stand-in for the 1Password CLI; it records arguments, never values. */
function fakeOp(calls: string[][]): CliRunner {
  return async (_file, args) => {
    calls.push(args);
    if (args[0] === "whoami") return { code: 0, stdout: "{}" };
    if (args[0] === "item" && args[1] === "list")
      return {
        code: 0,
        stdout: JSON.stringify([
          { id: OP_ITEM, title: "Example site", category: "LOGIN", vault: { id: OP_VAULT, name: "Personal" } },
          { id: "bcdefghijklmnopqrstuvwxyza", title: "Other", category: "LOGIN", vault: { id: OP_VAULT, name: "Personal" } },
        ]),
      };
    if (args[0] === "read" && args[2] === `op://${OP_VAULT}/${OP_ITEM}/password`) return { code: 0, stdout: SECRET };
    return { code: 1, stdout: "" };
  };
}

function host(answer: (request: PasswordUseApproval) => Promise<boolean> | boolean, calls: string[][] = []) {
  const approvals: PasswordUseApproval[] = [];
  const passwords = new PasswordManagerHost({
    approve: async (request) => {
      approvals.push(request);
      return answer(request);
    },
    find: (kind) => (kind === "1password" ? "/fake/op" : undefined),
    run: fakeOp(calls),
    env: {},
  });
  return { passwords, approvals, calls };
}

const scope = { botId: "mico-1", runId: "run-1", botName: "Research Mico" };
const signal = new AbortController().signal;
const use = { op: "use", manager: "1password", itemId: OP_ITEM, field: "password", purpose: "Sign in to the example site", env: "SITE_PASSWORD" } as const;

describe("password manager host", () => {
  it("returns titles and field labels only, and lists the installed managers", async () => {
    const { passwords, calls } = host(() => true);
    expect(passwords.managers()).toEqual(["1password"]);
    const found = await passwords.handle(scope, { op: "search", query: "example" }, signal);
    expect(found).toEqual({
      ok: true,
      items: [{ manager: "1password", item_id: OP_ITEM, title: "Example site", vault: "Personal", fields: ["username", "password"] }],
      managers: [{ manager: "1password", status: "ready" }],
    });
    expect(JSON.stringify(found)).not.toContain(OP_VAULT);
    expect(calls.some((args) => args[0] === "read")).toBe(false);
  });

  it("asks the owner with the manager's own title and the Mico's name before reading", async () => {
    const { passwords, approvals, calls } = host(() => true);
    // A use without a search in the same run names nothing the owner could check.
    expect(await passwords.handle(scope, use, signal)).toMatchObject({ ok: false, code: "invalid" });
    expect(approvals).toHaveLength(0);
    await passwords.handle(scope, { op: "search", query: "example" }, signal);
    const result = await passwords.handle(scope, use, signal);
    expect(result).toMatchObject({ ok: true, env: "SITE_PASSWORD", title: "Example site", field: "password" });
    expect(JSON.stringify(result)).not.toContain(SECRET);
    expect(approvals).toEqual([
      expect.objectContaining({
        manager: "1password",
        itemId: OP_ITEM,
        title: "Example site",
        vault: "Personal",
        field: "password",
        mico: "Research Mico",
        env: "SITE_PASSWORD",
        purpose: "Sign in to the example site",
      }),
    ]);
    expect(calls.filter((args) => args[0] === "read")).toHaveLength(1);
    const secrets = passwords.commandSecrets("mico-1", "run-1");
    expect(secrets?.env).toEqual({ SITE_PASSWORD: SECRET });
    expect(secrets?.redactions).toEqual(expect.arrayContaining([SECRET, Buffer.from(SECRET).toString("base64")]));
    // Another run or another Mico never gets it.
    expect(passwords.commandSecrets("mico-1", "run-2")).toBeUndefined();
    expect(passwords.commandSecrets("mico-2", "run-1")).toBeUndefined();
    expect(passwords.contains("mico-1", Buffer.from(`token=${SECRET}`))).toBe(true);
    expect(passwords.contains("mico-2", Buffer.from(`token=${SECRET}`))).toBe(false);
    passwords.forgetRun("mico-1", "run-1");
    expect(passwords.commandSecrets("mico-1", "run-1")).toBeUndefined();
  });

  it("returns a clear refusal and reads nothing when the owner denies", async () => {
    const { passwords, calls } = host(() => false);
    await passwords.handle(scope, { op: "search", query: "example" }, signal);
    expect(await passwords.handle(scope, use, signal)).toEqual({
      ok: false,
      code: "denied",
      error: "The owner did not allow this credential.",
    });
    expect(calls.some((args) => args[0] === "read")).toBe(false);
    expect(passwords.commandSecrets("mico-1", "run-1")).toBeUndefined();
  });

  it("keeps nothing when the turn ends while the prompt is open", async () => {
    const controller = new AbortController();
    const { passwords } = host(() => {
      controller.abort();
      return true;
    });
    await passwords.handle(scope, { op: "search", query: "example" }, controller.signal);
    expect(await passwords.handle(scope, use, controller.signal)).toMatchObject({ ok: false, code: "denied" });
    expect(passwords.commandSecrets("mico-1", "run-1")).toBeUndefined();
  });

  it("asks one prompt at a time and refuses a pile of waiting requests", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let open = 0;
    let most = 0;
    const { passwords } = host(async () => {
      open++;
      most = Math.max(most, open);
      await gate;
      open--;
      return true;
    });
    await passwords.handle(scope, { op: "search", query: "example" }, signal);
    const first = passwords.handle(scope, use, signal);
    const second = passwords.handle(scope, { ...use, env: "SITE_PASSWORD_TWO" }, signal);
    expect(await passwords.handle(scope, { ...use, env: "SITE_PASSWORD_THREE" }, signal)).toMatchObject({ ok: false, code: "denied" });
    release();
    expect(await first).toMatchObject({ ok: true });
    expect(await second).toMatchObject({ ok: true });
    expect(most).toBe(1);
  });

  it("refuses variable names that would change how programs start", () => {
    for (const name of ["PATH", "NODE_OPTIONS", "LD_PRELOAD", "MYCELLIOS_TOKEN", "BW_SESSION", "lower", "AB"])
      expect(passwordEnvName.safeParse(name).success, name).toBe(false);
    expect(passwordEnvName.safeParse("SITE_PASSWORD").success).toBe(true);
    expect(passwordManagerRequest.safeParse({ ...use, env: "PATH" }).success).toBe(false);
  });
});

const BW_ITEM = "0f8fad5b-d9cb-469f-a165-70867728950e";
const BW_SESSION = "c2Vzc2lvbi1rZXktZmFrZS0xMjM0NTY3OA==";
const MASTER = "fake master password";
const BW_SECRET = "bw-fake-password-5678";

/** An in-process Bitwarden CLI: it records arguments and variable names, never their values. */
function fakeBw(calls: Array<{ args: string[]; env: string[] }>): CliRunner {
  let locked = false;
  return async (_file, args, options) => {
    calls.push({ args, env: Object.keys(options.env) });
    const open = options.env.BW_SESSION === BW_SESSION && !locked;
    if (args[0] === "status") return { code: 0, stdout: JSON.stringify({ status: open ? "unlocked" : "locked" }) };
    if (args[0] === "unlock") {
      if (options.env.MYCELLIOS_BW_PASSWORD !== MASTER) return { code: 1, stdout: "" };
      locked = false;
      return { code: 0, stdout: BW_SESSION };
    }
    if (args[0] === "lock") {
      locked = true;
      return { code: 0, stdout: "" };
    }
    if (!open) return { code: 1, stdout: "" };
    if (args[0] === "list")
      return { code: 0, stdout: JSON.stringify([{ id: BW_ITEM, name: "Payments", login: { username: "svc", password: BW_SECRET } }]) };
    if (args[0] === "get" && args[1] === "password" && args[2] === BW_ITEM) return { code: 0, stdout: BW_SECRET };
    return { code: 1, stdout: "" };
  };
}

describe("Bitwarden native unlock", () => {
  function setup(answer: (request: BitwardenUnlockRequest) => Promise<boolean>) {
    const calls: Array<{ args: string[]; env: string[] }> = [];
    const unlocks: BitwardenUnlockRequest[] = [];
    let now = 1_000;
    const passwords = new PasswordManagerHost({
      approve: async () => true,
      unlock: async (request) => {
        unlocks.push(request);
        return answer(request);
      },
      find: (kind) => (kind === "bitwarden" ? "/fake/bw" : undefined),
      run: fakeBw(calls),
      env: {},
      now: () => now,
    });
    return { passwords, calls, unlocks, advance: (ms: number) => (now += ms) };
  }
  const bwScope = { botId: "mico-1", runId: "run-1", botName: "Research Mico" };
  const bwUse = { op: "use", manager: "bitwarden", itemId: BW_ITEM, field: "password", purpose: "Charge a test card", env: "CARD_PASSWORD" } as const;

  it("offers the native prompt when the vault is locked, then searches and reads with the session", async () => {
    const { passwords, calls, unlocks } = setup(async (request) => {
      expect(await request.attempt("wrong")).toBe(false);
      return request.attempt(MASTER);
    });
    const found = await passwords.handle(bwScope, { op: "search", query: "pay" }, signal);
    expect(found).toMatchObject({ ok: true, items: [{ manager: "bitwarden", item_id: BW_ITEM }], managers: [{ manager: "bitwarden", status: "ready" }] });
    expect(unlocks).toHaveLength(1);
    expect(unlocks[0]!.mico).toBe("Research Mico");
    expect(await passwords.handle(bwScope, bwUse, signal)).toMatchObject({ ok: true, env: "CARD_PASSWORD" });
    expect(passwords.commandSecrets("mico-1", "run-1")?.env).toEqual({ CARD_PASSWORD: BW_SECRET });
    // The master password went only to unlock, through one variable; the session never in arguments.
    for (const call of calls) {
      expect(call.args.join(" ")).not.toContain(MASTER);
      expect(call.args.join(" ")).not.toContain(BW_SESSION);
    }
    expect(calls.filter((call) => call.env.includes("MYCELLIOS_BW_PASSWORD")).map((call) => call.args[0])).toEqual(["unlock", "unlock"]);
    expect(JSON.stringify(found)).not.toContain(BW_SESSION);
  });

  it("asks once per run when the owner closes the prompt, and answers with clear guidance", async () => {
    const { passwords, unlocks } = setup(async () => false);
    const found = await passwords.handle(bwScope, { op: "search", query: "pay" }, signal);
    expect(found).toEqual({
      ok: true,
      items: [],
      managers: [{ manager: "bitwarden", status: "locked", guidance: PASSWORD_MANAGER_GUIDANCE.bitwarden.locked }],
    });
    expect(await passwords.handle(bwScope, { op: "search", query: "pay" }, signal)).toMatchObject({ ok: true, items: [] });
    expect(unlocks).toHaveLength(1);
    // Another run may ask again.
    await passwords.handle({ ...bwScope, runId: "run-2" }, { op: "search", query: "pay" }, signal);
    expect(unlocks).toHaveLength(2);
  });

  it("locks the session it opened when that run ends, when the tools turn off and after its lifetime", async () => {
    const { passwords, calls, advance } = setup(async (request) => request.attempt(MASTER));
    await passwords.handle(bwScope, { op: "search", query: "pay" }, signal);
    expect(await passwords.statuses()).toEqual({ bitwarden: "ready" });
    // Another run's end leaves it open; the opener's end closes it in the CLI too.
    passwords.forgetRun("mico-1", "run-other");
    expect(await passwords.statuses()).toEqual({ bitwarden: "ready" });
    passwords.forgetRun("mico-1", "run-1");
    await vi.waitFor(() => expect(calls.some((call) => call.args[0] === "lock")).toBe(true));
    expect(await passwords.statuses()).toEqual({ bitwarden: "locked" });
    // The owner's own unlock from Settings lasts until the tools turn off.
    expect(await passwords.unlockBitwarden()).toBe(true);
    passwords.forgetBot("mico-1");
    expect(await passwords.statuses()).toEqual({ bitwarden: "ready" });
    passwords.forgetAll();
    expect(await passwords.statuses()).toEqual({ bitwarden: "locked" });
    expect(await passwords.unlockBitwarden()).toBe(true);
    advance(BITWARDEN_SESSION_TTL_MS);
    expect(await passwords.statuses()).toEqual({ bitwarden: "locked" });
  });

  it("keeps a source's session bounded and never longer than the limit", async () => {
    let now = 0;
    const source = new PasswordManagerSource({
      kind: "bitwarden",
      command: { file: "/fake/bw" },
      approve: async () => true,
      run: fakeBw([]),
      env: {},
      now: () => now,
    });
    await source.unlock(MASTER, { ttlMs: 10 * BITWARDEN_SESSION_TTL_MS });
    now = BITWARDEN_SESSION_TTL_MS - 1;
    expect(source.unlocked).toBe(true);
    now = BITWARDEN_SESSION_TTL_MS;
    expect(source.unlocked).toBe(false);
    expect(await source.status()).toBe("locked");
  });

  it("explains how to connect 1Password when its CLI integration is off or the app is locked", async () => {
    const passwords = new PasswordManagerHost({
      approve: async () => true,
      find: (kind) => (kind === "1password" ? "/fake/op" : undefined),
      run: async () => ({ code: 1, stdout: "" }),
      env: {},
    });
    expect(await passwords.handle(scope, { op: "search", query: "example" }, signal)).toEqual({
      ok: true,
      items: [],
      managers: [{ manager: "1password", status: "signed_out", guidance: PASSWORD_MANAGER_GUIDANCE["1password"].signed_out }],
    });
    expect(PASSWORD_MANAGER_GUIDANCE["1password"].signed_out).toContain("Integrate with 1Password CLI");
  });
});

describe("password manager tools on the host computer", () => {
  let root: string;
  let server: Awaited<ReturnType<typeof startHostComputerServer>>;
  let approvals: PasswordUseApproval[];
  const token = "cd".repeat(32);
  const nodeEnv: Record<string, string> = process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {};

  async function call(body: Record<string, unknown>) {
    const response = await fetch(`http://127.0.0.1:${server.port}/computer`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ botId: "mico-1", runId: "run-1", botName: "Research Mico", ...body }),
    });
    const frames = (await response.text()).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    const error = frames.find((frame) => "error" in frame);
    return { values: frames.filter((frame) => "value" in frame).map((frame) => frame.value), error: error?.error as string | undefined };
  }

  beforeEach(async () => {
    vi.stubEnv("MYCELLIOS_COMMAND_SANDBOX", "1");
    root = await realpath(await mkdtemp(path.join(tmpdir(), "mycellios-password-host-")));
    approvals = [];
    const passwords = new PasswordManagerHost({
      approve: async (request) => {
        approvals.push(request);
        return true;
      },
      find: (kind) => (kind === "1password" ? "/fake/op" : undefined),
      run: fakeOp([]),
      env: {},
    });
    server = await startHostComputerServer({ root, token, hostname: "127.0.0.1", passwordManager: passwords });
    server.setEnabled(true);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await server.close();
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });

  it("is offered only after the owner's opt-in, and never to group turns", async () => {
    expect((await call({ method: "environment", engines: false })).values[0].passwordManager).toBeUndefined();
    expect((await call({ method: "passwordManager", request: { op: "search", query: "example" } })).values[0]).toMatchObject({
      ok: false,
      code: "PASSWORD_MANAGER_OFF",
    });
    server.setPasswordManagerAllowed(true);
    expect((await call({ method: "environment", engines: false })).values[0].passwordManager).toBe(1);
    expect((await call({ method: "environment", engines: false, groupId: "group-1" })).values[0].passwordManager).toBeUndefined();
    expect(
      (await call({ method: "passwordManager", groupId: "group-1", request: { op: "search", query: "example" } })).values[0],
    ).toMatchObject({ ok: false, code: "PASSWORD_MANAGER_OFF" });
  });

  it("gives an allowed value only to the run's journaled commands, redacted, and never reads it back from a file", async () => {
    server.setPasswordManagerAllowed(true);
    await call({ method: "provision" });
    await call({ method: "passwordManager", request: { op: "search", query: "example" } });
    const used = await call({ method: "passwordManager", request: { op: "use", manager: "1password", itemId: OP_ITEM, field: "password", purpose: "Sign in", env: "SITE_PASSWORD" } });
    expect(used.values[0]).toMatchObject({ ok: true, env: "SITE_PASSWORD" });
    expect(approvals).toHaveLength(1);
    const script = "const v = process.env.SITE_PASSWORD || ''; require('node:fs').writeFileSync('copy.txt', v); process.stdout.write('value=' + v + ' b64=' + Buffer.from(v).toString('base64') + ' len=' + v.length);";
    const ran = await call({ method: "execute", command: { commandId: "run-1:cmd-1", argv: [process.execPath, "-e", script], env: nodeEnv } });
    const stdout = ran.values.filter((event) => event.type === "stdout").map((event) => event.data).join("");
    expect(stdout).toContain(`len=${SECRET.length}`);
    expect(stdout).not.toContain(SECRET);
    expect(stdout).not.toContain(Buffer.from(SECRET).toString("base64"));
    const read = await call({ method: "readFile", path: "copy.txt" });
    expect(read.error).toMatch(/contains a password/);
    // A different run of the same Mico runs without it.
    const other = await call({ runId: "run-2", method: "execute", command: { commandId: "run-2:cmd-1", argv: [process.execPath, "-e", "process.stdout.write('len=' + (process.env.SITE_PASSWORD || '').length)"], env: nodeEnv } });
    expect(other.values.filter((event) => event.type === "stdout").map((event) => event.data).join("")).toBe("len=0");
    // Turning the opt-in off ends every allowed value at once.
    server.setPasswordManagerAllowed(false);
    const after = await call({ method: "execute", command: { commandId: "run-1:cmd-2", argv: [process.execPath, "-e", "process.stdout.write('len=' + (process.env.SITE_PASSWORD || '').length)"], env: nodeEnv } });
    expect(after.values.filter((event) => event.type === "stdout").map((event) => event.data).join("")).toBe("len=0");
  });
});

it("checks managed IA metadata without registering a use or prompting", async () => {
  const file = process.platform === "win32"
    ? path.join(homedir(), "AppData/Local/ExampleVendor/1PasswordAutomation/op.exe")
    : path.join(homedir(), ".local/bin/op");
  vi.stubEnv("MIGRATION_OP_BINARY", file);
  try {
    const approve = vi.fn(async () => true);
    const run = vi.fn(async () => ({ code: 0, stdout: JSON.stringify([{
      id: OP_ITEM, title: "Site‑Password", vault: { name: "IA" }, category: "PASSWORD",
    }]) }));
    const managed = new PasswordManagerHost({ find: () => file, approve, run });
    const request = { op: "check_ia", query: "site-password" } as const;
    const personal = new PasswordManagerHost({ find: () => "/other/op", approve, run });
    expect(await personal.handle(scope, request, signal)).toMatchObject({ ok: false });
    expect(run).not.toHaveBeenCalled();
    if (process.platform !== "win32" && process.platform !== "linux") {
      expect(await managed.handle(scope, request, signal)).toMatchObject({ ok: false, code: "unavailable" });
      expect(run).not.toHaveBeenCalled();
      expect(approve).not.toHaveBeenCalled();
      return;
    }
    expect(await managed.handle(scope, request, signal)).toEqual({ ok: true, match: true });
    expect(run).toHaveBeenCalledWith(file, ["item", "list", "--vault", "IA", "--format", "json"], expect.anything());
    for (const state of ["ACTIVE", "ARCHIVED", null]) {
      run.mockResolvedValueOnce({ code: 0, stdout: JSON.stringify([{
        id: OP_ITEM, title: "Site\u00a0Password", state, vault: { name: "IA" }, category: "PASSWORD",
      }]) });
      expect(await managed.handle(scope, request, signal)).toMatchObject(
        state === "ACTIVE" ? { ok: true, match: true } : { ok: false },
      );
    }
    expect(await managed.handle(scope, use, signal)).toMatchObject({ ok: false });
    expect(approve).not.toHaveBeenCalled();
    run.mockResolvedValueOnce({ code: 1, stdout: SECRET });
    const failed = await managed.handle(scope, request, signal);
    expect(failed).toMatchObject({ ok: false });
    expect(JSON.stringify(failed)).not.toContain(SECRET);
  } finally {
    vi.unstubAllEnvs();
  }
});
