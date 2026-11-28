import type { ProductEvent } from "@mycellios/contracts";
import { play, press, release, unlock, type PlayOptions, type SoundName } from "cuelume";
import { isRunResumeOrEnd, requiresNotificationAttention } from "./browser-notifications";
import { getGeneralPreferences } from "./general-preferences";

/** Materials synthesized by cuelume; "classic" is our own tone and "off" plays nothing. */
const SOUND_THEMES = ["default", "mech", "bubble", "press"] as const;
type SoundTheme = (typeof SOUND_THEMES)[number];
type Tone = { from: number; to?: number; at: number; glide?: number; length: number; peak: number };

const CLASSIC: readonly Tone[] = [{ from: 440, to: 185, at: 0, glide: 0.15, length: 0.2, peak: 0.13 }];
const RECORDING_WARNING: readonly Tone[] = [
  { from: 880, at: 0, length: 0.09, peak: 0.08 },
  { from: 880, at: 0.15, length: 0.09, peak: 0.08 },
];
const RECORDING_STOPPED: readonly Tone[] = [
  { from: 784, at: 0, length: 0.18, peak: 0.13 },
  { from: 523, at: 0.15, length: 0.3, peak: 0.13 },
];
/** Seconds of recording left when the limit warning plays. */
export const RECORDING_WARNING_LEAD_MS = 10_000;

let audioContext: AudioContext | undefined;

function themeOf(choice: string): SoundTheme | undefined {
  return SOUND_THEMES.find((theme) => theme === choice);
}

function output(): AudioContext | undefined {
  try {
    const Context = globalThis.AudioContext ??
      (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return undefined;
    if (!audioContext || audioContext.state === "closed") audioContext = new Context();
    return audioContext;
  } catch {
    return undefined;
  }
}

function playTones(context: AudioContext, tones: readonly Tone[]): boolean {
  try {
    const start = context.currentTime;
    for (const tone of tones) {
      const begin = start + tone.at;
      const end = begin + tone.length;
      const oscillator = context.createOscillator();
      const volume = context.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(tone.from, begin);
      if (tone.to) oscillator.frequency.exponentialRampToValueAtTime(tone.to, begin + (tone.glide ?? tone.length));
      volume.gain.setValueAtTime(0.001, begin);
      volume.gain.linearRampToValueAtTime(tone.peak, begin + 0.012);
      volume.gain.exponentialRampToValueAtTime(0.001, end);
      oscillator.connect(volume).connect(context.destination);
      oscillator.onended = () => { oscillator.disconnect(); volume.disconnect(); };
      oscillator.start(begin);
      oscillator.stop(end);
    }
    return true;
  } catch {
    // Losing the audio output cannot interrupt a chat update.
    return false;
  }
}

/** Play now, or once a suspended output resumes; the browser may still refuse without a gesture. */
async function playTonesWhenReady(tones: readonly Tone[]): Promise<boolean> {
  const context = output();
  if (!context) return false;
  try {
    if (context.state !== "running") await context.resume();
    return context.state === "running" && playTones(context, tones);
  } catch {
    return false;
  }
}

/** Open the shared audio outputs on a gesture so mobile browsers allow later playback. */
export function unlockReplySound(): void {
  const context = output();
  if (context && context.state !== "running") void context.resume().catch(() => undefined);
  void unlock();
}

/** Start in the click gesture, then wait for a suspended audio output to resume. */
export async function previewReplySound(choice: string): Promise<boolean> {
  unlockReplySound();
  if (choice === "off") return false;
  const theme = themeOf(choice);
  if (theme) {
    play("success", { theme });
    return true;
  }
  return playTonesWhenReady(CLASSIC);
}

/** The task-completion sound: a cuelume "success" in the chosen material, or the classic tone. */
export function playReplySound(choice = getGeneralPreferences().taskSound): boolean {
  if (choice === "off") return false;
  const theme = themeOf(choice);
  if (theme) {
    play("success", { theme });
    return true;
  }
  const context = audioContext;
  if (!context || context.state !== "running") return false;
  return playTones(context, CLASSIC);
}

/** A cue in the device's action-sound material; nothing while action sounds are off. */
export function playActionSound(sound: SoundName, options: PlayOptions = {}): boolean {
  const theme = themeOf(getGeneralPreferences().actionSound);
  if (!theme) return false;
  play(sound, { ...options, theme });
  return true;
}

/** Choosing a material plays it; switching off closes with the material being left. */
export function previewActionSound(choice: string, previous?: string): boolean {
  void unlock();
  const theme = themeOf(choice);
  if (theme) {
    play("success", { theme });
    return true;
  }
  const left = previous ? themeOf(previous) : undefined;
  if (left) play("close", { theme: left });
  return false;
}

/** Two short pips while a recording nears its limit. Plays even with action sounds off. */
export function playRecordingLimitWarning(): void {
  void playTonesWhenReady(RECORDING_WARNING);
}

/** A falling chime when a recording stops at its limit. */
export function playRecordingLimitStop(): void {
  void playTonesWhenReady(RECORDING_STOPPED);
}

const CONTROLS = [
  "button", "a[href]", "summary", "input[type=checkbox]", "input[type=radio]",
  "[role=button]", "[role=link]", "[role=menuitem]", "[role=menuitemcheckbox]", "[role=menuitemradio]",
  "[role=option]", "[role=tab]", "[role=switch]", "[role=checkbox]", "[role=radio]",
].join(", ");
const TEXT_INPUTS = new Set(["", "text", "search", "email", "url", "tel", "number"]);

type Cue = { sound: SoundName; direction?: "forward" | "back" };

/** Whether a toggle is switching on. Native inputs already changed by click time; ARIA ones have not. */
function turningOn(control: Element, atClick: boolean): boolean {
  if (control instanceof HTMLInputElement) return atClick ? control.checked : !control.checked;
  return control.getAttribute("aria-checked") !== "true" && control.getAttribute("aria-pressed") !== "true";
}

/** The cue a gesture on this element plays, inferred from its role and state. */
export function gestureCue(target: EventTarget | null, atClick = false): Cue | null {
  if (!(target instanceof Element)) return null;
  const control = target.closest(CONTROLS);
  if (!control || control.closest("[data-sound-preview], [data-sound-off]")) return null;
  if (control.matches(":disabled, [aria-disabled=true]")) return null;
  const role = control.getAttribute("role");
  const type = control instanceof HTMLInputElement ? control.type : "";
  if (control.matches("[data-slot=dialog-close], [data-slot=sheet-close]")) return { sound: "close" };
  if (type === "checkbox" || role === "switch" || role === "checkbox" || role === "menuitemcheckbox") {
    return { sound: "toggle", direction: turningOn(control, atClick) ? "forward" : "back" };
  }
  if (type === "radio" || role === "radio" || role === "option" || role === "tab" || role === "menuitemradio") {
    return { sound: "select" };
  }
  if (control.tagName === "SUMMARY") return { sound: control.parentElement?.hasAttribute("open") ? "close" : "open" };
  const popup = control.getAttribute("aria-haspopup");
  if ((popup && popup !== "false") || control.hasAttribute("aria-expanded")) {
    return { sound: control.getAttribute("aria-expanded") === "true" ? "close" : "open" };
  }
  if (control.matches("a[href], [role=link]")) return { sound: "navigate" };
  return { sound: "tap" };
}

/** The key a keystroke types into an editable field, or null when it edits nothing audible. */
export function typedKey(event: KeyboardEvent): PlayOptions["key"] | null {
  if (event.repeat || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return null;
  const field = event.target;
  if (!(field instanceof HTMLElement) || field.closest("[data-sound-off]")) return null;
  const editable = field instanceof HTMLTextAreaElement ? !field.readOnly && !field.disabled
    : field instanceof HTMLInputElement ? TEXT_INPUTS.has(field.type) && !field.readOnly && !field.disabled
      : field.isContentEditable;
  if (!editable) return null;
  if (event.key === "Enter") return "enter";
  if (event.key === " ") return "space";
  if (event.key === "Backspace" || event.key === "Delete") return "delete";
  return event.key.length === 1 ? "printable" : null;
}

/**
 * Gesture cues for clicks, toggles, menus, selects and typing, installed once. A mouse
 * presses on pointerdown and lets go on pointerup; touch, pen and keyboard play both on
 * activation. Reads no message contents and stores nothing.
 */
export function installActionSounds(target: Document = document): () => void {
  let held: SoundName | null = null;
  let pointer: string | null = null;
  const theme = () => themeOf(getGeneralPreferences().actionSound);
  const down = (event: PointerEvent) => {
    pointer = event.pointerType;
    const material = theme();
    if (!material || event.pointerType !== "mouse" || event.button !== 0) return;
    const cue = gestureCue(event.target);
    if (!cue) return;
    held = cue.sound;
    press(cue.sound, { input: "mouse", direction: cue.direction, theme: material });
  };
  const up = () => {
    if (held) release(held);
    held = null;
  };
  const click = (event: MouseEvent) => {
    if (!event.isTrusted) return;
    const keyboard = event.detail === 0;
    const input = keyboard ? "keyboard" : pointer;
    pointer = null;
    // A mouse click already pressed and let go of its cue.
    if (input === "mouse") return;
    const material = theme();
    const cue = material ? gestureCue(event.target, true) : null;
    if (!cue || !material) return;
    play(cue.sound, { input: input === "touch" || input === "pen" ? input : "keyboard", direction: cue.direction, theme: material });
  };
  const change = (event: Event) => {
    const material = theme();
    if (material && event.target instanceof HTMLSelectElement && !event.target.closest("[data-sound-off]")) {
      play("select", { theme: material });
    }
  };
  const keydown = (event: KeyboardEvent) => {
    const material = theme();
    const key = material ? typedKey(event) : null;
    if (key) press("type", { key, input: "keyboard", theme: material });
  };
  const keyup = () => release("type");
  const options = { capture: true, passive: true } as const;
  target.addEventListener("pointerdown", down, options);
  target.addEventListener("pointerup", up, options);
  target.addEventListener("pointercancel", up, options);
  target.addEventListener("click", click, options);
  target.addEventListener("change", change, options);
  target.addEventListener("keydown", keydown, options);
  target.addEventListener("keyup", keyup, options);
  return () => {
    target.removeEventListener("pointerdown", down, options);
    target.removeEventListener("pointerup", up, options);
    target.removeEventListener("pointercancel", up, options);
    target.removeEventListener("click", click, options);
    target.removeEventListener("change", change, options);
    target.removeEventListener("keydown", keydown, options);
    target.removeEventListener("keyup", keyup, options);
  };
}

/** A persisted reply and its terminal event arrive separately on the live stream. */
export function createReplySoundGate() {
  const replies = new Set<string>();
  return (
    event: Pick<ProductEvent, "type" | "runId" | "threadId" | "seq" | "payload">,
    threadId: string | undefined,
    initialCursor: number,
  ): boolean => {
    if (!event.runId || event.threadId !== threadId || event.seq <= initialCursor) return false;
    if (event.type === "thread.message.created" && event.payload.role === "bot") {
      replies.add(event.runId);
      if (replies.size > 100) replies.delete(replies.values().next().value!);
    }
    if (event.type === "run.failed" || event.type === "run.cancelled") replies.delete(event.runId);
    return event.type === "run.completed" && replies.delete(event.runId);
  };
}

const UNATTENDED_TRIGGERS = new Set(["routine", "bot_message", "delegated_task"]);

function remember(set: Set<string>, value: string) {
  set.add(value);
  if (set.size > 200) set.delete(set.values().next().value!);
}

/**
 * Live cues beside the reply sound: "attention" once while a run waits for the person
 * (question, choice, approval or takeover), and "error" when a turn they started fails.
 * Routine and Mico-started failures stay silent here; their notifications still apply.
 */
export function createRunCueGate() {
  const waiting = new Set<string>();
  const unattended = new Set<string>();
  return (
    event: Pick<ProductEvent, "type" | "runId" | "threadId" | "seq" | "payload">,
    threadId: string | undefined,
    initialCursor: number,
  ): SoundName | null => {
    const runId = event.runId;
    if (!runId || event.threadId !== threadId) return null;
    // History before the cursor still says who started a run that fails later.
    if (event.type === "run.started" && UNATTENDED_TRIGGERS.has(String(event.payload.trigger))) remember(unattended, runId);
    if (event.seq <= initialCursor) return null;
    if (requiresNotificationAttention(event)) {
      if (waiting.has(runId)) return null;
      remember(waiting, runId);
      return "attention";
    }
    if (isRunResumeOrEnd(event)) waiting.delete(runId);
    if (event.type === "run.failed") return unattended.delete(runId) ? null : "error";
    if (event.type === "run.completed" || event.type === "run.cancelled") unattended.delete(runId);
    return null;
  };
}
