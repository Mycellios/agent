import { existsSync, readFileSync, statSync } from "node:fs";
import { delimiter, extname, isAbsolute, join, relative, resolve } from "node:path";
import { ACP_AGENT_REGISTRY_IDS, type AcpAgentEngine, isAcpAgentEngine } from "@mycellios/contracts";
import type { NativeCommand } from "./native-agent-process.js";
import { nativeCommandAvailable } from "./native-agent-process.js";

/**
 * What Mycellios knows about one coding CLI that speaks ACP (specs/native-engines/spec.md
 * phase 5): how to find it, which arguments start its protocol server and how the person signs
 * it in. Everything else runs through the shared ACP client in native-agent-runtime.ts, with the
 * file-system and terminal client capabilities off, so the CLI acts only through the Mico's tools.
 */
export type AcpAgentFlavor = {
  id: AcpAgentEngine;
  /** Product name shown in the picker and in errors. */
  name: string;
  /** Program names looked up on PATH and in ~/.local/bin (`.exe` on Windows). */
  executables: readonly string[];
  /** Arguments that start the CLI's ACP server over stdio. */
  acpArgs: readonly string[];
  /**
   * The npm package a global `npm i -g` installs on Windows. npm's `.cmd` shim cannot run without a
   * shell, so Mycellios runs the package's own `bin` script with Node, as for Codex and Claude Code.
   */
  npmPackage?: string;
  /** How the person signs the CLI in on that PC; the CLI keeps its own credentials. */
  signInHint: string;
  /**
   * Arguments of the CLI's own interactive sign-in, run in a visible terminal on the PC when the
   * CLI advertises no ACP sign-in method that Mycellios can start.
   */
  signInArgs: readonly string[];
  /** The ACP Registry entry whose distribution installs this CLI into the PC's store (phase 5). */
  registryId: string;
};

export const ACP_AGENT_FLAVORS: Readonly<Record<AcpAgentEngine, AcpAgentFlavor>> = {
  gemini: {
    id: "gemini",
    name: "Gemini CLI",
    executables: ["gemini"],
    acpArgs: ["--acp"],
    npmPackage: "@google/gemini-cli",
    signInHint:
      "Gemini CLI is not signed in on this computer. Open a terminal there, run `gemini` and choose how to sign in, then send the message again.",
    signInArgs: [],
    registryId: ACP_AGENT_REGISTRY_IDS.gemini,
  },
  cursor: {
    id: "cursor",
    name: "Cursor",
    executables: ["cursor-agent"],
    acpArgs: ["acp"],
    signInHint:
      "Cursor is not signed in on this computer. Open a terminal there, run `cursor-agent login`, then send the message again.",
    signInArgs: ["login"],
    registryId: ACP_AGENT_REGISTRY_IDS.cursor,
  },
  kimi: {
    id: "kimi",
    name: "Kimi Code",
    executables: ["kimi"],
    acpArgs: ["acp"],
    npmPackage: "@moonshot-ai/kimi-code",
    signInHint:
      "Kimi Code is not signed in on this computer. Open a terminal there, run `kimi` and sign in with /login, then send the message again.",
    signInArgs: [],
    registryId: ACP_AGENT_REGISTRY_IDS.kimi,
  },
};

export function acpAgentFlavor(engine: string): AcpAgentFlavor | undefined {
  return isAcpAgentEngine(engine) ? ACP_AGENT_FLAVORS[engine] : undefined;
}

/** The command without the arguments that start its ACP server: what `--version` and a sign-in run. */
export function acpAgentBaseCommand(engine: AcpAgentEngine, command: NativeCommand): NativeCommand {
  const acpArgs = ACP_AGENT_FLAVORS[engine].acpArgs;
  const args = [...(command.args ?? [])];
  const tail = args.slice(args.length - acpArgs.length);
  return acpArgs.length && tail.length === acpArgs.length && tail.every((arg, index) => arg === acpArgs[index])
    ? { command: command.command, args: args.slice(0, args.length - acpArgs.length) }
    : { command: command.command, args };
}

/** The same sentence nativeAgentProtocolError gives for any CLI that reports a missing sign-in. */
const GENERIC_SIGN_IN =
  "The native agent needs you to sign in again. Check its account connection.";

/** Whether an ACP error is the CLI's "Authentication required" answer. */
export function isAcpSignInRequired(error: unknown) {
  return error instanceof Error && error.message === GENERIC_SIGN_IN;
}

export function isNativeSignInRefusal(error: unknown): error is Error {
  return error instanceof Error && (error.message === GENERIC_SIGN_IN ||
    Object.values(ACP_AGENT_FLAVORS).some(({ signInHint }) => error.message === signInHint));
}

/**
 * A run error with the CLI's own sign-in step instead of the generic one. ACP agents answer
 * `session/new` or `session/prompt` with "Authentication required" (-32000) when nobody signed in.
 */
export function acpAgentRunError(engine: string, error: unknown): Error {
  const flavor = acpAgentFlavor(engine);
  const value = error instanceof Error ? error : new Error("Native agent failed");
  return flavor && value.message === GENERIC_SIGN_IN ? new Error(flavor.signInHint) : value;
}

/**
 * The CLI on this host's PATH (and the login shell's on macOS and Linux, through `env`), or its
 * global npm install on Windows. Returns the command with its ACP arguments, or null.
 */
export function findAcpAgentCommand(
  engine: AcpAgentEngine,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  nodeExecutable = process.execPath,
): NativeCommand | null {
  const flavor = ACP_AGENT_FLAVORS[engine];
  const args = [...flavor.acpArgs];
  const paths = (env.PATH ?? env.Path ?? "")
    .split(platform === "win32" ? ";" : delimiter)
    .filter(isAbsolute);
  const home = env.USERPROFILE ?? env.HOME;
  if (home) paths.push(join(home, ".local", "bin"));
  for (const dir of paths) {
    for (const name of flavor.executables) {
      const command = { command: join(dir, platform === "win32" ? `${name}.exe` : name), args };
      if (nativeCommandAvailable(command)) return command;
    }
  }
  if (platform === "win32" && env.APPDATA && flavor.npmPackage) {
    const script = npmBinScript(
      join(env.APPDATA, "npm", "node_modules", ...flavor.npmPackage.split("/")),
      flavor.executables,
    );
    if (script) return { command: nodeExecutable, args: [script, ...args] };
  }
  return null;
}

/** The package's own `bin` script, only when it is a JavaScript file inside that package. */
export function npmBinScript(packageDir: string, names: readonly string[]): string | null {
  let manifest: unknown;
  try {
    const file = join(packageDir, "package.json");
    if (statSync(file).size > 256 * 1024) return null;
    manifest = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  const bin =
    manifest && typeof manifest === "object" ? (manifest as { bin?: unknown }).bin : undefined;
  const entries =
    typeof bin === "string"
      ? [bin]
      : bin && typeof bin === "object"
        ? (() => {
            const record = bin as Record<string, unknown>;
            const named = names
              .map((name) => record[name])
              .filter((value): value is string => typeof value === "string");
            const all = Object.values(record).filter(
              (value): value is string => typeof value === "string",
            );
            return named.length ? named : all.length === 1 ? all : [];
          })()
        : [];
  for (const entry of entries) {
    const file = resolve(packageDir, entry);
    const inside = relative(packageDir, file);
    if (!inside || inside.startsWith("..") || isAbsolute(inside)) continue;
    if (![".js", ".mjs", ".cjs"].includes(extname(file).toLowerCase())) continue;
    if (existsSync(file)) return file;
  }
  return null;
}
