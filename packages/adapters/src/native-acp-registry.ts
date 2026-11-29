import type { AcpAgentEngine, NativeRegistryEngine } from "@mycellios/contracts";
import { NativeRegistryEngineSchema } from "@mycellios/contracts";
import { ACP_AGENT_FLAVORS } from "./native-acp-agents.js";
import { forgetAcpAgentState } from "./native-acp-probe.js";
import type { NativeEngineStoreOptions, NativeEngineTarget, NativeStoreRelease } from "./native-engine-store.js";
import {
  installNativeEngine, nativeEngineBlocked, NativeEngineInstallError, nativeEngineTarget, nativeStoreParts,
  readNativeEngineBlocklist, useNativeEngineBlocklist,
} from "./native-engine-store.js";

/**
 * ACP CLIs installed from the ACP Registry into the PC's store (specs/native-engines/spec.md phase 5).
 * The PC reads the registry itself, from its fixed address, so a server never names a download. An
 * entry installs only when its distribution is verifiable: an npm package whose own tarball has a
 * sha512 integrity and needs no other package, or an archive (or bare program) for this computer
 * with the SHA-256 the entry publishes. Everything else is reported with the reason, and the person
 * installs that CLI by hand. The store then checks every install exactly like a managed CLI.
 */

export const ACP_REGISTRY_URL = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";
const REGISTRY_BYTES = 512 * 1024;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const NPM_PACKAGE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
/** A read is reused this long; a failed one is tried again sooner. */
const FRESH_MS = 30 * 60_000;
const FAILED_MS = 5 * 60_000;
/** The registry's names for the computers the store installs on (glibc builds on Linux). */
const REGISTRY_TARGETS: Record<NativeEngineTarget, string> = {
  "win32-x64": "windows-x86_64", "win32-arm64": "windows-aarch64",
  "darwin-arm64": "darwin-aarch64", "darwin-x64": "darwin-x86_64",
  "linux-x64": "linux-x86_64", "linux-arm64": "linux-aarch64",
};

export type AcpRegistryChoice = { entry: NativeRegistryEngine; release?: NativeStoreRelease };
export type AcpRegistryOptions = NativeEngineStoreOptions & {
  registryUrl?: string;
  /** The Node version that runs an npm package's program (Desktop: its own runtime). */
  nodeVersion?: string;
};
type Blocked = NonNullable<NativeRegistryEngine["blocked"]>;

const fields = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const hasEnvironment = (value: Record<string, unknown>) => Object.keys(fields(value.env)).length > 0;

/** The registry's agent entries; a document that is not one throws. */
export async function readAcpRegistry(fetcher: typeof fetch = fetch, url = ACP_REGISTRY_URL): Promise<unknown[]> {
  const agents = fields(await nativeStoreParts.json(fetcher, url, REGISTRY_BYTES)).agents;
  if (!Array.isArray(agents)) throw new Error("The ACP Registry answered something else");
  return agents.slice(0, 256);
}

/** Whether `actual` satisfies a plain `>=major[.minor[.patch]]` range; other ranges are left to the start check. */
export function nodeSatisfies(range: unknown, actual: string) {
  if (typeof range !== "string") return true;
  const wanted = /^\s*>=\s*v?(\d+)(?:\.(\d+))?(?:\.(\d+))?\s*$/.exec(range);
  const have = /^v?(\d+)\.(\d+)\.(\d+)/.exec(actual);
  if (!wanted || !have) return true;
  for (const index of [1, 2, 3]) {
    const difference = Number(have[index]) - Number(wanted[index] ?? 0);
    if (difference) return difference > 0;
  }
  return true;
}

/** The program an npm package's `bin` names for this CLI: a JavaScript file inside the package. */
function npmProgram(bin: unknown, names: readonly string[]) {
  const record = typeof bin === "string" ? { [names[0] ?? ""]: bin } : fields(bin);
  const named = names.map(name => record[name]).find((value): value is string => typeof value === "string");
  const values = Object.values(record).filter((value): value is string => typeof value === "string");
  const entry = named ?? (values.length === 1 ? values[0] : undefined);
  const path = entry?.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  return path && /\.(?:c|m)?js$/i.test(path) && nativeStoreParts.isStorePath(path) ? `package/${path}` : undefined;
}

async function npmChoice(engine: AcpAgentEngine, npx: Record<string, unknown>, version: string, target: NativeEngineTarget,
  options: AcpRegistryOptions): Promise<AcpRegistryChoice | Blocked> {
  const spec = typeof npx.package === "string" ? npx.package : "";
  const at = spec.lastIndexOf("@");
  const name = at > 0 ? spec.slice(0, at) : "", packageVersion = at > 0 ? spec.slice(at + 1) : "";
  // `npx` would resolve a range or a tag at run time; only an exact version can be checked first.
  if (!NPM_PACKAGE.test(name) || packageVersion !== version || hasEnvironment(npx)) return "format";
  const fetcher = options.fetch ?? fetch;
  const manifest = fields(await nativeStoreParts.json(fetcher,
    `${nativeStoreParts.npmRegistry}/${nativeStoreParts.registryPath(name)}/${version}`));
  const dist = fields(manifest.dist);
  const url = nativeStoreParts.npmTarball(name, version);
  if (manifest.name !== name || manifest.version !== version || dist.tarball !== url) return "unverified";
  // A package that needs others would need each of them verified too: Mycellios installs only one tarball.
  if (Object.keys(fields(manifest.dependencies)).length) return "format";
  const executable = npmProgram(manifest.bin, ACP_AGENT_FLAVORS[engine].executables);
  if (!executable) return "format";
  if (!nodeSatisfies(fields(manifest.engines).node, options.nodeVersion ?? process.versions.node)) return "runtime";
  const parsed = nativeStoreParts.release.safeParse({ package: name, url, integrity: dist.integrity,
    bytes: await nativeStoreParts.tarballBytes(fetcher, url), unpackedBytes: dist.unpackedSize, files: dist.fileCount, executable });
  if (!parsed.success) return "unverified";
  return {
    entry: { engine, agentId: ACP_AGENT_FLAVORS[engine].registryId, version, source: "npm", origin: name, bytes: parsed.data.bytes },
    release: { ...parsed.data, engine, version, target, runner: "node", args: ACP_AGENT_FLAVORS[engine].acpArgs },
  };
}

function binaryChoice(engine: AcpAgentEngine, binary: Record<string, unknown>, version: string,
  target: NativeEngineTarget): AcpRegistryChoice | Blocked {
  const build = fields(binary[REGISTRY_TARGETS[target]]);
  if (!Object.keys(build).length) return "platform";
  const sha256 = typeof build.sha256 === "string" && /^[a-f0-9]{64}$/i.test(build.sha256) ? build.sha256.toLowerCase() : undefined;
  if (!sha256) return "unverified";
  let url: URL;
  try { url = new URL(typeof build.archive === "string" && build.archive.length <= 500 ? build.archive : ""); }
  catch { return "format"; }
  if (url.protocol !== "https:" || url.username || url.password || hasEnvironment(build)) return "format";
  const program = (typeof build.cmd === "string" ? build.cmd : "").replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  // Windows starts only a real program without a shell, never a .cmd or .bat launcher.
  if (!nativeStoreParts.isStorePath(program) || (target.startsWith("win32") && !/\.exe$/i.test(program))) return "format";
  const path = url.pathname.toLowerCase();
  const format = /\.(?:tar\.gz|tgz)$/.test(path) ? "tar.gz" as const : /\.zip$/.test(path) ? "zip" as const
    : /\.(?:tar\.bz2|tbz2?|tar\.xz|txz|7z|dmg|pkg|msi|deb|rpm|appimage)$/.test(path) ? undefined : "raw" as const;
  if (!format || (format === "raw" && program.includes("/"))) return "format";
  return {
    entry: { engine, agentId: ACP_AGENT_FLAVORS[engine].registryId, version, source: "binary", origin: url.hostname },
    release: { kind: "binary", engine, version, target, url: url.toString(), sha256, format, executable: program,
      args: ACP_AGENT_FLAVORS[engine].acpArgs },
  };
}

/** The more useful of two reasons: one that names this PC or a format before "no hash" or "not here". */
const ORDER: Blocked[] = ["runtime", "format", "unverified", "platform"];

/**
 * What the registry offers for one ACP engine on this computer: a verified release, or the entry
 * with the reason it cannot be installed automatically. Undefined when the registry lists none.
 */
export async function acpRegistryChoice(engine: AcpAgentEngine, agents: readonly unknown[],
  options: AcpRegistryOptions = {}): Promise<AcpRegistryChoice | undefined> {
  const agentId = ACP_AGENT_FLAVORS[engine].registryId;
  const listed = agents.map(fields).find(agent => agent.id === agentId);
  const version = typeof listed?.version === "string" && listed.version.length <= 64 && VERSION.test(listed.version)
    ? listed.version : undefined;
  if (!listed || !version) return undefined;
  const target = options.target ?? nativeEngineTarget();
  const blocked = (reason: Blocked) => ({ entry: { engine, agentId, version, blocked: reason } });
  if (!target) return blocked("platform");
  const distribution = fields(listed.distribution);
  const reasons: Blocked[] = [];
  for (const kind of ["npx", "binary"] as const) {
    const source = fields(distribution[kind]);
    if (!Object.keys(source).length) continue;
    const choice = kind === "npx"
      ? await npmChoice(engine, source, version, target, options).catch((): Blocked => "unverified")
      : binaryChoice(engine, source, version, target);
    if (typeof choice !== "string") {
      const entry = NativeRegistryEngineSchema.safeParse(choice.entry);
      if (entry.success) return { entry: entry.data, release: choice.release };
      reasons.push("format");
    } else reasons.push(choice);
  }
  return blocked(ORDER.find(reason => reasons.includes(reason)) ?? "unverified");
}

/** The sentence the person sees when an ACP CLI cannot be installed by the PC itself. */
export function acpRegistryBlockedText(engine: AcpAgentEngine, reason: Blocked) {
  const name = ACP_AGENT_FLAVORS[engine].name;
  return reason === "unverified" ? `${name} cannot be installed automatically: its ACP Registry entry publishes no hash to check the download against.`
    : reason === "platform" ? `${name} cannot be installed automatically: the ACP Registry lists no version for this PC.`
      : reason === "runtime" ? `${name} cannot be installed automatically: it needs a newer Node.js than Mycellios includes.`
        : `${name} cannot be installed automatically: Mycellios cannot unpack and check its download by itself.`;
}

/**
 * The PC's view of the registry for its missing ACP CLIs: read when asked, reused for half an hour,
 * and the only source of the releases engineInstall starts.
 */
export class AcpRegistryInstalls {
  private read?: { at: number; ok: boolean; choices: Map<AcpAgentEngine, AcpRegistryChoice> };
  private loading?: Promise<void>;

  constructor(readonly root: string, private readonly options: AcpRegistryOptions & { blocklistUrl?: string } = {}) {}

  /** What the last read offers for an engine: a verified release, or the entry and why it is blocked. */
  choice(engine: AcpAgentEngine): AcpRegistryChoice | undefined {
    return this.read?.choices.get(engine);
  }

  /** Reads the registry again unless the last read is recent (or `force`); an unreachable one keeps it. */
  refresh(force = false) {
    const age = this.read ? Date.now() - this.read.at : Infinity;
    if (!force && this.read && age < (this.read.ok ? FRESH_MS : FAILED_MS)) return Promise.resolve();
    this.loading ??= (async () => {
      const choices = new Map<AcpAgentEngine, AcpRegistryChoice>();
      try {
        const agents = await readAcpRegistry(this.options.fetch, this.options.registryUrl);
        for (const engine of Object.keys(ACP_AGENT_FLAVORS) as AcpAgentEngine[]) {
          const choice = await acpRegistryChoice(engine, agents, this.options);
          if (choice) choices.set(engine, choice);
        }
        this.read = { at: Date.now(), ok: true, choices };
      } catch {
        // An unreachable registry keeps what was read before and is tried again in a few minutes.
        this.read = { at: Date.now(), ok: false, choices: this.read?.choices ?? choices };
      }
    })().finally(() => { this.loading = undefined; });
    return this.loading;
  }

  /** The registry entries of these missing engines; a first read is awaited briefly. */
  async entries(missing: readonly AcpAgentEngine[], waitMs = 1_500): Promise<NativeRegistryEngine[]> {
    if (!missing.length) return [];
    const pending = this.refresh();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([pending, new Promise(resolve => { timer = setTimeout(resolve, waitMs); })])
      .finally(() => clearTimeout(timer));
    return missing.flatMap(engine => {
      const entry = this.read?.choices.get(engine)?.entry;
      return entry ? [entry] : [];
    });
  }

  /**
   * Starts the install the owner confirmed: the registry is read again unless that read is recent,
   * and only a verified release of the version this PC reported (when one is named) is installed.
   */
  async install(engine: AcpAgentEngine, version: string | undefined, authorize: () => void) {
    if (!this.read?.ok || Date.now() - this.read.at > FAILED_MS) await this.refresh(true);
    const choice = this.read?.choices.get(engine);
    const name = ACP_AGENT_FLAVORS[engine].name;
    if (!choice) throw new NativeEngineInstallError(`The ACP Registry lists no ${name} for this PC.`);
    if (!choice.release) throw new NativeEngineInstallError(acpRegistryBlockedText(engine, choice.entry.blocked ?? "unverified"));
    if (version && version !== choice.release.version)
      throw new NativeEngineInstallError(`${name} ${version} is no longer the version the ACP Registry lists. Try again.`);
    const list = await readNativeEngineBlocklist(this.options.fetch, this.options.blocklistUrl);
    if (list) useNativeEngineBlocklist(this.root, list);
    if (nativeEngineBlocked(this.root, engine, choice.release.version, choice.release.target))
      throw new NativeEngineInstallError(`${name} ${choice.release.version} was withdrawn. Try again later.`);
    authorize();
    void installNativeEngine(this.root, engine, { ...this.options, release: choice.release })
      .then(() => forgetAcpAgentState(engine)).catch(() => undefined);
  }
}
