import type { NativeScreenInput, NativeScreenRequest, NativeScreenResult } from "@mycellios/contracts";

const IDLE_MS = 12_000;
const SESSION_MS = 10 * 60_000;
const FRAME_INTERVAL_MS = 700;
const INPUT_INTERVAL_MS = 40;

type Source = {
  capture(): Promise<Pick<NativeScreenResult, "jpeg" | "cursor">>;
  input(event: NativeScreenInput): boolean;
};
type Viewer = {
  botId: string;
  id: string;
  life: AbortController;
  idle?: ReturnType<typeof setTimeout>;
  deadline: ReturnType<typeof setTimeout>;
  source?: Source;
  prompt?: AbortController;
  control: boolean;
  capturing: boolean;
  lastFrame: number;
  lastGoodFrame?: number;
  blankFrames: number;
  lastInput: number;
  lastPrompt: number;
};

/** One locally approved viewer for this PC, even if it is connected to several Spaces. */
export class NativeScreenSession {
  private viewer?: Viewer;
  private lastOpenPrompt = 0;

  constructor(private readonly options: {
    available(): boolean;
    interactive?(): boolean;
    source(): Source;
    approve(mode: "view" | "control", signal: AbortSignal): Promise<boolean>;
    /** Install the host-side emergency stop before the first frame can leave the PC. */
    start(): boolean;
    end(): void;
  }) {}

  controlling() { return this.viewer?.control === true; }

  stop() {
    const viewer = this.viewer;
    if (!viewer) return;
    this.viewer = undefined;
    clearTimeout(viewer.idle);
    clearTimeout(viewer.deadline);
    viewer.life.abort();
    this.options.end();
  }

  private keepAlive(viewer: Viewer) {
    clearTimeout(viewer.idle);
    viewer.idle = setTimeout(() => this.stop(), IDLE_MS);
  }

  async handle(botId: string, request: NativeScreenRequest, signal: AbortSignal, busy: () => boolean): Promise<NativeScreenResult> {
    if (!this.options.available()) return { state: "unsupported" };
    if (this.options.interactive?.() === false) {
      this.stop();
      return { state: "no-picture" };
    }
    if (request.action === "status") return { state: "available" };
    if (signal.aborted) return { state: "closed" };
    if (request.action === "open") {
      if (this.viewer || Date.now() - this.lastOpenPrompt < 2_000) return { state: "busy" };
      this.lastOpenPrompt = Date.now();
      const viewer: Viewer = {
        botId, id: request.sessionId, life: new AbortController(), control: false,
        deadline: setTimeout(() => this.stop(), SESSION_MS), capturing: false,
        lastFrame: 0, blankFrames: 0, lastInput: 0, lastPrompt: 0,
      };
      this.viewer = viewer;
      try {
        const approvalSignal = AbortSignal.any([signal, viewer.life.signal, AbortSignal.timeout(30_000)]);
        const approved = await this.options.approve("view", approvalSignal);
        if (!approved || approvalSignal.aborted || this.viewer !== viewer) return { state: "denied" };
        if (!this.options.start()) return { state: "unavailable" };
        viewer.source = this.options.source();
        this.keepAlive(viewer);
        return { state: "viewing" };
      } finally {
        if (!viewer.source && this.viewer === viewer) this.stop();
      }
    }
    const viewer = this.viewer;
    if (!viewer || viewer.botId !== botId || viewer.id !== request.sessionId) return { state: "closed" };
    if (request.action === "close") {
      this.stop();
      return { state: "closed" };
    }
    const source = viewer.source;
    if (!source) return { state: "busy" };
    const state = () => viewer.control ? "controlling" as const : "viewing" as const;
    if (request.action === "release") {
      viewer.prompt?.abort();
      viewer.control = false;
      return { state: "viewing" };
    }
    if (request.action === "control") {
      if (viewer.control) return { state: "controlling" };
      if (busy() || viewer.prompt || viewer.lastGoodFrame === undefined || viewer.blankFrames ||
          Date.now() - viewer.lastGoodFrame > 5_000 ||
          Date.now() - viewer.lastPrompt < 2_000) return { state: "busy" };
      viewer.lastPrompt = Date.now();
      const prompt = new AbortController();
      viewer.prompt = prompt;
      const approvalSignal = AbortSignal.any([signal, viewer.life.signal, prompt.signal, AbortSignal.timeout(30_000)]);
      try {
        const approved = await this.options.approve("control", approvalSignal);
        if (!approved || approvalSignal.aborted || this.viewer !== viewer) return { state: "denied" };
        if (busy()) return { state: "busy" };
        viewer.control = true;
        return { state: "controlling" };
      } finally {
        viewer.prompt = undefined;
      }
    }
    if (request.action === "input") {
      if (!viewer.control) return { state: "viewing" };
      if (viewer.lastGoodFrame === undefined || Date.now() - viewer.lastGoodFrame > 5_000 || viewer.blankFrames) {
        return { state: "no-picture" };
      }
      if (busy() || Date.now() - viewer.lastInput < INPUT_INTERVAL_MS) return { state: "busy" };
      viewer.lastInput = Date.now();
      return { state: source.input(request.input) ? "controlling" : "unavailable" };
    }
    this.keepAlive(viewer);
    // Capture pauses during the local control prompt. Concurrent polls cannot start extra captures.
    if (viewer.prompt || viewer.capturing || Date.now() - viewer.lastFrame < FRAME_INTERVAL_MS) return { state: state() };
    viewer.lastFrame = Date.now();
    viewer.capturing = true;
    try {
      const frame = await source.capture();
      if (this.viewer !== viewer || signal.aborted) return { state: "closed" };
      if (viewer.prompt) return { state: state() };
      if (frame.jpeg) {
        viewer.lastGoodFrame = Date.now();
        viewer.blankFrames = 0;
        return { state: state(), ...frame };
      }
      if (++viewer.blankFrames < 3) return { state: state() };
      this.stop();
      return { state: "no-picture" };
    } catch {
      if (this.viewer === viewer) this.stop();
      return { state: "unavailable" };
    } finally {
      viewer.capturing = false;
    }
  }
}
