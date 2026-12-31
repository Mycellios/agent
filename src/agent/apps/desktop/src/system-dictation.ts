import type {
  LocalDictationOptions,
  LocalVoiceStatus,
  SystemDictationState,
} from "@mycellios/contracts";
import {
  canAutomaticallyUseCohere,
  DEFAULT_SYSTEM_DICTATION_SHORTCUT,
  validSystemDictationShortcut,
} from "../../../packages/contracts/src/desktop.js";
import {
  cleanSamples,
  joinPieces,
  LOCAL_TRANSCRIPTION_RATE,
  transcriptionPieces,
} from "../../../packages/core/src/local-transcription.js";
import type { DictationKeyboard } from "./system-dictation-keyboard.js";

/**
 * Dictation into whichever app is in front: hold the shortcut and talk, or tap it to start and
 * tap it again to finish. The words are transcribed by this PC's own model and pasted at the
 * cursor. Audio and text are never stored, logged or sent anywhere.
 */

/** A press shorter than this is a tap: recording goes on until the next one. */
const TAP_MS = 350;
const POLL_MS = 30;
/** Without release detection, presses closer than this are the keyboard repeating. */
const REPEAT_MS = 700;
const MAX_RECORDING_MS = 5 * 60_000;
const NOTICE_MS = 3_500;
/** Time for the target app to read the clipboard before the previous content returns. */
const RESTORE_MS = 500;
const CAPTURE_MS = 15_000;

/** Asks a page of this app whether its focused element takes any text (a date or a number does not). */
export const EDITABLE_FIELD = `(() => {
  let field = document.activeElement;
  while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement;
  if (!field) return false;
  if (field.isContentEditable) return true;
  if (field.readOnly || field.disabled) return false;
  return field.tagName === "TEXTAREA" || (field.tagName === "INPUT" &&
    ["text", "search", "url", "tel", "email", "password"].includes(field.type));
})()`;

export type DictationNotice =
  | "no-speech"
  | "copied"
  | "no-model"
  | "microphone"
  | "failed"
  | "busy";
export type DictationView =
  | { phase: "listening"; shortcut: string; held: boolean }
  | { phase: "transcribing" }
  | { phase: "notice"; notice: DictationNotice };

export type SystemDictationPorts = {
  platform: string;
  read: () => Promise<string | null>;
  write: (raw: string) => Promise<void>;
  shortcuts: {
    register: (accelerator: string, listener: () => void) => boolean;
    unregister: (accelerator: string) => void;
  };
  keyboard: DictationKeyboard | undefined;
  /** macOS only: whether this app may type in others; `ask` shows the system prompt. */
  trusted: (ask: boolean) => boolean;
  voice: {
    status: () => LocalVoiceStatus;
    statusFromDisk: () => Promise<LocalVoiceStatus>;
    transcribe: (
      samples: Float32Array,
      options?: LocalDictationOptions,
    ) => Promise<{ text?: string }>;
  };
  recorder: { start: () => Promise<void>; stop: () => Promise<Float32Array>; cancel: () => void };
  clipboard: {
    readText: () => Promise<string>;
    writeText: (text: string) => Promise<void>;
    /** Keeps the current content and returns how to put it back. */
    save: () => Promise<() => Promise<void>>;
  };
  show: (view: DictationView | null) => void;
  /** Opens or closes the recorder's window with the setting, so the first word is not lost. */
  enabled: (on: boolean) => void;
  wait: (ms: number) => Promise<void>;
  now: () => number;
};

function dictationModel(status: LocalVoiceStatus): LocalDictationOptions | "asr" | null {
  if (canAutomaticallyUseCohere(status)) return { model: "cohere" };
  if (status.models?.asr.ready) return "asr";
  return status.models?.cohere?.ready ? { model: "cohere" } : null;
}

export class SystemDictation {
  private enabled = false;
  private shortcut = DEFAULT_SYSTEM_DICTATION_SHORTCUT;
  private registered: string | null = null;
  private escape = false;
  private phase: "idle" | "listening" | "transcribing" = "idle";
  /** Each dictation; a late step of an earlier one finds another number and stops. */
  private turn = 0;
  private started: Promise<void> = Promise.resolve();
  private warming: Promise<unknown> = Promise.resolve();
  private usedAt = -Infinity;
  private pressedAt = -Infinity;
  private capturing = false;
  private captureTurn = 0;
  private holding = false;
  /** The last press ended a dictation; its key may still be down and repeating. */
  private stopping = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly ports: SystemDictationPorts) {}

  async load() {
    try {
      const saved = JSON.parse((await this.ports.read()) ?? "null") as {
        enabled?: unknown;
        shortcut?: unknown;
      } | null;
      if (validSystemDictationShortcut(saved?.shortcut)) this.shortcut = saved.shortcut;
      this.enabled = saved?.enabled === true;
    } catch {
      /* A damaged file starts turned off. */
    }
    if (this.enabled) this.activate();
  }

  state(): SystemDictationState {
    const { keyboard, platform, trusted } = this.ports;
    const allowed = platform !== "darwin" || !this.enabled || trusted(false);
    return {
      enabled: this.enabled,
      shortcut: this.shortcut,
      hold: Boolean(keyboard),
      inserts: Boolean(keyboard) && allowed,
      status: !this.enabled
        ? "off"
        : !this.registered && !this.capturing
          ? "taken"
          : allowed
            ? "ready"
            : "permission",
    };
  }

  update(patch: unknown): Promise<SystemDictationState> {
    const run = this.queue.then(async () => {
      if (!patch || typeof patch !== "object" || Array.isArray(patch))
        throw new Error("Invalid dictation settings");
      const next = { enabled: this.enabled, shortcut: this.shortcut };
      for (const [key, value] of Object.entries(patch)) {
        if (key === "enabled" && typeof value === "boolean") next.enabled = value;
        else if (key === "shortcut" && validSystemDictationShortcut(value)) next.shortcut = value;
        else throw new Error("Invalid dictation settings");
      }
      await this.ports.write(JSON.stringify(next));
      const turnedOn = next.enabled && !this.enabled;
      this.capturing = false;
      this.deactivate(next.enabled);
      this.enabled = next.enabled;
      this.shortcut = next.shortcut;
      if (this.enabled) this.activate();
      if (turnedOn && this.ports.platform === "darwin") this.ports.trusted(true);
      return this.state();
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** While the person records another shortcut the current one must reach Settings, not start a dictation. */
  capture(on: boolean) {
    if (!this.enabled) return;
    const own = ++this.captureTurn;
    this.capturing = on;
    if (!on) {
      this.register();
      return;
    }
    this.cancel();
    this.unregister();
    // A closed or reloaded page never gives the shortcut back by itself.
    void this.ports.wait(CAPTURE_MS).then(() => {
      if (own === this.captureTurn && this.capturing) this.capture(false);
    });
  }

  press() {
    const now = this.ports.now();
    const repeated = (!this.ports.keyboard || this.stopping) && now - this.pressedAt < REPEAT_MS;
    this.pressedAt = now;
    if (repeated || !this.enabled) return;
    this.stopping = false;
    if (this.phase === "idle") void this.begin(now);
    else if (this.phase === "listening" && !this.holding) {
      this.stopping = true;
      void this.finish();
    }
  }

  /** Leaves everything as it was; nothing is written. */
  cancel() {
    if (this.phase === "idle") return;
    const recording = this.phase === "listening";
    this.turn++;
    this.reset();
    if (recording) this.ports.recorder.cancel();
    this.ports.show(null);
  }

  dispose() {
    this.capturing = false;
    this.deactivate(false);
    this.enabled = false;
  }

  private activate() {
    this.register();
    this.ports.enabled(true);
    // The first check reads the whole model from disk; do it now, not on the first dictation.
    void this.ports.voice.statusFromDisk().catch(() => undefined);
  }
  private deactivate(staysOn: boolean) {
    this.cancel();
    this.unregister();
    if (!staysOn) this.ports.enabled(false);
  }
  private register() {
    if (!this.enabled || this.registered) return;
    try {
      if (this.ports.shortcuts.register(this.shortcut, () => this.press()))
        this.registered = this.shortcut;
    } catch {
      /* The state reports a shortcut that could not be registered. */
    }
  }
  private unregister() {
    // Only a shortcut this class registered: a refused one belongs to someone else.
    if (this.registered) this.ports.shortcuts.unregister(this.registered);
    this.registered = null;
  }
  private reset() {
    this.phase = "idle";
    this.holding = false;
    if (this.escape) this.ports.shortcuts.unregister("Escape");
    this.escape = false;
  }

  private async begin(pressedAt: number) {
    const { keyboard, recorder, show, wait, now } = this.ports;
    const turn = ++this.turn;
    this.phase = "listening";
    this.holding = Boolean(keyboard);
    show({ phase: "listening", shortcut: this.shortcut, held: this.holding });
    try {
      this.escape = this.ports.shortcuts.register("Escape", () => this.cancel());
    } catch {
      this.escape = false;
    }
    this.started = recorder.start();
    // Observed below or by finish(); it must not surface as an unhandled rejection.
    this.started.catch(() => undefined);
    void this.prepare(turn);
    void this.started.catch(() => {
      if (turn === this.turn) this.fail("microphone");
    });
    while (
      keyboard &&
      turn === this.turn &&
      keyboard.held(this.shortcut) &&
      now() - pressedAt < MAX_RECORDING_MS
    )
      await wait(POLL_MS);
    if (turn !== this.turn || this.phase !== "listening") return;
    this.holding = false;
    if (keyboard && now() - pressedAt >= TAP_MS) return this.finish();
    show({ phase: "listening", shortcut: this.shortcut, held: false });
    await wait(MAX_RECORDING_MS);
    if (turn === this.turn && this.phase === "listening") await this.finish();
  }

  /** Checks there is a model and loads it while the person talks. */
  private async prepare(turn: number) {
    const { voice, now } = this.ports;
    try {
      const status = dictationModel(voice.status()) ? voice.status() : await voice.statusFromDisk();
      if (turn !== this.turn) return;
      const model = dictationModel(status);
      if (!model) {
        this.ports.recorder.cancel();
        this.fail("no-model");
        return;
      }
      // The model unloads after five idle minutes; a moment of silence brings it back.
      if (now() - this.usedAt < 4 * 60_000) return;
      this.warming = voice
        .transcribe(
          new Float32Array(LOCAL_TRANSCRIPTION_RATE / 2),
          model === "asr" ? undefined : model,
        )
        .catch(() => undefined);
    } catch {
      /* finish() reports what actually fails. */
    }
  }

  async finish() {
    if (this.phase !== "listening") return;
    const { recorder, voice, show, keyboard } = this.ports;
    const turn = this.turn;
    this.reset();
    this.phase = "transcribing";
    // Text goes where the person was when they finished talking, never to a window opened meanwhile.
    const target = keyboard?.focused();
    show({ phase: "transcribing" });
    try {
      try {
        await this.started;
      } catch {
        if (turn === this.turn) this.fail("microphone");
        return;
      }
      const pieces = transcriptionPieces(cleanSamples(await recorder.stop()));
      if (turn !== this.turn) return;
      if (!pieces.length) return this.fail("no-speech");
      const model = dictationModel(voice.status()) ?? dictationModel(await voice.statusFromDisk());
      if (turn !== this.turn) return;
      if (!model) return this.fail("no-model");
      await this.warming;
      const texts: string[] = [];
      for (const piece of pieces) {
        if (turn !== this.turn) return;
        texts.push((await voice.transcribe(piece, model === "asr" ? undefined : model)).text ?? "");
        this.usedAt = this.ports.now();
      }
      if (turn !== this.turn) return;
      const text = joinPieces(texts);
      if (!text) return this.fail("no-speech");
      const written = await this.insert(text, target, turn);
      if (turn !== this.turn) return;
      if (written) {
        this.reset();
        show(null);
      } else this.fail("copied");
    } catch (error) {
      if (turn === this.turn)
        this.fail(error instanceof Error && /busy/i.test(error.message) ? "busy" : "failed");
    }
  }

  /** Pastes at the cursor and gives the clipboard back. False leaves the text on the clipboard. */
  private async insert(text: string, target: string | undefined, turn: number): Promise<boolean> {
    const { keyboard, clipboard, platform, trusted, wait } = this.ports;
    const canPaste = () => keyboard !== undefined && (platform !== "darwin" || trusted(false));
    if (!canPaste()) {
      await clipboard.writeText(text);
      return false;
    }
    // A modifier still held would turn Paste into another shortcut.
    for (let waited = 0; keyboard!.modifiers() && waited < 2_000; waited += POLL_MS)
      await wait(POLL_MS);
    if (turn !== this.turn) return false;
    const restore = await clipboard.save();
    if (turn !== this.turn) return false;
    await clipboard.writeText(text);
    if (keyboard!.modifiers() || !target || keyboard!.focused() !== target) return false;
    if (!(await keyboard!.paste())) return false;
    void wait(RESTORE_MS)
      .then(async () => {
        // Anything copied since then belongs to the person.
        if ((await clipboard.readText()) === text) await restore();
      })
      .catch(() => undefined);
    return true;
  }

  private fail(notice: DictationNotice) {
    const turn = ++this.turn;
    this.reset();
    this.ports.show({ phase: "notice", notice });
    void this.ports.wait(NOTICE_MS).then(() => {
      if (turn === this.turn) this.ports.show(null);
    });
  }
}
