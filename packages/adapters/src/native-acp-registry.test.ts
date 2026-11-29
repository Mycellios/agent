import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync, gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NativeCommand } from "./native-agent-process.js";
import { acpRegistryChoice, AcpRegistryInstalls, nodeSatisfies } from "./native-acp-registry.js";
import type { NativeBinaryRelease, NativeEngineTarget } from "./native-engine-store.js";
import {
  installNativeEngine, managedNativeEngine, nativeEngineInstalls, nativeEngineVersions, resetNativeEngineStore,
} from "./native-engine-store.js";
import { NativeEngineUpdates } from "./native-engine-updates.js";

const roots: string[] = [];
afterEach(async () => {
  resetNativeEngineStore();
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true });
});
async function storeRoot() {
  const dir = await mkdtemp(join(tmpdir(), "mycellios-acp-registry-"));
  roots.push(dir);
  return dir;
}

type Entry = { path: string; content?: string; type?: string; mode?: number };
function header(path: string, size: number, type = "0", mode = 0o644) {
  const block = Buffer.alloc(512);
  block.write(path, 0, 100, "utf8");
  block.write(`${mode.toString(8).padStart(7, "0")}\0`, 100, "latin1");
  block.write("0000000\0", 108, "latin1");
  block.write("0000000\0", 116, "latin1");
  block.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "latin1");
  block.write("00000000000\0", 136, "latin1");
  block.write("        ", 148, "latin1");
  block.write(type, 156, "latin1");
  block.write("ustar\u000000", 257, "latin1");
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return block;
}
function tarball(entries: Entry[]) {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const body = Buffer.from(entry.content ?? "");
    blocks.push(header(entry.path, body.length, entry.type, entry.mode), body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

const GEMINI_TGZ = "https://registry.npmjs.org/@google/gemini-cli/-/gemini-cli-0.71.1.tgz";
// The program prints its version, so the store's real `--version` check runs it with this Node.
const PROGRAM = "if (process.argv.includes('--version')) console.log('0.71.1');";
const NPM_FILES: Entry[] = [
  { path: "package/package.json", content: "{\"name\":\"@google/gemini-cli\"}" },
  { path: "package/bundle/gemini.js", content: PROGRAM },
];
const sha512 = (bytes: Buffer) => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function npmManifest(archive: Buffer, overrides: Record<string, unknown> = {}) {
  return {
    name: "@google/gemini-cli", version: "0.71.1", bin: { gemini: "bundle/gemini.js" }, engines: { node: ">=20" },
    optionalDependencies: { "@lydell/node-pty": "1.0.0" },
    dist: { tarball: GEMINI_TGZ, integrity: sha512(archive), unpackedSize: NPM_FILES.reduce((total, entry) => total + (entry.content?.length ?? 0), 0),
      fileCount: NPM_FILES.length },
    ...overrides,
  };
}

const registry = (agents: unknown[]) => ({ version: "1.0.0", agents });
const GEMINI = { id: "gemini", name: "Gemini CLI", version: "0.71.1",
  distribution: { npx: { package: "@google/gemini-cli@0.71.1", args: ["--acp"] } } };
const kimiBinary = (build: Record<string, unknown>) => ({ id: "kimi-code", name: "Kimi Code", version: "2.8.1",
  distribution: { binary: { "linux-x86_64": build } } });

/** A registry, npm and an archive host, as plain answers; nothing reaches the network. */
function hosts(routes: Record<string, () => Response>) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    const route = routes[url];
    return route ? route() : new Response("missing", { status: 404 });
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}
const json = (value: unknown) => () => Response.json(value);
const range = (bytes: Buffer) => () => new Response(null, { status: 206, headers: { "content-range": `bytes 0-0/${bytes.length}` } });

describe("ACP Registry installs", () => {
  it("installs an npm package only with its integrity, no dependencies and a Node that runs it", async () => {
    const archive = tarball(NPM_FILES);
    const manifestUrl = "https://registry.npmjs.org/@google%2Fgemini-cli/0.71.1";
    const fetcher = hosts({ [manifestUrl]: json(npmManifest(archive)), [GEMINI_TGZ]: range(archive) });
    const choice = await acpRegistryChoice("gemini", [GEMINI], { fetch: fetcher, target: "linux-x64", nodeVersion: "22.12.0" });
    expect(choice?.entry).toEqual({ engine: "gemini", agentId: "gemini", version: "0.71.1", source: "npm",
      origin: "@google/gemini-cli", bytes: archive.length });
    expect(choice?.release).toMatchObject({ engine: "gemini", runner: "node", args: ["--acp"], executable: "package/bundle/gemini.js",
      url: GEMINI_TGZ, integrity: sha512(archive) });

    const blocked = async (manifest: Record<string, unknown>, agent: unknown = GEMINI, nodeVersion = "22.12.0") =>
      (await acpRegistryChoice("gemini", [agent], {
        fetch: hosts({ [manifestUrl]: json(npmManifest(archive, manifest)), [GEMINI_TGZ]: range(archive) }),
        target: "linux-x64", nodeVersion,
      }))?.entry.blocked;
    // Other packages it needs would each need a check of their own.
    expect(await blocked({ dependencies: { yargs: "17.0.0" } })).toBe("format");
    expect(await blocked({}, undefined, "18.19.0")).toBe("runtime");
    expect(await blocked({ dist: { tarball: GEMINI_TGZ, unpackedSize: 10, fileCount: 2 } })).toBe("unverified");
    expect(await blocked({ bin: { gemini: "../escape.js" } })).toBe("format");
    // `npx` would resolve a tag or a range when it runs: only an exact version can be checked first.
    expect(await blocked({}, { ...GEMINI, distribution: { npx: { package: "@google/gemini-cli@latest" } } })).toBe("format");
  });

  it("installs a registry archive only with the SHA-256 its entry publishes for this computer", async () => {
    const archive = tarball([{ path: "./", type: "5" }, { path: "./kimi", content: "native program", mode: 0o755 }]);
    const choice = (build: Record<string, unknown>, target: "linux-x64" | "win32-x64" = "linux-x64") =>
      acpRegistryChoice("kimi", [kimiBinary(build)], { target, fetch: hosts({}) });
    const verified = await choice({ archive: "https://downloads.example.test/kimi-linux.tar.gz", cmd: "./kimi", args: ["acp"], sha256: sha256(archive) });
    expect(verified?.entry).toEqual({ engine: "kimi", agentId: "kimi-code", version: "2.8.1", source: "binary", origin: "downloads.example.test" });
    expect(verified?.release).toMatchObject({ kind: "binary", format: "tar.gz", executable: "kimi", args: ["acp"], sha256: sha256(archive) });
    // Cursor publishes no hash in the registry: listed, never installed.
    expect((await choice({ archive: "https://downloads.example.test/cursor.tar.gz", cmd: "./cursor-agent" }))?.entry.blocked).toBe("unverified");
    expect((await choice({ archive: "https://downloads.example.test/k.tar.gz", cmd: "./kimi", sha256: sha256(archive) }, "win32-x64"))?.entry.blocked)
      .toBe("platform");
    expect((await choice({ archive: "https://downloads.example.test/k.tar.bz2", cmd: "./kimi", sha256: sha256(archive) }))?.entry.blocked).toBe("format");
    expect((await choice({ archive: "http://downloads.example.test/k.tar.gz", cmd: "./kimi", sha256: sha256(archive) }))?.entry.blocked).toBe("format");
    expect((await choice({ archive: "https://downloads.example.test/k.tar.gz", cmd: "./kimi", sha256: sha256(archive), env: { KEY: "x" } }))?.entry.blocked)
      .toBe("format");
    // Windows runs only a real program without a shell, never a .cmd launcher.
    const windows = await acpRegistryChoice("kimi", [{ ...kimiBinary({}), distribution: { binary: { "windows-x86_64":
      { archive: "https://downloads.example.test/k.zip", cmd: "./dist\\kimi.cmd", sha256: sha256(archive) } } } }], { target: "win32-x64" });
    expect(windows?.entry.blocked).toBe("format");
    expect(await acpRegistryChoice("cursor", [GEMINI], { target: "linux-x64" })).toBeUndefined();
  });

  it("installs the verified npm package into the store, records every file and runs it with Node", async () => {
    const root = await storeRoot();
    const archive = tarball(NPM_FILES);
    const routes: Record<string, () => Response> = {
      "https://registry.example.test/registry.json": json(registry([GEMINI])),
      "https://registry.npmjs.org/@google%2Fgemini-cli/0.71.1": json(npmManifest(archive)),
      [GEMINI_TGZ]: () => new Response(archive),
      "https://blocklist.example.test/list.json": json({ schemaVersion: 1, blocked: [] }),
    };
    // The tarball's size comes from its one-byte answer; the full download follows on install.
    const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === GEMINI_TGZ && new Headers(init?.headers).get("range")) return range(archive)();
      return routes[url]?.() ?? new Response("missing", { status: 404 });
    }) as unknown as typeof fetch;
    const installs = new AcpRegistryInstalls(root, { fetch: fetcher, target: "linux-x64", registryUrl: "https://registry.example.test/registry.json",
      blocklistUrl: "https://blocklist.example.test/list.json", nodeVersion: "22.12.0" });
    expect(await installs.entries(["gemini"], 10_000)).toEqual([expect.objectContaining({ engine: "gemini", source: "npm" })]);
    const authorize = vi.fn();
    await installs.install("gemini", "0.71.1", authorize);
    expect(authorize).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(nativeEngineInstalls(root)).toEqual([]), { timeout: 20_000 });
    const managed = await managedNativeEngine(root, "gemini", { target: "linux-x64" });
    const script = join(root, "gemini", "0.71.1", "package", "bundle", "gemini.js");
    expect(managed).toEqual({ command: { command: process.execPath, args: [script, "--acp"] }, version: "0.71.1", ready: true });
    const record = JSON.parse(await readFile(join(root, "gemini", "0.71.1", "mycellios-install.json"), "utf8"));
    expect(record).toMatchObject({ engine: "gemini", runner: "node", args: ["--acp"], executable: "package/bundle/gemini.js" });
    expect(record.files["package/bundle/gemini.js"].sha256).toBe(sha256(Buffer.from(PROGRAM)));
    // Another version than the one this PC listed is refused, as is a withdrawn one.
    await expect(installs.install("gemini", "0.72.0", authorize)).rejects.toThrow("no longer the version");
  }, 30_000);

  it("never unpacks a download that does not match its published hash, and refuses a withdrawn version", async () => {
    const root = await storeRoot();
    const archive = tarball(NPM_FILES);
    // The same size as published, one byte changed.
    const tampered = Buffer.from(archive);
    const middle = Math.floor(tampered.length / 2);
    tampered.writeUInt8(tampered.readUInt8(middle) ^ 1, middle);
    const routes = (blocked: unknown[]): typeof fetch => vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === GEMINI_TGZ) return new Headers(init?.headers).get("range") ? range(archive)() : new Response(tampered);
      if (url.endsWith("registry.json")) return Response.json(registry([GEMINI]));
      if (url.endsWith("list.json")) return Response.json({ schemaVersion: 1, blocked });
      if (url.includes("gemini-cli/0.71.1")) return Response.json(npmManifest(archive));
      return new Response("missing", { status: 404 });
    }) as unknown as typeof fetch;
    const options = { target: "linux-x64" as const, registryUrl: "https://registry.example.test/registry.json",
      blocklistUrl: "https://blocklist.example.test/list.json", nodeVersion: "22.12.0" };
    const installs = new AcpRegistryInstalls(root, { ...options, fetch: routes([]) });
    await installs.install("gemini", undefined, () => undefined);
    await vi.waitFor(() => expect(nativeEngineInstalls(root)).toEqual([
      expect.objectContaining({ engine: "gemini", state: "failed", error: expect.stringContaining("did not match its published hash") }),
    ]), { timeout: 20_000 });
    expect(await readdir(join(root, "gemini")).catch(() => [])).toEqual([]);
    expect(await managedNativeEngine(root, "gemini", { target: "linux-x64" })).toBeNull();

    resetNativeEngineStore();
    const withdrawn = new AcpRegistryInstalls(root, { ...options,
      fetch: routes([{ engine: "gemini", version: "0.71.1", reason: "Breaks on start" }]) });
    const authorize = vi.fn();
    await expect(withdrawn.install("gemini", undefined, authorize)).rejects.toThrow("was withdrawn");
    expect(authorize).not.toHaveBeenCalled();
  }, 30_000);

  it("follows an archive's HTTPS redirects only and checks its SHA-256 before unpacking", async () => {
    const root = await storeRoot();
    const archive = tarball([{ path: "./", type: "5" }, { path: "./kimi", content: "native program", mode: 0o755 }]);
    const build = { archive: "https://downloads.example.test/kimi.tar.gz", cmd: "./kimi", sha256: sha256(archive) };
    const answer = (location: string) => vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("registry.json")) return Response.json(registry([kimiBinary(build)]));
      if (url.endsWith("list.json")) return Response.json({ schemaVersion: 1, blocked: [] });
      if (url === build.archive) return new Response(null, { status: 302, headers: { location } });
      if (url === "https://objects.example.test/kimi.tar.gz") return new Response(archive);
      return new Response("missing", { status: 404 });
    }) as unknown as typeof fetch;
    const options = { target: "linux-x64" as const, registryUrl: "https://registry.example.test/registry.json",
      blocklistUrl: "https://blocklist.example.test/list.json", version: async () => "2.8.1" };
    await new AcpRegistryInstalls(root, { ...options, fetch: answer("https://objects.example.test/kimi.tar.gz") })
      .install("kimi", undefined, () => undefined);
    await vi.waitFor(async () => expect(await managedNativeEngine(root, "kimi", options)).toEqual({
      command: { command: join(root, "kimi", "2.8.1", "kimi"), args: ["acp"] }, version: "2.8.1", ready: true,
    }), { timeout: 20_000 });

    const other = await storeRoot();
    await new AcpRegistryInstalls(other, { ...options, fetch: answer("http://objects.example.test/kimi.tar.gz") })
      .install("kimi", undefined, () => undefined);
    await vi.waitFor(() => expect(nativeEngineInstalls(other)).toEqual([
      expect.objectContaining({ engine: "kimi", state: "failed", error: expect.stringContaining("Could not download") }),
    ]), { timeout: 20_000 });
  }, 30_000);

  it("installs a bare program the registry names, checked against its SHA-256 as it arrives", async () => {
    const root = await storeRoot();
    const program = Buffer.from("native program");
    const build = { archive: "https://downloads.example.test/kimi-linux-amd64", cmd: "./kimi", sha256: sha256(program) };
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("registry.json")) return Response.json(registry([kimiBinary(build)]));
      if (url.endsWith("list.json")) return Response.json({ schemaVersion: 1, blocked: [] });
      return url === build.archive ? new Response(program) : new Response("missing", { status: 404 });
    }) as unknown as typeof fetch;
    const options = { target: "linux-x64" as const, registryUrl: "https://registry.example.test/registry.json",
      blocklistUrl: "https://blocklist.example.test/list.json", version: async () => "2.8.1" };
    await new AcpRegistryInstalls(root, { ...options, fetch: fetcher }).install("kimi", undefined, () => undefined);
    await vi.waitFor(async () => expect(await managedNativeEngine(root, "kimi", options)).toMatchObject({
      command: { command: join(root, "kimi", "2.8.1", "kimi"), args: ["acp"] }, version: "2.8.1",
    }), { timeout: 20_000 });
    const record = JSON.parse(await readFile(join(root, "kimi", "2.8.1", "mycellios-install.json"), "utf8"));
    expect(record.files).toEqual({ kimi: { bytes: program.length, sha256: sha256(program) } });
  }, 30_000);

  it("reads plain Node ranges and leaves the others to the start check", () => {
    expect(nodeSatisfies(">=22.19.0", "22.12.0")).toBe(false);
    expect(nodeSatisfies(">=20", "22.12.0")).toBe(true);
    expect(nodeSatisfies("^20 || >=22", "18.0.0")).toBe(true);
    expect(nodeSatisfies(undefined, "18.0.0")).toBe(true);
  });
});

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
const crc32 = (data: Buffer) => {
  let value = 0xffffffff;
  for (const byte of data) value = CRC_TABLE[(value ^ byte) & 0xff]! ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
};
type ZipFile = { name: string; content?: string | Buffer; mode?: number; method?: 0 | 8; declaredSize?: number; flags?: number };
/** A zip archive written the way release tools write one (Unix modes in the external attributes). */
function zip(files: ZipFile[]) {
  const parts: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const data = Buffer.from(file.content ?? "");
    const method = file.method ?? 8;
    const body = method === 8 ? deflateRawSync(data) : data;
    const name = Buffer.from(file.name);
    const size = file.declaredSize ?? data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(file.flags ?? 0, 6);
    local.writeUInt16LE(method, 8); local.writeUInt32LE(crc32(data), 14); local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22); local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE((3 << 8) | 20, 4); entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(file.flags ?? 0, 8); entry.writeUInt16LE(method, 10); entry.writeUInt32LE(crc32(data), 16);
    entry.writeUInt32LE(body.length, 20); entry.writeUInt32LE(size, 24); entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(((file.mode ?? 0o100644) << 16) >>> 0, 38); entry.writeUInt32LE(offset, 42);
    parts.push(local, name, body);
    central.push(entry, name);
    offset += 30 + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

const WINDOWS: NativeEngineTarget = "win32-x64";
const zipRelease = (archive: Buffer, overrides: Partial<NativeBinaryRelease> = {}): NativeBinaryRelease => ({
  kind: "binary", engine: "kimi", version: "2.8.1", target: WINDOWS, url: "https://downloads.example.test/kimi.zip",
  sha256: sha256(archive), format: "zip", executable: "kimi.exe", args: ["acp"], ...overrides,
});
const installZip = (root: string, archive: Buffer, overrides: Partial<NativeBinaryRelease> = {}) =>
  installNativeEngine(root, "kimi", { target: WINDOWS, version: async () => "2.8.1",
    fetch: (async () => new Response(new Uint8Array(archive))) as unknown as typeof fetch, release: zipRelease(archive, overrides) });

describe("zip archives from the ACP Registry", () => {
  it("unpacks a verified zip, recording every file's SHA-256, as most Windows builds ship", async () => {
    const root = await storeRoot();
    const archive = zip([
      { name: "./kimi.exe", content: "native program", mode: 0o100755 },
      { name: "lib\\helper.dll", content: "helper ".repeat(200) },
      { name: "docs/", mode: 0o040755 },
      { name: "empty.txt", method: 0 },
    ]);
    const managed = await installZip(root, archive);
    expect(managed).toEqual({ command: { command: join(root, "kimi", "2.8.1", "kimi.exe"), args: ["acp"] }, version: "2.8.1", ready: true });
    const record = JSON.parse(await readFile(join(root, "kimi", "2.8.1", "mycellios-install.json"), "utf8"));
    expect(record.files).toEqual({
      "kimi.exe": { bytes: 14, sha256: sha256(Buffer.from("native program")) },
      "lib/helper.dll": { bytes: 1400, sha256: sha256(Buffer.from("helper ".repeat(200))) },
      "empty.txt": { bytes: 0, sha256: sha256(Buffer.alloc(0)) },
    });
    expect(await readFile(join(root, "kimi", "2.8.1", "lib", "helper.dll"), "utf8")).toBe("helper ".repeat(200));
    // The registry offers it for Windows now that the store unpacks zip archives.
    const choice = await acpRegistryChoice("kimi", [{ ...kimiBinary({}), distribution: { binary: { "windows-x86_64":
      { archive: "https://downloads.example.test/kimi.zip", cmd: "./kimi.exe", args: ["acp"], sha256: sha256(archive) } } } }], { target: WINDOWS });
    expect(choice?.release).toMatchObject({ kind: "binary", format: "zip", executable: "kimi.exe" });
  }, 30_000);

  it.each([
    ["a path outside the folder", [{ name: "../evil.exe", content: "x" }]],
    ["an absolute Windows path", [{ name: "C:/Windows/evil.exe", content: "x" }]],
    ["a symbolic link", [{ name: "kimi.exe", content: "C:/Windows/System32/cmd.exe", mode: 0o120777 }]],
    ["an encrypted entry", [{ name: "kimi.exe", content: "x", flags: 1 }]],
    ["a compression bomb", [{ name: "kimi.exe", content: Buffer.alloc(4 * 1024 ** 2) }]],
    ["more than it declares", [{ name: "kimi.exe", content: "a longer program than declared", declaredSize: 4 }]],
    ["the same file twice", [{ name: "kimi.exe", content: "x" }, { name: "kimi.exe", content: "y" }]],
    ["a name the store keeps for itself", [{ name: "kimi.exe", content: "x" }, { name: "mycellios-install.json", content: "{}" }]],
  ] as Array<[string, ZipFile[]]>)("refuses %s and leaves nothing in the store", async (_case, files) => {
    const root = await storeRoot();
    await expect(installZip(root, zip(files))).rejects.toThrow("unexpected layout");
    expect(await readdir(join(root, "kimi"))).toEqual([]);
  });

  it("checks the published hash before it unpacks anything", async () => {
    const root = await storeRoot();
    const archive = zip([{ name: "kimi.exe", content: "native program" }]);
    await expect(installZip(root, archive, { sha256: "0".repeat(64) })).rejects.toThrow("did not match its published hash");
    expect(await readdir(join(root, "kimi"))).toEqual([]);
  });
});

describe("updates of ACP CLIs installed from the ACP Registry", () => {
  const target: NativeEngineTarget = "linux-x64";
  const raw = (version: string, bytes: Buffer): NativeBinaryRelease => ({ kind: "binary", engine: "kimi", version, target,
    url: `https://downloads.example.test/kimi-${version}`, sha256: sha256(bytes), format: "raw", executable: "kimi", args: ["acp"] });

  it("offers the registry's newer verifiable version and installs it while new turns wait and running ones keep theirs", async () => {
    const root = await storeRoot();
    const first = Buffer.from("program one"), second = Buffer.from("program two");
    const fetcher = (async (input: string | URL | Request) =>
      new Response(String(input).endsWith("2.9.0") ? second : first)) as unknown as typeof fetch;
    let finishCheck!: () => void;
    const checking = new Promise<void>(resolve => { finishCheck = resolve; });
    // The new copy's start check waits, as a large program's first start can.
    const version = vi.fn(async (command: NativeCommand) => {
      if (await readFile(command.command, "utf8") !== "program two") return "2.8.1";
      await checking;
      return "2.9.0";
    });
    await installNativeEngine(root, "kimi", { target, fetch: fetcher, version, release: raw("2.8.1", first) });
    const choice = { entry: { engine: "kimi" as const, agentId: "kimi-code", version: "2.9.0", source: "binary" as const,
      origin: "downloads.example.test" }, release: raw("2.9.0", second) };
    const refresh = vi.fn(async () => undefined);
    const updates = new NativeEngineUpdates(root, { target, fetch: fetcher, version, registry: { choice: () => choice, refresh } });
    expect(updates.registryOffers({ kimi: "2.8.1" })).toEqual([{ engine: "kimi", agentId: "kimi-code", version: "2.9.0",
      source: "binary", origin: "downloads.example.test", current: "2.8.1" }]);
    expect(updates.registryOffers({ kimi: "2.9.0" })).toEqual([]);
    // The daily check reads the registry once the store holds an ACP CLI.
    await updates.check();
    expect(refresh).toHaveBeenCalledWith(true);

    const running = await updates.enter("kimi", new AbortController().signal);
    await expect(updates.update("kimi", "3.0.0", () => undefined)).rejects.toThrow("no longer offered");
    await updates.update("kimi", "2.9.0", () => undefined);
    await vi.waitFor(() => expect(updates.held("kimi")).toBe(true));
    // The hold lasts until the new copy's check answers, so a new turn is still waiting here.
    const waiting = updates.enter("kimi", new AbortController().signal);
    expect(await Promise.race([waiting.then(() => "entered"), Promise.resolve("waiting")])).toBe("waiting");
    expect(updates.held("kimi")).toBe(true);
    finishCheck();
    const next = await waiting;
    expect(updates.held("kimi")).toBe(false);
    expect(await managedNativeEngine(root, "kimi", { target, version })).toMatchObject({ version: "2.9.0" });
    // The copy the running turn started with stays until the engine is idle.
    expect(await nativeEngineVersions(root, "kimi", { target })).toEqual(["2.9.0", "2.8.1"]);
    running();
    next();
    // The last turn's end starts the clean-up, even while an earlier one (after the install) still runs.
    await vi.waitFor(async () => expect(await nativeEngineVersions(root, "kimi", { target })).toEqual(["2.9.0"]),
      { timeout: 15_000, interval: 25 });
  }, 30_000);
});
