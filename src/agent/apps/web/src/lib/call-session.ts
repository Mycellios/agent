import { t } from "@lingui/core/macro";
import type { ThreadMessage, ThreadSnapshot } from "@mycellios/contracts";
import {
  callClientNonce,
  INTERIM_BARGE_IN_MS,
  isApprovalAskBlock,
  isCallBargeIn,
  isFarewell,
  isInterimCallBargeIn,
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
/** A turn is in flight: its reply must be spoken even if the mic reopened meanwhile. */
let awaitingReply = false;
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
  awaitingReply = false;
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
      if (heard.status === "idle") micOpen = false;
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
  void pickUp(ringing.signal, { ring: !call.answered }).then(async () => {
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
  });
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
  awaitingReply = false;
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

export function toggleMute(): void {
  if (!state) return;
  const muted = !state.muted;
  set({ muted });
  if (realtimeMode) {
    realtime?.setMuted(muted);
    return;
  }
  if (muted) {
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
  const load = async () => commit(await rpc.threads.get({ botId }, { signal: controller.signal }));
  void runThreadSubscription({
    signal: controller.signal,
    loadInitial: load,
    loadHead: () => rpc.threads.head({ botId }, { signal: controller.signal }),
    refresh: load,
    currentSnapshot: () => thread,
    subscribe: (cursor, signal) => rpc.threads.subscribe({ botId, cursor }, { signal }),
    applyEvent: (event) => {
      if (isThreadSnapshotEvent(event)) commit(reduceThreadSnapshot(thread, event));
    },
    onEvent: (event) => {
      // The bot hung up: speak the farewell it wrote and stop there — the rest of its
      // work lands in the thread as chat, which the caller is no longer listening to.
      if (event.type !== "thread.call.ended" || event.payload.callId !== callId) return;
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
  awaitingReply = false;
  set({ exchanges: [...state.exchanges, { role: "bot", text: farewell }], heard: "" });
  spokenMemory.remember(farewell);
  void speaker.speak(farewell, { botId: state.botId, messageId });
}

function commit(next: ThreadSnapshot | null) {
  if (!next) return null;
  thread = next;
  reactToThread();
  return next;
}

/** The tail of playback reaches the microphone after the audio element ends. */
function guardThenListen() {
  // Dictation ran right through playback: there is no shut mic to hold closed.
  if (micOpen) {
    void listen();
    return;
  }
  if (guardTimer) clearTimeout(guardTimer);
  guardTimer = setTimeout(() => {
    guardTimer = null;
    void listen();
  }, ECHO_GUARD_MS);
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
  micOpen = true;
  try {
    await dictation.listen({
      botId: state.botId,
      mode: "endpoint",
      transcribe,
      preferServer: transcribe,
      liveTranscription: true,
      onFinal: (text) => void handleTranscript(text),
    });
  } catch (error) {
    micOpen = false;
    reportClientError(error, "voice.microphone");
    set({ caption: errorText(error, t`Microphone failed`) });
  }
}

async function handleTranscript(text: string) {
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
    (block) => block.kind === "ask" && block.status !== "answered" && isApprovalAskBlock(block),
  );
  // An approval takes only a clear spoken yes (allow once) or no (deny). Anything else is
  // never sent as the answer: the caller hears what the card is waiting for instead.
  const approvalAction =
    approvalBlock && approvalBlock.kind === "ask"
      ? spokenApprovalAction(text, approvalBlock.actions)
      : null;
  if (approvalBlock && !approvalAction) {
    repromptApproval(text);
    return;
  }
  // Captured now: a call started while this is in flight must not re-attach the new feed
  // or commit this turn onto it. The same bot can be called again, so the bot id is not enough.
  const callFeed = feed;
  const turnCallId = callId;
  const closing = isFarewell(text);
  awaitingReply = true;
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
    await sendRequest;
  } catch (error) {
    if (!state || state.botId !== botId || callId !== turnCallId) return;
    awaitingReply = false;
    set({ caption: errorText(error, t`Could not send that`) });
    void listen();
    return;
  } finally {
    releasePendingSend();
  }
  if (!state || state.botId !== botId || callId !== turnCallId) return;
  try {
    commit(await rpc.threads.get({ botId }, { signal: callFeed?.signal }));
  } catch (error) {
    if (!state || state.botId !== botId || callId !== turnCallId) return;
    awaitingReply = false;
    set({ caption: errorText(error, t`Could not send that`) });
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
    speaker.stop();
    set({ phase: "listening", caption: "" });
  }, INTERIM_BARGE_IN_MS);
}

function clearInterim() {
  if (interimTimer) clearTimeout(interimTimer);
  interimTimer = null;
}

/**
 * Speak whatever the call's bot said last. A call never speaks tool activity: the
 * card's phase indicator is the only feedback, so nothing talks over the caller.
 */
function reactToThread() {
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
  if (state.phase === "listening" && !awaitingReply) return;
  const { botId } = state;
  const messages = thread?.messages ?? [];
  const lastBot = [...messages].reverse().find((message) => message.role === "bot");
  if (lastBot && !spokenMessageIds.has(lastBot.id) && replyFinished(lastBot)) {
    const text = speechFromBlocks(lastBot.blocks);
    const ask = lastBot.blocks.find((block) => block.kind === "ask" && block.status !== "answered");
    const secretAsk = ask && isSecretAskBlock(ask);
    if (text) {
      // Never spoken again, interrupted or not.
      spokenMessageIds.add(lastBot.id);
      awaitingReply = false;
      set({ exchanges: [...state.exchanges, { role: "bot", text }], heard: "" });
      spokenMemory.remember(text);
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
      awaitingReply = false;
      void listen();
    }
  }
}

/**
 * A reply is only whole once its own run stopped. Speaking a message the run is
 * still streaming clips it, and later updates of the same id never get a turn.
 */
function replyFinished(message: ThreadMessage) {
  const run = thread?.run;
  if (!run) return true;
  if (message.runId && message.runId !== run.id) return true;
  return !RUN_ACTIVE.includes(run.status);
}

/**
 * A pending approval heard something other than a clear yes or no: say what it waits for and
 * listen again. "Always allow" is only offered on screen.
 */
function repromptApproval(heard: string) {
  if (!state) return;
  const reprompt = t`To answer the request, say yes to allow it once or no to deny it. You can also answer on screen.`;
  set({
    heard: "",
    phase: "thinking",
    caption: reprompt,
    exchanges: [...state.exchanges, { role: "user", text: heard }, { role: "bot", text: reprompt }],
  });
  spokenMemory.remember(reprompt);
  const turnCallId = callId;
  void speaker.speak(reprompt, { botId: state.botId }).catch(() => {
    if (callId === turnCallId) void listen();
  });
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
  if (state.phase !== "listening" || state.heard || awaitingReply || openingPending) return;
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
  set({ phase: "thinking", connectedAt: Date.now(), caption: t`Connecting…` });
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
    set({ caption: "" });
  } catch (error) {
    if (!state || callId !== ringingCallId) return;
    realtimeMode = false;
    set({
      phase: "listening",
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
