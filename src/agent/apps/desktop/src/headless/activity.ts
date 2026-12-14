import type { AgentRuntime } from "@mycellios/adapter-kit";

/**
 * What the headless server reports so a host updater can tell when a restart is safe
 * (specs/headless-server-auto-update/spec.md). Only counts and timestamps: no run, Mico or
 * conversation identifiers.
 */
export interface ActivitySnapshot {
  /** Agent runs currently streaming through this server. */
  activeRuns: number;
  /** Increases every time a run starts or finishes, so an updater can detect activity between two reads. */
  generation: number;
  /** ISO time since which no run has been active, or null while one is. */
  idleSince: string | null;
  safeToRestart: boolean;
}

export interface ActivityTracker {
  snapshot(): ActivitySnapshot;
  /** Marks a run as started; call the returned function once when it ends. */
  begin(): () => void;
  /** Wraps a runtime so every `run()` stream is counted from its first read until it ends or is abandoned. */
  track(runtime: AgentRuntime): AgentRuntime;
}

export function createActivityTracker(options: { now?: () => number; onChange?: () => void } = {}): ActivityTracker {
  const now = options.now ?? Date.now;
  let active = 0;
  let generation = 0;
  let idleSince: number | null = now();

  const begin = () => {
    active += 1;
    generation += 1;
    idleSince = null;
    options.onChange?.();
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      active -= 1;
      generation += 1;
      if (active === 0) idleSince = now();
      options.onChange?.();
    };
  };

  async function* counted<T>(stream: AsyncIterable<T>): AsyncGenerator<T> {
    const end = begin();
    try {
      yield* stream;
    } finally {
      end();
    }
  }

  return {
    snapshot: () => ({
      activeRuns: active,
      generation,
      idleSince: idleSince === null ? null : new Date(idleSince).toISOString(),
      safeToRestart: active === 0,
    }),
    begin,
    track: (runtime) =>
      new Proxy(runtime, {
        get(target, property) {
          if (property === "run") {
            return (...args: Parameters<AgentRuntime["run"]>) => counted(target.run(...args));
          }
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
  };
}
