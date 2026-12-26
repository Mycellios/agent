import type { AdapterContext } from "@mycellios/adapter-kit";
import { SandboxUnavailableError } from "@mycellios/adapter-kit";
import { getLogger } from "@mycellios/logging";
import { withAbort } from "./web-ssrf.js";

// Allow one complete five-minute provider wait or transfer, plus its setup overhead.
// Even an endless source of small successful writes must eventually give up the worker.
const IDLE_MS = 6 * 60_000;
const MAX_STARTUP_MS = 30 * 60_000;
type Phase = "probe" | "hydrate" | "provision" | "prepare" | "restore" | "layout";

/** Covers external startup work only. The caller still owns the fenced DB transition and rollback. */
export class ComputerStartup {
  private readonly deadline = new AbortController();
  private readonly started = performance.now();
  private lastProgress = this.started;
  private lastReport = this.started;
  private phase?: Phase;
  private readonly milestones = new Set<string>();
  private downloaded = 0;
  private files = 0;
  private bytes = 0;
  private timer?: NodeJS.Timeout;
  readonly context: AdapterContext;

  constructor(context: AdapterContext) {
    this.context = {
      ...context,
      signal: AbortSignal.any([context.signal, this.deadline.signal]),
      onComputerStartupProgress: (event) => {
        if (this.context.signal.aborted || !this.phase) return;
        this.check();
        if (event.step === "restore") {
          if (this.phase !== "restore" || event.files <= this.files || event.bytes < this.bytes)
            return;
          this.files = event.files;
          this.bytes = event.bytes;
        } else if (event.step === "hydrate") {
          if (event.bytes <= this.downloaded) return;
          this.downloaded = event.bytes;
        } else {
          if (this.milestones.has(event.step)) return;
          this.milestones.add(event.step);
        }
        this.progress();
        if (this.lastProgress - this.lastReport >= 30_000) this.report("progress");
      },
    };
  }

  enter(phase: Phase) {
    this.check();
    this.phase = phase;
    this.progress();
    this.report("start");
  }

  /** An uncooperative provider may finish after cancellation. Never advance to another stage. */
  async wait<T>(work: Promise<T>) {
    const result = await withAbort(Promise.resolve(work), this.context.signal);
    this.check();
    return result;
  }

  private progress() {
    this.lastProgress = performance.now();
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () => this.expire(),
      Math.ceil(Math.min(IDLE_MS, this.started + MAX_STARTUP_MS - this.lastProgress)),
    );
  }

  private check() {
    const now = performance.now();
    if (now - this.lastProgress >= IDLE_MS || now - this.started >= MAX_STARTUP_MS) this.expire();
    this.context.signal.throwIfAborted();
  }

  private expire() {
    if (this.context.signal.aborted) return;
    const reason = performance.now() - this.started >= MAX_STARTUP_MS ? "deadline" : "inactive";
    this.report(reason);
    this.deadline.abort(
      new SandboxUnavailableError({
        cause: new Error(`Computer startup ${reason} during ${this.phase}`),
      }),
    );
  }

  private report(outcome: string) {
    this.lastReport = performance.now();
    getLogger().info("sandbox.startup", {
      provider: "boat",
      phase: this.phase,
      outcome,
      files: this.files,
      bytes: this.bytes,
      downloadedBytes: this.downloaded,
      durationMs: Math.round(this.lastReport - this.started),
    });
  }

  dispose() {
    clearTimeout(this.timer);
    this.phase = undefined;
  }
}
