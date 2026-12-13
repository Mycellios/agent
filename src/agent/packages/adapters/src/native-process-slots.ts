import { freemem } from "node:os";
import { getLogger } from "@mycellios/logging";

/** How many native CLI processes one PC runs for turns at once (specs/native-engines/spec.md phase 4). */
export const NATIVE_PROCESS_LIMIT = 6;

/** The status a native turn shows while every slot on its PC is taken. */
export function nativeProcessWaitText(limit: number) {
  const running = limit === 1 ? "1 agent engine turn is" : `${limit} agent engine turns are`;
  return `Waiting for this PC: ${running} already running on it. This one starts when one finishes.`;
}

/** The status a native turn shows while the PC is short of free memory. */
export function nativeProcessMemoryWaitText() {
  return "Waiting for this PC: it is low on free memory. This turn starts when another one finishes or memory frees up.";
}

/** Whether a status line is a native turn waiting for its PC's slots or memory: not a stall. */
export function isNativeProcessWaitText(text: string): boolean {
  return text === nativeProcessMemoryWaitText() ||
    /^Waiting for this PC: (?:1 agent engine turn is|\d+ agent engine turns are) already running on it\. This one starts when one finishes\.$/.test(text);
}

export type NativeProcessWaitReason = "slots" | "memory";

/**
 * Free memory a new CLI process needs while others run (specs/capacity-and-idle-compaction).
 * A turn above it waits instead of pushing the PC into swapping or an out-of-memory kill.
 */
export interface NativeProcessMemoryGuard {
  minAvailableBytes: number;
  availableBytes: () => number;
  /** How often a waiting turn rechecks memory when a slot is free. */
  pollMs?: number;
}

/** One agent engine CLI with its MCP bridge typically needs a few hundred MB. */
export const DEFAULT_NATIVE_MIN_FREE_MB = 1024;

/**
 * MYCELLIOS_NATIVE_MIN_FREE_MB (0 turns it off). Off by default on macOS: os.freemem() there
 * counts only completely free pages, not the cache the system reclaims on demand, so a healthy
 * Mac often reports a few hundred MB. Windows (available physical memory) and Linux
 * (MemAvailable) report reclaimable memory, so the default applies there.
 */
export function nativeProcessMemoryGuard(
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
  availableBytes: () => number = freemem,
): NativeProcessMemoryGuard | undefined {
  const raw = env.MYCELLIOS_NATIVE_MIN_FREE_MB?.trim();
  const configured = raw ? Number(raw) : Number.NaN;
  const megabytes = Number.isFinite(configured) && configured >= 0
    ? configured
    : platform === "darwin" ? 0 : DEFAULT_NATIVE_MIN_FREE_MB;
  if (megabytes <= 0) return undefined;
  return { minAvailableBytes: Math.round(megabytes * 1024 * 1024), availableBytes };
}

type Waiter = { grant: () => void };

/**
 * Bounds the CLI processes that native turns run at once on one computer. A turn above the bound
 * waits for a slot, first come first served, instead of failing; a turn stopped while it waits
 * leaves the line without taking one. Each slot is released once, when its turn ends.
 *
 * With a memory guard, a free slot is also held while free memory is below its floor and other
 * turns still run. With nothing running a turn always starts, so the PC never waits on memory
 * that only its own finished turns could free.
 */
export class NativeProcessSlots {
  private running = 0;
  private readonly waiting: Waiter[] = [];
  private poll: ReturnType<typeof setTimeout> | undefined;
  private memoryHoldSince: number | undefined;

  constructor(
    readonly limit = NATIVE_PROCESS_LIMIT,
    private readonly memory?: NativeProcessMemoryGuard,
  ) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Invalid native process limit");
    if (memory && !(memory.minAvailableBytes > 0)) throw new Error("Invalid native process memory floor");
  }

  /** Turns holding a slot and turns waiting for one. */
  get state() {
    return { running: this.running, waiting: this.waiting.length };
  }

  tryAcquire(): (() => void) | undefined {
    if (this.running >= this.limit || this.waiting.length) return;
    this.running++;
    return this.release();
  }

  /**
   * Resolves with the release for a free slot. `onWait` runs once when the turn has to wait, with
   * why. Rejects without a slot when the signal aborts first.
   */
  async acquire(signal: AbortSignal, onWait?: (reason: NativeProcessWaitReason) => void): Promise<() => void> {
    signal.throwIfAborted();
    const blocked = this.blocked();
    if (!blocked && !this.waiting.length) {
      this.running += 1;
      return this.release();
    }
    const reason = blocked ?? "slots";
    onWait?.(reason);
    await new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        grant: () => {
          signal.removeEventListener("abort", aborted);
          resolve();
        },
      };
      const aborted = () => {
        signal.removeEventListener("abort", aborted);
        const index = this.waiting.indexOf(waiter);
        if (index >= 0) this.waiting.splice(index, 1);
        if (!this.waiting.length) this.stopPolling();
        reject(
          signal.reason instanceof Error
            ? signal.reason
            : new Error("The turn stopped while it waited"),
        );
      };
      this.waiting.push(waiter);
      if (reason === "memory") this.noteMemoryHold();
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) aborted();
      else this.schedulePoll();
    });
    return this.release();
  }

  /** Why a new turn cannot start now, if it cannot. */
  private blocked(): NativeProcessWaitReason | undefined {
    if (this.running >= this.limit) return "slots";
    if (this.running > 0 && this.memory && this.memory.availableBytes() < this.memory.minAvailableBytes) return "memory";
    return undefined;
  }

  /** Hands free slots to the turns in line, in order, while memory allows. */
  private pump() {
    while (this.waiting.length && !this.blocked()) {
      const next = this.waiting.shift()!;
      this.running += 1;
      next.grant();
    }
    if (!this.waiting.length) {
      this.stopPolling();
      this.noteMemoryResumed();
    } else if (this.blocked() === "memory") {
      this.noteMemoryHold();
      this.schedulePoll();
    }
  }

  /** Memory frees without any turn finishing (another app closes): recheck while a slot is free. */
  private schedulePoll() {
    if (!this.memory || this.poll || !this.waiting.length || this.running >= this.limit) return;
    this.poll = setTimeout(() => {
      this.poll = undefined;
      this.pump();
    }, this.memory.pollMs ?? 1_000);
    this.poll.unref?.();
  }

  private stopPolling() {
    if (this.poll) clearTimeout(this.poll);
    this.poll = undefined;
  }

  private noteMemoryHold() {
    if (this.memoryHoldSince !== undefined || !this.memory) return;
    this.memoryHoldSince = Date.now();
    getLogger().info("native.process_memory_wait", {
      "native.running": this.running,
      "native.waiting": this.waiting.length,
      "memory.available_bytes": this.memory.availableBytes(),
      "memory.reserve_bytes": this.memory.minAvailableBytes,
    });
  }

  private noteMemoryResumed() {
    if (this.memoryHoldSince === undefined) return;
    getLogger().info("native.process_memory_resumed", {
      "native.memory_wait_ms": Math.max(0, Date.now() - this.memoryHoldSince),
      "native.running": this.running,
    });
    this.memoryHoldSince = undefined;
  }

  private release() {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.running -= 1;
      // The freed slot goes to the next turn in line, so nobody can overtake it.
      this.pump();
    };
  }
}
