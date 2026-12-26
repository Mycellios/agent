import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { AdeAction, AdeResult } from "@mycellios/contracts";

// Only mount the admitted worktree and system binaries. No host home, credentials,
// network, desktop sockets, other conversations or inherited application environment.
export function launchTerminal(root: string) {
  if (process.platform !== "linux")
    throw Error("The isolated ADE terminal requires Linux with bubblewrap.");
  const child = spawn(
    "/usr/bin/bwrap",
    [
      "--unshare-all",
      "--die-with-parent",
      "--new-session",
      "--ro-bind",
      "/usr",
      "/usr",
      ...["/lib", "/lib64", "/bin"].flatMap((p) => ["--ro-bind-try", p, p]),
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      "--size",
      "134217728",
      "--tmpfs",
      "/tmp",
      "--bind",
      root,
      "/work",
      "--ro-bind",
      "/dev/null",
      "/work/.git",
      "--chdir",
      "/work",
      "--",
      "/usr/bin/prlimit",
      "--core=0",
      "--nofile=512",
      "--fsize=268435456",
      "--as=4294967296",
      "--cpu=600",
      "--",
      "/usr/bin/script",
      "-qefc",
      "/bin/sh -i",
      "/dev/null",
    ],
    {
      cwd: root,
      env: {
        HOME: "/tmp",
        PATH: "/usr/bin:/bin",
        LANG: "C.UTF-8",
        TERM: "dumb",
      },
    },
  );
  let revision = 0,
    buffer = "",
    ended = false;
  const collect = (data: string) => {
    buffer = (buffer + data).slice(-65536);
    revision++;
  };
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", collect);
  child.stdin.on("error", () => stop());
  child.once("error", () => collect("Could not start bubblewrap."));
  child.once("close", () => {
    ended = true;
  });
  function stop() {
    if (!ended) child.kill("SIGKILL");
    ended = true;
  }
  return {
    stop,
    interrupt() {
      if (ended || child.stdin.writableNeedDrain) throw Error("Terminal unavailable");
      child.stdin.write("\x03");
    },
    read(previous?: number) {
      return {
        text: previous === revision ? undefined : buffer,
        ended,
        revision,
      };
    },
    write(line: string) {
      if (ended || child.stdin.writableNeedDrain) throw Error("Terminal unavailable");
      child.stdin.write(line + "\n");
    },
  };
}
export class AdeTerminals {
  private sessions = new Map<
    string,
    {
      id: string;
      process: ReturnType<typeof launchTerminal>;
      timer: NodeJS.Timeout;
      guard: NodeJS.Timeout;
    }
  >();
  stopAll() {
    for (const key of this.sessions.keys()) this.stop(key);
  }
  stop(key: string) {
    const active = this.sessions.get(key);
    if (active) {
      clearTimeout(active.timer);
      clearInterval(active.guard);
      active.process.stop();
      this.sessions.delete(key);
    }
  }
  async handle(
    key: string,
    root: string,
    a: AdeAction,
    confirm: (detail: string) => Promise<void>,
    validate: () => Promise<void> = async () => {},
  ): Promise<AdeResult> {
    const current = this.sessions.get(key);
    if (a.kind === "resume") return { session: current?.id };
    if (a.kind === "terminal") {
      await confirm(
        "Start an isolated shell in this conversation? Commands can change files in this worktree.",
      );
      this.stop(key);
      const id = randomUUID(),
        process = launchTerminal(root);
      const timer = setTimeout(() => this.stop(key), 15 * 60_000);
      // Hidden conversations have no renderer polling. Fail closed even while detached.
      let checking = false;
      const guard = setInterval(async () => {
        if (checking) return;
        checking = true;
        try {
          await validate();
        } catch {
          if (this.sessions.get(key)?.id === id) this.stop(key);
        } finally {
          checking = false;
        }
      }, 5000);
      this.sessions.set(key, { id, process, timer, guard });
      return { session: id };
    }
    if (!current || !("session" in a) || a.session !== current.id) throw Error("Terminal session expired.");
    if (a.kind === "stop") {
      this.stop(key);
      return {};
    }
    if (a.kind === "interrupt") {
      current.process.interrupt();
      current.timer.refresh();
      return {};
    }
    if (a.kind === "input") {
      if (typeof a.line !== "string" || a.line.length > 4096 || /[\x00-\x1f]/.test(a.line))
        throw Error("Invalid terminal input");
      current.process.write(a.line);
      current.timer.refresh();
      return {};
    }
    if (a.kind !== "poll") throw Error("Invalid terminal action");
    const data = current.process.read(a.revision);
    if (data.ended) this.stop(key);
    return data;
  }
}
