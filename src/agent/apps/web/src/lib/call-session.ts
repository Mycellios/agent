import { t } from "@lingui/core/macro";
import type { ThreadMessage, ThreadSnapshot } from "@mycellios/contracts";
import {
  callClientNonce,
  INTERIM_BARGE_IN_MS,
  isApprovalAskBlock,
  isCallBargeIn,
  isFarewell,
  isInterimCallBargeIn,
  isRunTerminalEvent,
  isSecretAskBlock,
  runThreadSubscription,
  speechFromBlocks,
  spokenApprovalAction,
  spokenDecision,
  spokenMemory,
} from "@mycellios/core";
import { useSyncExternalStore } from "react";
import { type CallNotice, callNoticeSpeech, callNotices } from "./call-notices.js";
import { pickUp } from "./call-pickup.js";
import { claimedCallRun } from "./call-steering.js";
import { microphoneAccessDenied, microphoneAccessMessage } from "./microphone-access.js";
import { closeContinuousVoice } from "./continuous-voice-owner.js";
import { dictation, transcriptionLanguage } from "./dictation.js";
import { getGeneralPreferences } from "./general-preferences";
import { LIVE_TRANSCRIPTION_STOPPED, primeLiveTranscription } from "./live-transcription.js";
import { reportClientError } from "./monitoring";
import { liveVoiceSelected, readRealtimeStatus, type RealtimeStatus } from "./realtime-status";
import { connectRealtimeCall, type RealtimeCallController } from "./realtime-call.js";
import { rpc, selectedSpaceId } from "./rpc.js";
import { isThreadSnapshotEvent, reduceThreadSnapshot } from "./thread-events.js";
import { speaker } from "./tts.js";
import { errorText } from "./user-error";

/** `ringing` until the call picks up; the rest describe the conversation. */
type CallPhase = "ringing" | "listening" | "thinking" | "speaking";
type CallExchange = { role: "user" | "bot"; text: string };

export interface CallState {
  botId: string;
  botName: string;
  botColor: string;
  /** When the call picked up; null while it is still ringing. */
  connectedAt: number | null;
  phase: CallPhase;
  muted: boolean;
  microphoneError?: string;
  openingMicrophone?: boolean;
  /** The call window is tucked away; the call keeps running. */
  minimized: boolean;
  transcriptOpen: boolean;
  caption: string;
  heard: string;
  exchanges: CallExchange[];
}

const RUN_ACTIVE = ["running", "queued", "leased"];
/** How long a goodbye waits for a reply that may never come before hanging up anyway. */
const FAREWELL_TIMEOUT = 20_000;
/**
 * Quiet gap between the last audio frame and opening the microphone.
 * ponytail: one fixed delay for every room and output device; make it adaptive only
 * if a measured tail actually outruns it.
 */
export const ECHO_GUARD_MS = 600;
let state: CallState | null = null;
/** Shared by every message this call sends, so the thread can group one call's exchange. */
let callId = "";
/** Cancels the ringing of a call that is hung up before it picks up. */
let pickup: AbortController | null = null;
let resumePickup: (() => void) | null = null;
/** The bot's opening is playing: nothing else is spoken and the mic waits for it. */
let openingPending = false;
/** Requests for this call that must persist before its server-side hang-up. */
const pendingCallSends = new Map<string, Set<Promise<unknown>>>();
let transcribe: boolean | undefined;
let thread: ThreadSnapshot | null = null;
let feed: AbortController | null = null;
/** Every bot message already spoken this call: a streaming message updates many times. */
const spokenMessageIds = new Set<string>();
let unsubSpeech: (() => void) | null = null;
let unsubDictation: (() => void) | null = null;
let hangUpAfterReply = false;
/** The bot hung up itself: its farewell is the last thing this call speaks. */
let botEndedCall = false;
let hangUpTimer: ReturnType<typeof setTimeout> | null = null;
/** Pending echo guard: the microphone stays shut until it fires. */
let guardTimer: ReturnType<typeof setTimeout> | null = null;
/** Whether dictation is running, so playback can leave it open instead of restarting it. */
let micOpen = false;
/** The caller cut the reply off: there is no tail left to wait out before listening. */
let bargedIn = false;
/** A resumed run can already contain replies and the question just answered. */
type CallTurn = {
  runId: string | null;
  receipt?:
    | { role: "user"; messageId: string; seq: number }
    | { role: "bot"; messageId: string; threadId: string };
  before: Set<string>;
  waiting: boolean;
  minSeq?: number;
  claim?: AbortController;
  /** A terminal event may beat the send receipt. The reducer drops cancelled runs. */
  ended?: Map<string, string>;
  observed?: boolean;
};
let turn: CallTurn | null = null;

type ApprovalPlayback = {
  key: string;
  messageId: string;
  played?: boolean;
  ready?: boolean;
};
let approval: ApprovalPlayback | undefined;
/** Counting down an interim phrase heard over the reply, before it counts as cutting in. */
let interimTimer: ReturnType<typeof setTimeout> | null = null;
const watchers = new Set<() => void>();
/** How often a connected call looks at the person's other work. */
export const CALL_NOTICE_POLL_MS = 10_000;
let noticeTimer: ReturnType<typeof setInterval> | null = null;
let noticesSince = 0;
let noticesBusy = false;
let pendingNotices: CallNotice[] = [];
const announcedNotices = new Set<string>();
/** A realtime call owns the microphone and speaker; the turn-based pipeline stays idle. */
let realtimeMode = false;
let realtime: RealtimeCallController | null = null;

export function subscribe(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => {
    watchers.delete(watcher);
  };
}

export function getSnapshot(): CallState | null {
  return state;
}

export function useCallSession(): CallState | null {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function emit() {
  for (const watcher of [...watchers]) watcher();
}

function set(patch: Partial<CallState>) {
  if (!state) return;
  state = { ...state, ...patch };
  emit();
}

/** An outgoing call can use the same live surface as the conversation button. */
export interface ManagedPickup {
  status: RealtimeStatus;
  callId: string;
  muted: boolean;
  minimized: boolean;
}

export function startCall(call: {
  botId: string;
  botName: string;
  botColor?: string;
  transcribe?: boolean;
  /** The bot called and the user picked up: no ringing, and the bot speaks first. */
  answered?: { callId: string; opening: string };
  onManagedPickup?: (pickup: ManagedPickup) => void;
}): void {
  closeContinuousVoice();
  endCall();
  callId = call.answered?.callId ?? randomId();
  transcribe = call.transcribe;
  spokenMemory.clear();
  clearInterim();
  micOpen = false;
  bargedIn = false;
  turn = null;
  state = {
    botId: call.botId,
    botName: call.botName,
    botColor: call.botColor ?? "",
    connectedAt: null,
    phase: "ringing",
    muted: false,
    minimized: false,
    transcriptOpen: false,
    caption: "",
    heard: "",
    exchanges: [],
  };
  unsubSpeech = speaker.subscribe((speech) => {
    if (!state || state.phase === "ringing") return;
    if (openingPending && speech.status === "idle") openingPending = false;
    if (approval) {
      if (speech.error || approval.ready) approval = undefined;
      else if (speech.status === "idle") {
        if (approval.played) {
          approval.ready = true;
          // Discard words captured over playback. Only a fresh recorder opened
          // after the echo guard may supply this approval's answer.
          dictation.stop("cancel");
          micOpen = false;
          set({ caption: "" });
          guardThenListen(750);
          return;
        }
      } else if (speech.botId !== state.botId || speech.messageId !== approval.messageId) {
        approval = undefined;
      }
    }
    if (speech.status === "speaking") {
      bargedIn = false;
      set({ phase: "speaking", caption: speech.caption ?? "" });
      // The mic stays open through playback so the caller can talk over the reply.
      void openMic();
    } else if (speech.status === "idle" && state.phase !== "listening" && !bargedIn) {
      set({ caption: "" });
      guardThenListen();
    }
    if (speech.error) set({ caption: speech.error });
  });
  unsubDictation = dictation.subscribe((heard) => {
    if (!state) return;
    if (heard.status === "listening") {
      set({ heard: pendingSecretAsk(thread) ? "" : heard.transcript });
      watchInterim(heard.transcript);
    } else clearInterim();
    if (heard.error) {
      if (heard.status === "idle") {
        if (heard.error !== LIVE_TRANSCRIPTION_STOPPED) {
          pauseMicrophone(heard.error);
          return;
        }
        micOpen = false;
      }
      set({ caption: heard.error });
      // Live transcription blocked itself: the next utterance takes the ordinary path.
      if (heard.error === LIVE_TRANSCRIPTION_STOPPED && heard.status === "idle" && state.phase === "listening") {
        void listen();
      }
    }
  });
  watchThread(call.botId);
  // Ask the server whether live transcription is on while the phone rings.
  primeLiveTranscription(selectedSpaceId());
  emit();
  const ringing = new AbortController();
  pickup = ringing;
  const ringingCallId = callId;
  const opening = call.answered?.opening.trim() ?? "";
  const status = opening ? null : readRealtimeStatus(selectedSpaceId(), ringing.signal);
  void pickUp(ringing.signal, { ring: !call.answered }).then((permission) => {
    if (ringing.signal.aborted || !state || callId !== ringingCallId) return;
    if (permission === "denied") {
      pauseMicrophone(microphoneAccessMessage());
      if (!opening) {
        // Do not start a second capture or reserve a live session until the person retries.
        resumePickup = () => void connect();
        set({ phase: "listening" });
        return;
      }
    }
    void connect();
  });

  async function connect() {
    const voice = await status;
    if (ringing.signal.aborted || !state || callId !== ringingCallId) return;
    const live = !opening && liveVoiceSelected(getGeneralPreferences(), voice);
    if (live && !call.answered && voice?.qwen && call.onManagedPickup) {
      // Only ringing owns audio so far. Transfer once, before a microphone or
      // wallet reservation is opened. The conversation will file the hang-up.
      const { muted, minimized } = state;
      releaseCall();
      call.onManagedPickup({ status: voice, callId: ringingCallId, muted, minimized });
      return;
    }
    watchNotices();
    if (live) {
      void startRealtime(call.botId, call.botName, ringingCallId, voice?.qwen, ringing.signal);
      return;
    }
    if (!opening) {
      set({ phase: "listening", connectedAt: Date.now() });
      void listen();
      return;
    }
    // The bot opens the call; its speech ending hands the turn to the user.
    set({
      phase: "thinking",
      connectedAt: Date.now(),
      exchanges: [{ role: "bot", text: opening }],
    });
    spokenMemory.remember(opening);
    openingPending = true;
    void speaker.speak(opening, { botId: call.botId }).catch(() => {
      if (callId !== ringingCallId) return;
      openingPending = false;
      void listen();
    });
  }
}

export function endCall(): void {
  // A caller hang-up closes the call server-side, which files the marker and the wrap-up
  // run. The bot's own end_call already did that, so only tell the server when it did not.
  if (state && !botEndedCall) {
    const { botId, connectedAt } = state;
    const closingCallId = callId;
    const durationSeconds =
      connectedAt === null ? undefined : Math.max(0, Math.round((Date.now() - connectedAt) / 1000));
    const closeServerCall = () =>
      rpc.threads.endCall({
        botId,
        callId: closingCallId,
        ...(durationSeconds === undefined ? {} : { durationSeconds }),
      });
    finishAfterCallWrites(closingCallId, closeServerCall);
  }
  releaseCall();
}

// The server checks durable user messages, so its close must follow in-flight writes.
export function finishAfterCallWrites(id: string, closeServerCall: () => Promise<unknown>) {
  const writes = [...(pendingCallSends.get(id) ?? [])];
  if (!writes.length) void closeServerCall().catch(() => undefined);
  else void Promise.allSettled(writes).then(closeServerCall).catch(() => undefined);
}

function releaseCall() {
  pickup?.abort();
  pickup = null;
  resumePickup = null;
  approval = undefined;
  turn?.claim?.abort();
  openingPending = false;
  feed?.abort();
  feed = null;
  const closingRealtime = realtime;
  realtime = null;
  realtimeMode = false;
  closingRealtime?.close();
  if (noticeTimer) clearInterval(noticeTimer);
  noticeTimer = null;
  noticesBusy = false;
  pendingNotices = [];
  announcedNotices.clear();
  hangUpAfterReply = false;
  botEndedCall = false;
  if (hangUpTimer) clearTimeout(hangUpTimer);
  hangUpTimer = null;
  if (guardTimer) clearTimeout(guardTimer);
  guardTimer = null;
  clearInterim();
  micOpen = false;
  bargedIn = false;
  turn = null;
  unsubSpeech?.();
  unsubDictation?.();
  unsubSpeech = null;
  unsubDictation = null;
  dictation.stop("cancel");
  speaker.stop();
  thread = null;
  spokenMessageIds.clear();
  spokenMemory.clear();
  if (!state) return;
  state = null;
  emit();
}

function pauseMicrophone(message: string) {
  approval = undefined;
  micOpen = false;
  clearInterim();
  set({ muted: true, openingMicrophone: false, microphoneError: message, heard: "" });
}

export function toggleMute(): void {
  if (!state) return;
  const muted = !state.muted;
  set({ muted, microphoneError: undefined, openingMicrophone: false });
  if (!muted && resumePickup) {
    const resume = resumePickup;
    resumePickup = null;
    set({ phase: "thinking" });
    resume();
    return;
  }
  if (realtimeMode) {
    realtime?.setMuted(muted);
    return;
  }
  if (muted) {
    approval = undefined;
    dictation.stop("cancel");
    micOpen = false;
    set({ heard: "" });
    return;
  }
  if (state.phase === "listening") void listen();
  else if (state.phase === "speaking") void openMic();
}

export function toggleTranscript(): void {
  if (!state) return;
  set({ transcriptOpen: !state.transcriptOpen });
}

export function setCallMinimized(minimized: boolean): void {
  if (!state) return;
  set({ minimized });
}

/** Live feed for the bot on the call, independent of whichever thread is on screen. */
function watchThread(botId: string) {
  const controller = new AbortController();
  feed = controller;
  const load = async () => {
    const next = await rpc.threads.get({ botId }, { signal: controller.signal });
    return controller.signal.aborted ? null : commit(next, "read");
  };
  void runThreadSubscription({
    signal: controller.signal,
    loadInitial: load,
    loadHead: () => rpc.threads.head({ botId }, { signal: controller.signal }),
    refresh: load,
    currentSnapshot: () => thread,
    subscribe: (cursor, signal) => rpc.threads.subscribe({ botId, cursor }, { signal }),
    applyEvent: (event) => {
      if (controller.signal.aborted || !isThreadSnapshotEvent(event)) return;
      if (
        turn &&
        event.runId &&
        event.botId === botId &&
        event.threadId === thread?.threadId &&
        (!turn.runId || turn.runId === event.runId) &&
        isRunTerminalEvent(event)
      ) {
        turn.ended ??= new Map();
        turn.ended.set(event.runId, event.type);
      }
      commit(reduceThreadSnapshot(thread, event), "event");
    },
    onEvent: (event) => {
      // The bot hung up: speak the farewell it wrote and stop there — the rest of its
      // work lands in the thread as chat, which the caller is no longer listening to.
      if (
        controller.signal.aborted ||
        event.type !== "thread.call.ended" ||
        event.payload.callId !== callId
      )
        return;
      if (botEndedCall) return;
      hangUpAfterReply = true;
      botEndedCall = true;
      if (hangUpTimer) clearTimeout(hangUpTimer);
      hangUpTimer = setTimeout(endCall, FAREWELL_TIMEOUT);
      speakFarewell(event.payload);
    },
  });
}

/** The bot's own goodbye: the last thing this call says before the speaker goes idle. */
function speakFarewell(payload: Record<string, unknown>) {
  if (!state) return;
  const farewell = typeof payload.farewell === "string" ? payload.farewell.trim() : "";
  const messageId = typeof payload.messageId === "string" ? payload.messageId : undefined;
  if (messageId) spokenMessageIds.add(messageId);
  // Nothing to say: hang up instead of waiting out the fallback.
  if (!farewell) {
    endCall();
    return;
  }
  turn?.claim?.abort();
  turn = null;
  approval = undefined;
  set({ exchanges: [...state.exchanges, { role: "bot", text: farewell }], heard: "" });
  spokenMemory.remember(farewell);
  void speaker.speak(farewell, { botId: state.botId, messageId });
}

function commit(next: ThreadSnapshot | null, source: "read" | "event") {
  if (!next) return null;
  if (thread && thread.threadId === next.threadId && thread.cursor > next.cursor) return thread;
  thread = next;
  if (approval && approval.key !== pendingApprovalKey()) {
    const { messageId } = approval;
    approval = undefined;
    if (speaker.isSpeaking(messageId)) speaker.stop();
  }
  reactToThread(source === "read");
  return next;
}

/** The tail of playback reaches the microphone after the audio element ends. */
function guardThenListen(delay = ECHO_GUARD_MS) {
  // Dictation ran right through playback: there is no shut mic to hold closed.
  if (micOpen) {
    void listen();
    return;
  }
  if (guardTimer) clearTimeout(guardTimer);
  guardTimer = setTimeout(() => {
    guardTimer = null;
    void listen();
  }, delay);
}

async function listen() {
  if (!state) return;
  // The caller said goodbye: every path back to listening hangs up instead.
  if (hangUpAfterReply) {
    endCall();
    return;
  }
  // A reply still playing owns the audio session; its idle event calls back here.
  if (speaker.isSpeaking()) return;
  // A guard is already counting down the quiet gap; it calls back here when it ends.
  if (guardTimer) return;
  set({ phase: "listening", heard: "" });
  speaker.stop();
  if (state.muted || pendingSecretAsk(thread)) {
    dictation.stop("cancel");
    micOpen = false;
    return;
  }
  await openMic();
}

/** Starts dictation unless it is already running, muted, or waiting on a typed secret. */
async function openMic() {
  if (!state || micOpen || state.muted || pendingSecretAsk(thread)) return;
  const owner = feed;
  const presented = approval?.ready ? approval : undefined;
  micOpen = true;
  set({ openingMicrophone: true });
  try {
    await dictation.listen({
      botId: state.botId,
      mode: "endpoint",
      requireFinalResult: Boolean(presented),
      transcribe,
      preferServer: transcribe,
      liveTranscription: true,
      onReady: () => {
        if (feed === owner && micOpen) set({ openingMicrophone: false });
      },
      onFinal: (text) => {
        if (feed !== owner || !state || state.muted) return;
        if (approval?.ready && presented !== approval) return;
        set({ openingMicrophone: false });
        void handleTranscript(text, presented);
      },
    });
  } catch (error) {
    if (feed !== owner) return;
    micOpen = false;
    reportClientError(error, "voice.microphone");
    pauseMicrophone(
      microphoneAccessDenied(error)
        ? microphoneAccessMessage()
        : errorText(error, t`Microphone failed`),
    );
  }
}

async function handleTranscript(text: string, presented?: ApprovalPlayback) {
  if (!state) return;
  // Dictation stopped itself to deliver this final.
  micOpen = false;
  if (!text.trim()) {
    void listen();
    return;
  }
  if (state.phase === "speaking") {
    if (!isCallBargeIn(text)) {
      set({ heard: "" });
      void openMic();
      return;
    }
    // The caller talked over the reply: cut the audio, and never resume that message.
    bargedIn = true;
    approval = undefined;
    speaker.stop();
    set({ phase: "thinking", caption: "" });
  }
  dictation.stop("submit");
  // The microphone caught the reply, not the caller: drop it and keep listening.
  if (spokenMemory.isEcho(text)) {
    set({ heard: "" });
    void listen();
    return;
  }
  if (pendingSecretAsk(thread)) {
    set({ heard: "", caption: t`Hang up, then enter the code on screen.` });
    return;
  }
  const { botId, exchanges } = state;
  const askId = latestAskId(thread);
  const askMessage = thread?.messages.find((message) => message.id === askId);
  const approvalBlock = askMessage?.blocks.find(
    (block) => block.kind === "ask" && block.status !== "answered" && block.approvalEffectId,
  );
  const matches = presented && presented === approval && presented.key === pendingApprovalKey();
  approval = undefined;
  if ((approvalBlock || presented) && !matches) {
    set({ heard: "", caption: t`Review the full request on screen.` });
    void listen();
    return;
  }
  // An approval takes only a clear spoken yes (allow once) or no (deny). Anything else is
  // never sent as the answer: the caller hears what the card is waiting for instead.
  const approvalAction =
    approvalBlock && approvalBlock.kind === "ask"
      ? spokenApprovalAction(text, approvalBlock.actions)
      : null;
  if (askMessage && approvalBlock && !approvalAction) {
    repromptApproval(text, askMessage);
    return;
  }
  // Captured now: a call started while this is in flight must not re-attach the new feed
  // or commit this turn onto it. The same bot can be called again, so the bot id is not enough.
  const callFeed = feed;
  const turnCallId = callId;
  const previous = thread;
  const own: CallTurn = {
    runId: null,
    before: new Set(previous?.messages.map((m) => m.id)),
    waiting: true,
  };
  turn?.claim?.abort();
  const current = () =>
    state?.botId === botId && callId === turnCallId && feed === callFeed && turn === own;
  const closing = isFarewell(text);
  turn = own;
  set({ heard: text, phase: "thinking", exchanges: [...exchanges, { role: "user", text }] });
  if (closing) {
    hangUpAfterReply = true;
    // A second goodbye replaces this timer. Clear the previous one or it can
    // end the next call after this one has already hung up.
    if (hangUpTimer) clearTimeout(hangUpTimer);
    hangUpTimer = setTimeout(endCall, FAREWELL_TIMEOUT);
  }
  let releasePendingSend: () => void = () => undefined;
  try {
    const clientNonce = callClientNonce(turnCallId);
    const sendRequest = askMessage
      ? rpc.threads.answer({
          botId,
          runId: askMessage.runId ?? "",
          messageId: askMessage.id,
          answer: approvalAction ?? spokenDecision(text) ?? text,
          clientNonce,
        })
      : runActive(thread)
        ? rpc.threads.followUp({ botId, text, clientNonce })
        : rpc.threads.send({ botId, clientNonce, text });
    releasePendingSend = trackPendingCallSend(turnCallId, sendRequest);
    const accepted = await sendRequest;
    if (!current()) return;
    // A queued follow-up belongs to the run that claims it, which may not be the current run.
    if (accepted && "steeringId" in accepted && accepted.steeringId) {
      if (!previous) throw new Error(t`Could not follow the Mico’s response. Check the chat.`);
      const controller = new AbortController();
      own.claim = controller;
      const timer = setTimeout(() => controller.abort(), 15_000);
      try {
        const claimed = await claimedCallRun(
          (input, options) => rpc.threads.subscribe(input, options),
          botId,
          previous,
          accepted.steeringId,
          controller.signal,
        );
        if (!current()) return;
        own.runId = claimed?.runId ?? null;
        own.minSeq = claimed?.minSeq;
      } finally {
        clearTimeout(timer);
        controller.abort();
        own.claim = undefined;
      }
    } else {
      own.runId =
        accepted && "runId" in accepted ? (accepted.runId ?? null) : (askMessage?.runId ?? null);
      if (accepted && "messageId" in accepted && accepted.messageId)
        own.receipt = { role: "user", messageId: accepted.messageId, seq: accepted.seq };
      else if (askMessage && accepted && "ok" in accepted && accepted.ok)
        own.receipt = { role: "bot", messageId: askMessage.id, threadId: askMessage.threadId };
    }
  } catch (error) {
    if (!current()) return;
    turn = null;
    set({ caption: errorText(error, t`Could not send that`) });
    void listen();
    return;
  } finally {
    releasePendingSend();
  }
  if (!own.runId) {
    turn = null;
    set({
      caption: t`We could not confirm delivery. Check the conversation before sending the message again.`,
    });
    void listen();
    return;
  }
  // The feed may already have delivered the reply while the write was pending.
  reactToThread();
  try {
    const next = await rpc.threads.get({ botId }, { signal: callFeed?.signal });
    if (current()) commit(next, "read");
  } catch {
    if (!current() || !own.waiting) return;
    // The write succeeded. The live feed can still deliver its reply after a failed refresh.
    set({ caption: t`Could not load this chat.` });
    void listen();
  }
}

/**
 * Interim results are the only signal that arrives while the caller is still talking.
 * A qualifying phrase that stands for INTERIM_BARGE_IN_MS stops the audio at once; the
 * dictation session keeps running, so its silence window finishes the utterance and
 * handleTranscript sends it as the next turn.
 */
function watchInterim(text: string) {
  if (state?.phase !== "speaking") return;
  if (!isInterimCallBargeIn(text)) {
    clearInterim();
    return;
  }
  if (interimTimer) return;
  interimTimer = setTimeout(() => {
    interimTimer = null;
    if (state?.phase !== "speaking") return;
    // Never resume the cut-off message, and keep the idle it emits from reopening the mic.
    bargedIn = true;
    approval = undefined;
    speaker.stop();
    set({ phase: "listening", caption: "" });
  }, INTERIM_BARGE_IN_MS);
}

function clearInterim() {
  if (interimTimer) clearTimeout(interimTimer);
  interimTimer = null;
}

/**
 * Speak only the accepted turn's reply. A call never speaks tool activity: the
 * card's phase indicator is the only feedback, so nothing talks over the caller.
 */
function reactToThread(saved = false) {
  // Nothing is spoken before the call picks up, or over the bot's opening.
  if (!state || state.phase === "ringing" || openingPending) return;
  // A realtime call speaks for itself; its tools read the thread.
  if (realtimeMode) return;
  // The bot already said goodbye: neither its marker nor the work it files after it is spoken.
  if (botEndedCall) return;
  if (pendingSecretAsk(thread)) {
    dictation.stop("cancel");
    micOpen = false;
    set({ heard: "" });
  }
  // A turn sent back to listening mid-flight must not drop the reply it is waiting for.
  if (!turn?.runId || (state.phase === "listening" && !turn.waiting)) return;
  const { runId, before, minSeq, receipt } = turn;
  const run = [thread?.run, ...(thread?.activeRuns ?? [])].find((item) => item?.id === runId);
  const ended = turn.ended?.get(runId);
  if (run && RUN_ACTIVE.includes(run.status)) turn.observed = true;
  if (
    run?.status === "cancelled" ||
    run?.status === "failed" ||
    ended === "run.cancelled" ||
    ended === "run.failed"
  ) {
    turn = null;
    void listen();
    return;
  }
  const { botId } = state;
  const messages = thread?.messages ?? [];
  // Answer acknowledges the write without returning a message ID. Its exact
  // answered card, like a sent user row, proves delivery only in a saved
  // snapshot taken with the active runs. Live events can precede run.started.
  if (
    !run &&
    saved &&
    receipt &&
    messages.some(
      (message) =>
        message.id === receipt.messageId &&
        message.role === receipt.role &&
        message.runId === runId &&
        message.threadId === thread?.threadId &&
        (!message.callId || message.callId === callId) &&
        (receipt.role === "user"
          ? message.seq === receipt.seq
          : message.threadId === receipt.threadId &&
            (!message.botId || message.botId === botId) &&
            message.blocks.some((block) => block.kind === "ask" && block.status === "answered")),
    )
  )
    turn.observed = true;
  const lastBot = [...messages]
    .reverse()
    .find(
      (message) =>
        message.role === "bot" &&
        message.runId === runId &&
        !before.has(message.id) &&
        (!message.callId || message.callId === callId) &&
        !message.progress &&
        !message.interrupted &&
        (minSeq === undefined || message.seq >= minSeq) &&
        !message.id.startsWith("progress:") &&
        !message.id.startsWith("subagent:"),
    );
  if (lastBot && !spokenMessageIds.has(lastBot.id) && replyFinished(lastBot)) {
    const text = speechFromBlocks(lastBot.blocks);
    const ask = lastBot.blocks.find((block) => block.kind === "ask" && block.status !== "answered");
    const secretAsk = ask && isSecretAskBlock(ask);
    if (text) {
      // Never spoken again, interrupted or not.
      spokenMessageIds.add(lastBot.id);
      turn.waiting = false;
      set({ exchanges: [...state.exchanges, { role: "bot", text }], heard: "" });
      spokenMemory.remember(text);
      if (ask?.kind === "ask" && ask.approvalEffectId) {
        speakApproval(lastBot, text, t`Say yes or no, or answer in a sentence.`);
        return;
      }
      void speaker.speak(
        secretAsk
          ? `${text}. ${t`Hang up first, then enter the code on screen.`}`
          : ask
            ? `${text}. ${t`Say yes or no, or answer in a sentence.`}`
            : text,
        { botId, messageId: lastBot.id },
      );
      return;
    }
    if (!runActive(thread)) {
      spokenMessageIds.add(lastBot.id);
      turn.waiting = false;
      void listen();
    }
  } else if (
    turn.waiting &&
    (ended === "run.completed" ||
      run?.status === "completed" ||
      thread?.lastCompletedUserRunId === runId ||
      (!run && turn.observed))
  ) {
    turn = null;
    void listen();
  }
}

/**
 * A reply is only whole once its own run stopped. Speaking a message the run is
 * still streaming clips it, and later updates of the same id never get a turn.
 */
function replyFinished(message: ThreadMessage) {
  return ![thread?.run, ...(thread?.activeRuns ?? [])].some(
    (run) => run && run.id === message.runId && RUN_ACTIVE.includes(run.status),
  );
}

/** Extra card details must be reviewed on screen, just as in a live call. */
function pendingApprovalKey() {
  const id = latestAskId(thread);
  const message = thread?.messages.find((item) => item.id === id);
  const block = message?.blocks[0];
  if (
    message?.role !== "bot" ||
    message.blocks.length !== 1 ||
    message.progress ||
    message.interrupted ||
    message.threadId !== thread?.threadId ||
    (message.botId && message.botId !== state?.botId) ||
    block?.kind !== "ask" ||
    !isApprovalAskBlock(block) ||
    !block.text.trim() ||
    block.text.length > 3_000 ||
    (message.callId && message.callId !== callId)
  )
    return;
  const plain = ["kind", "text", "approvalEffectId", "status", "actions"];
  if (
    Object.entries(block).some(([name, value]) => value !== undefined && !plain.includes(name)) ||
    block.actions?.some((action) =>
      Object.keys(action).some((name) => !["id", "label", "outcome"].includes(name)),
    )
  )
    return;
  // A live row uses the event sequence, a reload the stored message sequence.
  // Compare the full card in schema order, independent of JSON key order.
  return JSON.stringify([
    message.threadId,
    message.botId,
    message.callId,
    message.runId,
    message.id,
    block.text,
    block.approvalEffectId,
    block.status,
    block.actions?.map(({ id, label, outcome }) => [id, label, outcome]),
  ]);
}

function speakApproval(message: ThreadMessage, text: string, guide: string) {
  if (!state) return;
  const key = pendingApprovalKey();
  const prompt = `${text.trim()} ${guide}`;
  if (!key || message.id !== latestAskId(thread) || state.muted) {
    set({ heard: "", caption: t`Review the full request on screen.` });
    void listen();
    return;
  }
  const playback: ApprovalPlayback = { key, messageId: message.id };
  approval = playback;
  const finish = (failure?: string) => {
    if (approval !== playback) return;
    if (!failure && playback.ready) return;
    approval = undefined;
    set({ caption: failure || t`Review the full request on screen.` });
    void listen();
  };
  // An idle player also signals a cancellation. Only a complete, unchanged prompt
  // followed by a fresh recording can authorize this exact question.
  void speaker
    .speak(prompt, {
      botId: state.botId,
      messageId: message.id,
      onPlayed: (actual) => {
        if (approval === playback && actual === prompt && pendingApprovalKey() === key)
          playback.played = true;
      },
    })
    .then(finish, () => finish(t`Review the full request on screen.`));
}

/**
 * A pending approval heard something other than a clear yes or no: say what it waits for and
 * listen again. "Always allow" is only offered on screen.
 */
function repromptApproval(heard: string, message: ThreadMessage) {
  if (!state) return;
  const reprompt = t`To answer the request, say yes to allow it once or no to deny it. You can also answer on screen.`;
  set({
    heard: "",
    phase: "thinking",
    caption: reprompt,
    exchanges: [...state.exchanges, { role: "user", text: heard }, { role: "bot", text: reprompt }],
  });
  spokenMemory.remember(reprompt);
  speakApproval(message, speechFromBlocks(message.blocks), reprompt);
}

/**
 * While connected, the call checks the person's other work (other Micos, side conversations,
 * groups) and mentions what finished, failed or waits for them in the next quiet moment.
 */
function watchNotices() {
  if (noticeTimer) clearInterval(noticeTimer);
  noticesSince = Date.now();
  pendingNotices = [];
  announcedNotices.clear();
  const watchingCallId = callId;
  noticeTimer = setInterval(() => void pollNotices(watchingCallId), CALL_NOTICE_POLL_MS);
}

async function pollNotices(watchingCallId: string) {
  if (!state || callId !== watchingCallId || noticesBusy) return;
  noticesBusy = true;
  try {
    const [active, recent] = await Promise.all([
      rpc.runs.list({ filter: "active" }),
      rpc.runs.list({ filter: "recent" }),
    ]);
    if (!state || callId !== watchingCallId) return;
    const queued = new Set(pendingNotices.map((notice) => notice.key));
    const fresh = callNotices([...active.runs, ...recent.runs], {
      since: noticesSince,
      callThreadId: thread?.threadId ?? null,
      seen: new Set([...announcedNotices, ...queued]),
    });
    pendingNotices = [...pendingNotices, ...fresh];
  } catch {
    // A failed read keeps what is queued; the next poll tries again.
  } finally {
    noticesBusy = false;
  }
  announceNotices();
}

/** Speaks queued notices only when nobody is talking and no reply is on its way. */
function announceNotices() {
  if (!state || pendingNotices.length === 0) return;
  if (realtimeMode) {
    if (!realtime) return;
    const text = callNoticeSpeech(pendingNotices);
    for (const notice of pendingNotices) announcedNotices.add(notice.key);
    pendingNotices = [];
    if (text) realtime.notify(text);
    return;
  }
  if (state.phase !== "listening" || state.heard || turn?.waiting || openingPending) return;
  if (speaker.isSpeaking() || pendingSecretAsk(thread)) return;
  const text = callNoticeSpeech(pendingNotices);
  for (const notice of pendingNotices) announcedNotices.add(notice.key);
  pendingNotices = [];
  if (!text) return;
  set({ exchanges: [...state.exchanges, { role: "bot", text }] });
  spokenMemory.remember(text);
  void speaker.speak(text, { botId: state.botId }).catch(() => undefined);
}

/**
 * Opens the realtime transport (specs/realtime-mico-calls). If the server, key or network
 * cannot provide it, the call continues on the turn-based pipeline and says why.
 */
async function startRealtime(botId: string, botName: string, ringingCallId: string, qwen?: boolean, signal?: AbortSignal) {
  realtimeMode = true;
  set({ phase: "thinking", caption: t`Connecting…` });
  try {
    const controller = await connectRealtimeCall({
      qwen, signal,
      muted: () => callId !== ringingCallId || !state || state.muted,
      botId,
      micoName: botName,
      callId: ringingCallId,
      language: transcriptionLanguage(),
      spaceId: selectedSpaceId(),
      // Closing the line must not let the server file a wrap-up before the last write.
      rpc: {
        threads: {
          get: (input, options) => rpc.threads.get(input, options),
          subscribe: (input, options) => rpc.threads.subscribe(input, options),
          send: (input) => trackLiveWrite(ringingCallId, rpc.threads.send(input)),
          followUp: (input) => trackLiveWrite(ringingCallId, rpc.threads.followUp(input)),
          answer: (input) => trackLiveWrite(ringingCallId, rpc.threads.answer(input)),
        },
      },
      hooks: {
        phase: (phase) => {
          if (callId === ringingCallId) set({ phase });
        },
        user: (text) => {
          if (state && callId === ringingCallId)
            set({ heard: "", exchanges: [...state.exchanges, { role: "user", text }] });
        },
        bot: (text) => {
          if (state && callId === ringingCallId)
            set({ exchanges: [...state.exchanges, { role: "bot", text }] });
        },
        ended: () => {
          if (callId === ringingCallId) endCall();
        },
      },
    });
    if (!state || callId !== ringingCallId) {
      controller.close();
      return;
    }
    realtime = controller;
    controller.setMuted(state.muted);
    set({ connectedAt: Date.now(), caption: "" });
  } catch (error) {
    if (!state || callId !== ringingCallId) return;
    realtimeMode = false;
    if (microphoneAccessDenied(error)) {
      resumePickup = () => void startRealtime(botId, botName, ringingCallId, qwen, signal);
      set({ phase: "listening", caption: "" });
      pauseMicrophone(microphoneAccessMessage());
      return;
    }
    set({
      phase: "listening",
      connectedAt: Date.now(),
      caption: `${errorText(error, t`Realtime voice is unavailable`)} ${t`Continuing with standard voice.`}`,
    });
    void listen();
  }
}

function runActive(snapshot: ThreadSnapshot | null) {
  return Boolean(snapshot?.run && RUN_ACTIVE.includes(snapshot.run.status));
}

function pendingSecretAsk(snapshot: ThreadSnapshot | null) {
  const askId = latestAskId(snapshot);
  const askMessage = snapshot?.messages.find((message) => message.id === askId);
  return Boolean(
    askMessage?.blocks.some(
      (block) => block.kind === "ask" && isSecretAskBlock(block) && block.status !== "answered",
    ),
  );
}

function latestAskId(snapshot: ThreadSnapshot | null): string | null {
  if (snapshot?.run?.status !== "waiting_input") return null;
  for (let index = snapshot.messages.length - 1; index >= 0; index -= 1) {
    const message = snapshot.messages[index];
    if (message?.runId !== snapshot.run.id) continue;
    if (message.blocks.some((block) => block.kind === "ask" && block.status !== "answered")) {
      return message.id;
    }
  }
  return null;
}

export function trackLiveWrite(id: string, request: Promise<unknown>): Promise<unknown> {
  const release = trackPendingCallSend(id, request);
  return request.finally(release);
}

function trackPendingCallSend(callId: string, request: Promise<unknown>): () => void {
  const pending = pendingCallSends.get(callId) ?? new Set<Promise<unknown>>();
  pending.add(request);
  pendingCallSends.set(callId, pending);
  return () => {
    pending.delete(request);
    if (pending.size === 0) pendingCallSends.delete(callId);
  };
}

function randomId(): string {
  const webCrypto = globalThis.crypto;
  return typeof webCrypto?.randomUUID === "function"
    ? webCrypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
