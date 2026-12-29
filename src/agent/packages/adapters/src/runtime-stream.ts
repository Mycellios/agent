import type { AgentRuntimeEvent } from "@mycellios/adapter-kit";
import { runStalledError } from "@mycellios/core";

/** How long a turn may send nothing before the host ends it as stalled. */
export const RUN_STALL_MS = 15 * 60_000;
/** The same inside one tool call, a background wait or a helper's work, which can take longer. */
export const RUN_STALL_IN_TOOL_MS = 60 * 60_000;
/** A persistent Codex turn can take 24 hours. Allow an hour for its final response. */
export const CODEX_PERSISTENT_STALL_MS = 25 * 60 * 60_000;
/** How often a silent turn's limit is looked at again: a pause or a helper can change it. */
const STALL_RECHECK_MS = 30_000;

/** The host ended a turn that sent nothing for too long; steps before it may have run. */
export class RunStalledError extends Error {
  constructor(readonly limitMs: number) {
    super(runStalledError(limitMs / 60_000));
    this.name = "RunStalledError";
  }
}

export interface RuntimeStallWatch {
  /**
   * How long the runtime may stay silent after `last` (undefined before its first event); null
   * waits without a limit (a pause, or a turn waiting for its PC). Asked again while it waits.
   */
  limitMs(last: AgentRuntimeEvent | undefined): number | null;
  /** Tests only: how often the limit is looked at again. */
  recheckMs?: number;
  /** Tests only. */
  now?: () => number;
}

const TICK = Symbol("tick");

/** The next event, or the limit that ran out first. */
async function nextWithinLimit(
  pending: Promise<IteratorResult<AgentRuntimeEvent>>,
  watch: RuntimeStallWatch,
  last: AgentRuntimeEvent | undefined,
): Promise<IteratorResult<AgentRuntimeEvent> | { stalledAfter: number }> {
  const now = watch.now ?? Date.now;
  const since = now();
  const recheck = watch.recheckMs ?? STALL_RECHECK_MS;
  while (true) {
    const limit = watch.limitMs(last);
    const left = limit === null ? recheck : since + limit - now();
    if (left <= 0) return { stalledAfter: limit! };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = new Promise<typeof TICK>((resolve) => { timer = setTimeout(() => resolve(TICK), Math.min(left, recheck)); });
    try {
      const result = await Promise.race([pending, tick]);
      if (result !== TICK) return result;
    } finally {
      clearTimeout(timer);
    }
  }
}

/**
 * Cancel executor tool work before closing an interrupted runtime's iterator. With a stall
 * watch, a runtime that sends nothing within its limit ends with RunStalledError.
 */
export async function* withRuntimeCleanup(
  events: AsyncIterable<AgentRuntimeEvent>,
  controller: AbortController,
  stall?: RuntimeStallWatch,
): AsyncIterable<AgentRuntimeEvent> {
  const iterator = events[Symbol.asyncIterator]();
  let complete = false;
  let stalled = false;
  let last: AgentRuntimeEvent | undefined;
  try {
    while (true) {
      const pending = iterator.next();
      const next = stall ? await nextWithinLimit(pending, stall, last) : await pending;
      if ("stalledAfter" in next) {
        stalled = true;
        pending.catch(() => undefined);
        throw new RunStalledError(next.stalledAfter);
      }
      if (next.done) {
        complete = true;
        return;
      }
      last = next.value;
      yield next.value;
    }
  } finally {
    if (!complete) {
      // for-await's implicit return() would otherwise run before the executor's
      // finally, potentially waiting on a tool whose signal is still live.
      controller.abort();
      // A stalled runtime may never reach its next yield, so its return() could wait forever.
      if (stalled) void Promise.resolve(iterator.return?.()).catch(() => undefined);
      else await iterator.return?.();
    }
  }
}
