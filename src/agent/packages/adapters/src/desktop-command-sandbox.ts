import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import {
  BUBBLEWRAP_PATHS,
  type CommandSandboxMode,
  type CommandSandboxNetwork,
  type CommandSandboxSettings,
  effectiveSandboxNetwork,
  planCommandSandbox,
  SANDBOX_EXEC_PATH,
} from "./command-sandbox.js";
import { LowIntegrityLabelStore } from "./command-sandbox-win32.js";

/** How Desktop starts one command under the owner's sandbox choice. */
export interface SandboxLaunch {
  mode: CommandSandboxMode | "unavailable";
  argv: string[];
  env: Record<string, string>;
  lowIntegrity: boolean;
  notice?: string;
}

export type SandboxPreparation = { launch: SandboxLaunch } | { refused: string };

export interface SandboxProbes {
  sandboxExec(): Promise<string | undefined>;
  bubblewrap(): Promise<string | undefined>;
}

let bubblewrapProbe: Promise<string | undefined> | undefined;
/**
 * bubblewrap may be installed yet unable to create user namespaces (distribution policy,
 * containers). Probe once per process with the same namespaces a command uses.
 */
function probeBubblewrap() {
  bubblewrapProbe ??= (async () => {
    for (const candidate of BUBBLEWRAP_PATHS) {
      if (!existsSync(candidate)) continue;
      const usable = await new Promise<boolean>((resolve) => {
        execFile(
          candidate,
          ["--die-with-parent", "--unshare-pid", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--", "/bin/true"],
          { timeout: 5_000, windowsHide: true },
          (error) => resolve(!error),
        );
      });
      if (usable) return candidate;
    }
    return undefined;
  })();
  return bubblewrapProbe;
}

export const defaultSandboxProbes: SandboxProbes = {
  sandboxExec: async () => (existsSync(SANDBOX_EXEC_PATH) ? SANDBOX_EXEC_PATH : undefined),
  bubblewrap: probeBubblewrap,
};

const labelStores = new Map<string, LowIntegrityLabelStore>();
export function lowIntegrityLabels(root: string) {
  const file = path.join(root, "command-sandbox", "labeled-folders.json");
  let store = labelStores.get(file);
  if (!store) {
    store = new LowIntegrityLabelStore(file);
    labelStores.set(file, store);
  }
  return store;
}

async function realFolder(folder: string) {
  try {
    return await realpath(folder);
  } catch {
    return undefined;
  }
}

/**
 * Resolves the folders, tools and Windows labels for one sandboxed command. Disabled settings
 * return undefined, so the command keeps today's behavior exactly.
 */
export async function prepareSandboxedCommand(input: {
  settings: CommandSandboxSettings | undefined;
  /** Desktop data root that holds the sandbox's private temporary and cache folders. */
  root: string;
  /** The Mico's workspace (its computer home). */
  home: string;
  argv: readonly string[];
  cwd: string;
  /** Folders the owner granted (the linked project, a group's shared folder). */
  writableRoots: readonly string[];
  network?: CommandSandboxNetwork;
  platform?: NodeJS.Platform;
  probes?: SandboxProbes;
  labels?: Pick<LowIntegrityLabelStore, "ensure">;
  osHome?: string;
}): Promise<SandboxPreparation | undefined> {
  if (!input.settings?.enabled) return undefined;
  const platform = input.platform ?? process.platform;
  const probes = input.probes ?? defaultSandboxProbes;
  const key = createHash("sha256").update(path.resolve(input.home)).digest("hex").slice(0, 32);
  const tempDir = path.join(input.root, "command-sandbox", "tmp", key);
  const cacheDir = path.join(input.root, "command-sandbox", "cache", key);
  await mkdir(tempDir, { recursive: true });
  if (platform === "win32") await mkdir(cacheDir, { recursive: true });
  const roots = [input.home, ...input.writableRoots];
  if (platform !== "win32") roots.push(tmpdir());
  const resolved = (await Promise.all(roots.map(realFolder))).filter((root): root is string => Boolean(root));
  const osHome = (await realFolder(input.osHome ?? homedir())) ?? input.osHome ?? homedir();
  const plan = planCommandSandbox({
    platform,
    argv: input.argv,
    cwd: (await realFolder(input.cwd)) ?? input.cwd,
    writableRoots: resolved,
    osHome,
    tempDir: (await realFolder(tempDir)) ?? tempDir,
    ...(platform === "win32" ? { cacheDir: (await realFolder(cacheDir)) ?? cacheDir } : {}),
    network: effectiveSandboxNetwork(input.settings, input.network),
    tools: {
      ...(platform === "darwin" ? { sandboxExec: await probes.sandboxExec() } : {}),
      ...(platform === "linux" ? { bubblewrap: await probes.bubblewrap() } : {}),
    },
  });
  if (plan.mode === "refused") return { refused: plan.message };
  if (plan.mode === "unavailable") {
    return { launch: { mode: plan.mode, argv: plan.argv, env: plan.env, lowIntegrity: false, notice: plan.notice } };
  }
  let argv = plan.argv;
  if (plan.mode === "bubblewrap") {
    // bubblewrap refuses to bind a missing source; drop cache folders that do not exist yet.
    // Only the sandbox options before "--" are inspected; the command's own words never are.
    const separator = plan.argv.indexOf("--");
    argv = [];
    for (let index = 0; index < separator; index++) {
      const part = plan.argv[index]!;
      if (part === "--bind" && !existsSync(plan.argv[index + 1]!)) {
        index += 2;
        continue;
      }
      argv.push(part);
    }
    argv.push(...plan.argv.slice(separator));
  }
  if (plan.mode === "windows-low-integrity")
    await (input.labels ?? lowIntegrityLabels(input.root)).ensure(plan.labelRoots);
  return {
    launch: {
      mode: plan.mode,
      argv,
      env: plan.env,
      lowIntegrity: plan.mode === "windows-low-integrity",
      ...(plan.notice ? { notice: plan.notice } : {}),
    },
  };
}
