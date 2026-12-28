import type { ProductEvent, ThreadSnapshot } from "@mycellios/contracts";
import {
  callClientNonce,
  isApprovalAskBlock,
  isSecretAskBlock,
  speechFromBlocks,
  spokenApprovalAction,
} from "@mycellios/core";

/** The RPCs a realtime call's tools use: the same ones the person's own taps use. */
export interface RealtimeCallRpc {
  threads: {
    subscribe?(input: { botId: string; cursor: number }, options: { signal: AbortSignal }): Promise<AsyncIterable<ProductEvent>>;
    get(input: { botId: string }, options?: { signal: AbortSignal }): Promise<ThreadSnapshot | null>;
    send(input: { botId: string; text: string; clientNonce: string }): Promise<unknown>;
    followUp(input: { botId: string; text: string; clientNonce: string }): Promise<unknown>;
    answer(input: {
      botId: string;
      runId: string;
      messageId: string;
      answer: string;
      clientNonce: string;
    }): Promise<unknown>;
  };
}

const RUN_ACTIVE = new Set(["running", "queued", "leased"]);
const MAX_SPOKEN_REPLY = 3_000;
/** How long ask_mico waits in the call before handing back a "still working" receipt. */
export const ASK_REPLY_WAIT_MS = 900;
/** A send whose authorizing words are still being transcribed waits this long for them. */
export const TRANSCRIPT_WAIT_MS = 2_500;
// Leave room for delayed voice onset detection and output buffering.
const APPROVAL_GUARD_MS = 750;
const CALL_LIMIT_MS = 30 * 60_000;
export type RealtimeWorkState = "working" | "waiting" | "completed" | "failed" | "uncertain";
type Outcome = {
  state: RealtimeWorkState;
  text: string;
  waiting?: { snapshot: Snapshot; runId: string };
};
const unverified: Outcome = {
  state: "uncertain",
  text: "UNCERTAIN: no verified result. Do not repeat the request. Check the chat.",
};

function acceptedRuns(receipt: unknown) {
  if (!receipt || typeof receipt !== "object" || !("runId" in receipt) ||
      typeof receipt.runId !== "string" || !receipt.runId.trim()) return [];
  const others = "runIds" in receipt && Array.isArray(receipt.runIds) ? receipt.runIds : [];
  return [...new Set([receipt.runId, ...others.filter((id): id is string => typeof id === "string" && !!id.trim())])];
}

type Snapshot = ThreadSnapshot;
type ReplyPosition = { threadId: string; runId: string; ids: string[]; offset: number };

function pendingAsk(snapshot: Snapshot | null, run = snapshot?.run) {
  if (!snapshot || run?.status !== "waiting_input") return null;
  for (let index = snapshot.messages.length - 1; index >= 0; index -= 1) {
    const message = snapshot.messages[index];
    if (message?.runId !== run.id || message.role !== "bot" || !savedMessage(message)) continue;
    const block = message.blocks.find((item) => item.kind === "ask" && item.status !== "answered");
    if (block && block.kind === "ask") return { message, block };
  }
  return null;
}

function savedMessage({ id, progress }: Snapshot["messages"][number]) {
  return !progress && !id.startsWith("progress:") && !id.startsWith("subagent:");
}

function clip(text: string) {
  return text.length > MAX_SPOKEN_REPLY
    ? `${text.slice(0, MAX_SPOKEN_REPLY)}… [Partial result. The full response is in chat.]`
    : text;
}

/**
 * Runs the speech model's tools for one realtime call and enforces what the model cannot
 * bypass: a sending tool needs new words from the person since the previous send, each tool
 * call runs once, an uncertain send is never retried, and an approval is answered only when
 * the person's own last words were a clear yes or no.
 */
export class RealtimeCallTools {
  private latestItem = "";
  private onset?: string;
  private completedItems = new Set<string>();
  private turnNumber = 0;
  private words = "";
  private authorizedThrough = 0;
  private prompt?: { key: string; text: string; output: string };
  private playback?: { key: string; text: string; state: "sent" | "playing" | "spoken" | "finished" };
  private playbackFinishedAt = 0;
  private response?: { key: string; itemId?: string; committed: boolean };
  private pendingTranscripts = new Set<string>();
  private handled = new Set<string>();
  private closed = false;
  private readonly watching = new Map<string, AbortController>();
  private readonly claims = new Set<AbortController>();
  private readonly continuing = new Set<string>();
  private readonly positions = new Map<string, ReplyPosition>();
  private readonly requests = new Set<AbortController>();
  private readonly settled = new Set<string>();
  private readonly receipts = new Set<() => void>();
  private readonly expires: number;
  private generation = 0;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(
    private readonly options: {
      botId: string;
      micoName: string;
      callId: string;
      rpc: RealtimeCallRpc;
      /** A later finding the call should mention (a slow request that finished). */
      notify: (text: string, callId?: string) => void;
      work?: ((state: RealtimeWorkState | null) => void) | undefined;
      hangUp: () => void;
      sleep?: (ms: number) => Promise<void>;
      now?: () => number;
    },
  ) {
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
    this.expires = this.now() + CALL_LIMIT_MS;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.interrupt();
    for (const cancel of this.receipts) cancel();
    for (const feed of this.watching.values()) feed.abort();
    this.watching.clear();
    for (const claim of this.claims) claim.abort();
    this.claims.clear();
    this.continuing.clear();
    this.positions.clear();
    for (const request of this.requests) request.abort();
    this.requests.clear();
    this.options.work?.(null);
  }

  // Generating a tool result does not mean it was sent, played or answered.
  delivered(output: string) {
    if (!this.prompt || !output.endsWith(this.prompt.output)) return;
    this.playback = { key: this.prompt.key, text: this.prompt.text, state: "sent" };
    this.prompt = undefined;
  }

  playbackStarted() {
    if (this.playback?.state === "sent") this.playback.state = "playing";
    else this.playback = undefined;
  }

  playbackTranscript(text: string) {
    const normalize = (value: string) => value.normalize("NFC").trim().replace(/\s+/g, " ");
    if (this.playback?.state === "playing" && normalize(text) === normalize(this.playback.text))
      this.playback.state = "spoken";
    else this.playback = undefined;
  }

  // Discard only model audio. The tool may itself be answering a prior prompt.
  discardPlayback() {
    this.playback = undefined;
  }

  playbackEnded() {
    if (this.playback?.state === "spoken") {
      this.playbackFinishedAt = this.now();
      this.playback.state = "finished";
    } else this.playback = undefined;
  }

  interrupt() {
    this.generation++;
    if (this.onset) this.completedItems.add(this.onset);
    this.onset = undefined;
    this.authorizedThrough = this.turnNumber;
    this.words = "";
    for (const id of this.pendingTranscripts) this.completedItems.add(id);
    this.pendingTranscripts.clear();
    this.response = this.prompt = this.playback = undefined;
  }

  // Qwen assigns the speech item id on commit. WebRTC supplies it at onset.
  speechStarted(itemId?: string) {
    const played = this.playback;
    const pending = this.pendingTranscripts.size;
    this.interrupt();
    this.onset = itemId;
    const elapsed = this.now() - this.playbackFinishedAt;
    if (played?.state === "finished" && !pending &&
        elapsed >= APPROVAL_GUARD_MS && elapsed <= 15_000)
      this.response = { key: played.key, itemId, committed: false };
  }

  /** The provider committed audio whose transcript has not arrived yet. */
  transcriptPending(itemId: string) {
    if (this.closed || !itemId || this.completedItems.has(itemId) || this.pendingTranscripts.has(itemId)) return;
    if (this.response && !this.response.committed &&
        (this.response.itemId === undefined || this.response.itemId === itemId)) {
      this.response.itemId = itemId;
      this.response.committed = true;
    } else this.response = undefined;
    this.prompt = this.playback = undefined;
    this.onset = undefined;
    this.latestItem = itemId;
    this.words = "";
    // The relay can drop the transcript of an interrupted earlier turn.
    for (const previous of this.pendingTranscripts) this.completedItems.add(previous);
    this.pendingTranscripts.clear();
    this.pendingTranscripts.add(itemId);
  }

  /** A late or failed transcript cannot restore an earlier approval. */
  transcriptDone(itemId: string, text?: string) {
    if (this.closed || !itemId || this.completedItems.has(itemId)) return;
    this.completedItems.add(itemId);
    if (this.onset === itemId) this.onset = undefined;
    const pending = this.pendingTranscripts.delete(itemId);
    if (pending && this.latestItem !== itemId) return;
    this.latestItem = itemId;
    if (!pending || this.response?.itemId !== itemId) this.response = undefined;
    this.turnNumber++;
    this.words = text?.trim() ?? "";
  }

  private async newTurn() {
    const generation = this.generation;
    const item = this.latestItem;
    const deadline = this.now() + TRANSCRIPT_WAIT_MS;
    while (this.pendingTranscripts.size > 0 && this.now() < deadline && !this.closed) {
      await this.sleep(100);
    }
    if (generation !== this.generation || item !== this.latestItem || this.closed || this.pendingTranscripts.size || !this.words || this.turnNumber <= this.authorizedThrough) return null;
    return { number: this.turnNumber, words: this.words };
  }

  // Snapshot reads may overlap a correction, hangup or another tool using the same turn.
  private spend(turn: number) {
    if (this.closed || this.now() >= this.expires || this.pendingTranscripts.size || turn !== this.turnNumber ||
        turn <= this.authorizedThrough) return false;
    this.authorizedThrough = turn;
    return true;
  }

  /** Runs one function call from the provider and returns the text to hand back. */
  async run(callId: string, name: string, rawArguments: string): Promise<string | null> {
    if (this.closed || this.now() >= this.expires || this.handled.has(callId)) return null;
    this.handled.add(callId);
    let args: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(rawArguments || "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        args = parsed as Record<string, unknown>;
    } catch {
      return "ERROR: the arguments were not valid JSON.";
    }
    switch (name) {
      case "ask_mico":
        return this.askMico(callId, typeof args.request === "string" ? args.request : "");
      case "read_conversation":
        if (args.continuation) return this.readMore(args.continuation);
        return this.readConversation();
      case "answer_request":
        return this.answerRequest(callId, args.decision);
      case "end_call":
        this.options.hangUp();
        return "OK: hanging up.";
      default:
        return `ERROR: unknown tool ${name}.`;
    }
  }

  private snapshot(parent?: AbortSignal) {
    return this.waitForRpc(8000, signal => this.options.rpc.threads.get({ botId: this.options.botId }, { signal }), parent);
  }

  // Reads are cancellable. For writes only stop waiting for the receipt,
  // since the operation may have committed even if its response was lost.
  private async waitForRpc<T>(ms: number, request: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal) {
    const controller = new AbortController();
    const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
    this.requests.add(controller);
    const timer = setTimeout(() => controller.abort(), Math.max(0, Math.min(ms, this.expires - this.now())));
    try {
      if (this.closed || signal.aborted) throw new Error("Voice request cancelled");
      const pending = request(signal);
      const aborted = new Promise<never>((_, reject) => {
        if (signal.aborted) reject(signal.reason);
        else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      return await Promise.race([pending, aborted]);
    } finally {
      clearTimeout(timer);
      this.requests.delete(controller);
      controller.abort();
    }
  }

  private approvalKey(ask: NonNullable<ReturnType<typeof pendingAsk>>) {
    return JSON.stringify([ask.message.runId, ask.message.id, ask.block]);
  }

  // Only the next utterance can answer the exact request returned to this call.
  private presentApproval(ask: NonNullable<ReturnType<typeof pendingAsk>>) {
    this.prompt = undefined;
    const plain = new Set(["kind", "text", "approvalEffectId", "status", "actions"]);
    if (!ask.block.text.trim() || ask.block.text.length > MAX_SPOKEN_REPLY || !savedMessage(ask.message)
        || Object.entries(ask.block).some(([name, value]) => value !== undefined && !plain.has(name))) {
      this.interrupt();
      return "Review the full request on screen. Do not ask for voice approval.";
    }
    if (this.pendingTranscripts.size) return "Wait for speech to finish and read_conversation again.";
    const key = this.approvalKey(ask);
    if (this.response?.key !== key) this.response = undefined;
    const output = `"${ask.block.text}". Say only the exact quoted request verbatim, then wait for a yes or no.`;
    this.prompt = { key, text: ask.block.text, output };
    return output;
  }

  private async askMico(callId: string, request: string): Promise<string> {
    const text = request.trim();
    if (!text) return "NOT SENT: the request was empty.";
    const turn = await this.newTurn();
    if (!turn) {
      return "NOT SENT (no_user_turn): the person has not asked for anything new since the last request. Wait for them.";
    }
    return this.withReceipt(callId, () => this.submit(text, turn.number));
  }

  private async submit(text: string, turn: number): Promise<Outcome> {
    let before: Snapshot | null;
    try {
      before = await this.snapshot();
    } catch {
      return { state: "failed", text: "NOT SENT: the conversation could not be read. Ask the person to try again." };
    }
    if (!before || !this.spend(turn))
      return { state: "failed", text: "NOT SENT: the conversation or turn changed. Wait for fresh speech." };
    const ask = pendingAsk(before);
    if (ask && isSecretAskBlock(ask.block))
      return { state: "waiting", text: "NOT SENT: the Mico is waiting for a code or credential. Ask the person to enter it on screen." };
    if (ask && isApprovalAskBlock(ask.block))
      return { state: "waiting", text: `NOT SENT: an approval is waiting: ${this.presentApproval(ask)}` };

    const { botId, rpc } = this.options;
    const input = { botId, text, clientNonce: callClientNonce(this.options.callId) };
    let sent: unknown;
    try {
      sent = await this.waitForRpc(15_000, () => before.run && RUN_ACTIVE.has(before.run.status)
        ? rpc.threads.followUp(input) : rpc.threads.send(input));
    } catch {
      return { state: "uncertain", text: "UNCERTAIN: the request may not have reached the Mico. Do not send it again; tell the person to check the chat." };
    }
    if (this.closed || this.now() >= this.expires) return unverified;
    const steering = sent && typeof sent === "object" && "steeringId" in sent && typeof sent.steeringId === "string"
      ? sent.steeringId : undefined;
    const claim = steering ? await this.claim(before, steering) : undefined;
    if (steering && !claim) return unverified;
    const ids = claim ? [claim.runId] : acceptedRuns(sent);
    if (this.closed || this.now() >= this.expires || !ids.length) return unverified;
    const fresh = ids.filter(id => !this.watching.has(id) && !this.settled.has(id));
    if (!fresh.length) return this.watching.has(ids[0]!)
      ? { state: "working", text: "WAITING: the follow-up joined the same request. Wait for its update." }
      : unverified;
    // The relay accepts one delayed report per provider tool invocation.
    if (fresh.length === 1) return this.watch(before, fresh[0]!, false, claim?.minSeq);
    const outcomes = await Promise.all(fresh.map(id => this.watch(before, id)));
    return {
      state: outcomes.find(item => item.state !== "completed")?.state ?? "completed",
      text: clip(outcomes.map(item => item.text).join("\n")),
    };
  }

  private publish(state: RealtimeWorkState) {
    if (this.closed) return;
    this.options.work?.(state === "completed" && (this.watching.size || this.claims.size || this.receipts.size) ? "working" : state);
  }

  // A follow-up may move to the next run before the worker picks it up.
  // Replay from the preflight cursor so even a claim made before the RPC
  // returned is visible. Never retry the write.
  private async claim(before: Snapshot, id: string) {
    const { botId, rpc } = this.options;
    if (!rpc.threads.subscribe || this.closed) return;
    const controller = new AbortController();
    this.claims.add(controller);
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), Math.max(0, this.expires - this.now()));
    const aborted = new Promise<undefined>(resolve =>
      signal.addEventListener("abort", () => resolve(undefined), { once: true }));
    const listen = async () => {
      if (!rpc.threads.subscribe || signal.aborted) return;
      const events = await rpc.threads.subscribe({ botId, cursor: before.cursor }, { signal });
      for await (const event of events) {
        if (signal.aborted) return;
        if (event.type !== "run.steering.claimed" || event.botId !== botId || event.threadId !== before.threadId ||
            event.seq <= before.cursor || !event.runId) continue;
        const { steeringIds, nextMessageSeq } = event.payload;
        if (Array.isArray(steeringIds) && steeringIds.includes(id) &&
            typeof nextMessageSeq === "number" && Number.isSafeInteger(nextMessageSeq) && nextMessageSeq >= 0)
          return { runId: event.runId, minSeq: nextMessageSeq };
      }
    };
    try {
      const receive = () => Promise.race([listen().catch(() => undefined), aborted]);
      return (await receive()) ?? (signal.aborted ? undefined : await receive());
    } finally {
      clearTimeout(timer);
      controller.abort();
      this.claims.delete(controller);
    }
  }

  // A request can finish on screen after the voice has already announced
  // that input is needed. Subscribe to that same run, without submitting it.
  hasContinuation(callId: string) {
    return this.continuing.has(callId);
  }

  private followInput(callId: string, result: Outcome) {
    if (!result.waiting || this.closed) return;
    const { snapshot, runId } = result.waiting;
    if (this.watching.has(runId) || this.settled.has(runId)) return;
    this.continuing.add(callId);
    void this.watch(snapshot, runId, true).then(next => {
      this.continuing.delete(callId);
      this.notice(callId, next);
    });
  }

  private notice(callId: string, result: Outcome) {
    if (this.closed) return;
    this.followInput(callId, result);
    this.publish(result.state);
    this.options.notify(`NOTICE: ${this.options.micoName} has an update on the earlier request. ${result.text}`, callId);
  }

  // The receipt races the entire operation, including the preflight and write.
  // The original operation remains the only owner of its eventual notification.
  private withReceipt(callId: string, start: () => Promise<Outcome>): Promise<string> {
    if (this.closed) return Promise.resolve("NOT SENT: the call ended.");
    return new Promise(resolve => {
      const cancel = () => {
        clearTimeout(timer);
        this.receipts.delete(cancel);
        resolve(this.closed ? "NOT SENT: the call ended." :
          "STILL WORKING: checking the request. Do not claim it succeeded or resend it. Wait for an update.");
      };
      const timer = setTimeout(cancel, ASK_REPLY_WAIT_MS);
      this.receipts.add(cancel);
      this.publish("working");
      void start().catch(() => unverified).then(result => {
        if (this.closed) return;
        if (!this.receipts.delete(cancel)) return this.notice(callId, result);
        clearTimeout(timer);
        this.followInput(callId, result);
        this.publish(result.state);
        resolve(result.text);
      });
    });
  }

  private async watch(before: Snapshot, runId: string, resuming = false, minSeq = 0): Promise<Outcome> {
    const controller = new AbortController();
    this.watching.set(runId, controller);
    const { signal } = controller;
    const expiry = setTimeout(() => controller.abort(), Math.max(0, this.expires - this.now()));
    const aborted = new Promise<Outcome>(resolve =>
      signal.addEventListener("abort", () => resolve(unverified), { once: true }));
    try {
      const result = await Promise.race([this.observe(before, runId, signal, resuming, minSeq), aborted]);
      if (result.state === "completed" || result.state === "failed") this.settled.add(runId);
      return result;
    } finally {
      clearTimeout(expiry);
      this.watching.delete(runId);
      controller.abort();
    }
  }

  private async observe(before: Snapshot, runId: string, signal: AbortSignal, resuming: boolean, minSeq: number): Promise<Outcome> {
    const { botId, rpc } = this.options;
    const known = new Set(before.messages.map(message => message.id));
    let terminal: "completed" | "failed" | "cancelled" | undefined;
    let wake: (() => void) | undefined;
    let pending = false;
    // Private snapshots normally omit terminal runs. Only a matching durable
    // event or explicit snapshot status establishes completion, never a draft.
    const stream = async () => {
      if (!rpc.threads.subscribe) return;
      const events = await rpc.threads.subscribe({ botId, cursor: before.cursor }, { signal });
      for await (const event of events) {
        if (signal.aborted) return;
        if (event.botId !== botId || event.runId !== runId || event.seq <= before.cursor) continue;
        if (event.type === "run.completed") terminal = "completed";
        else if (event.type === "run.failed") terminal = "failed";
        else if (event.type === "run.cancelled") terminal = "cancelled";
        else if (event.type !== "run.waiting_input" && event.type !== "computer.takeover.requested") continue;
        if (wake) wake();
        else pending = true;
        if (terminal) return;
      }
    };
    void stream().catch(() => { /* Polling remains available after disconnect. */ });
    const wait = (ms: number) => new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        wake = undefined;
        resolve();
      };
      const timer = setTimeout(finish, ms);
      wake = finish;
      signal.addEventListener("abort", finish, { once: true });
    });
    let missing = 0;
    let delay = 450;
    while (!signal.aborted && this.now() < this.expires) {
      if (!pending) await wait(delay);
      pending = false;
      if (signal.aborted) break;
      delay = delay < 2000 ? 2000 : Math.min(delay * 2, 15_000);
      const snapshot = await this.snapshot(signal).catch(() => null);
      if (signal.aborted) break;
      if (!snapshot || snapshot.threadId !== before.threadId || pending || snapshot.cursor < before.cursor) continue;
      const run = snapshot.run?.id === runId ? snapshot.run : snapshot.activeRuns?.find(item => item.id === runId);
      const status = run?.status ?? terminal ?? (snapshot.lastCompletedUserRunId === runId ? "completed" : undefined);
      if (!status) {
        if (++missing >= 3) return unverified;
        continue;
      }
      missing = 0;
      if (RUN_ACTIVE.has(status)) {
        if (resuming) { resuming = false; this.publish("working"); }
        continue;
      }
      if (status === "failed") return { state: "failed", text: "FAILED: the request did not finish." };
      if (status === "cancelled") return { state: "failed", text: "CANCELLED: the request was cancelled. Do not retry it." };
      const waiting = { snapshot, runId };
      if (status === "waiting_takeover") {
        if (resuming && before.run?.status === status) continue;
        return { state: "waiting", waiting, text: "WAITING: the person needs to take over on screen." };
      }
      if (status === "waiting_input") {
        const ask = pendingAsk(snapshot, run);
        if (!ask || snapshot.run?.id !== runId) {
          if (resuming) continue;
          return { state: "waiting", waiting, text: "WAITING: input is needed. Check the conversation." };
        }
        if (known.has(ask.message.id) || ask.message.seq < minSeq) continue;
        if (isSecretAskBlock(ask.block))
          return { state: "waiting", waiting, text: "WAITING: a code or credential must be entered on screen." };
        if (isApprovalAskBlock(ask.block))
          return { state: "waiting", waiting, text: `WAITING FOR APPROVAL: ${this.presentApproval(ask)}` };
        return { state: "waiting", waiting, text: `QUESTION FOR THE PERSON: "${clip(ask.block.text)}". Their next request answers it.` };
      }
      if (status !== "completed") return unverified;
      const replies = snapshot.messages.filter(message => message.role === "bot" && message.runId === runId &&
        (!minSeq || message.seq >= minSeq) && !known.has(message.id) && savedMessage(message));
      const text = this.replyPart(replies, { threadId: before.threadId, runId, ids: replies.map(message => message.id), offset: 0 });
      return text ? { state: "completed", text } :
        { state: "uncertain", text: "UNAVAILABLE: no saved result. Do not claim success or repeat the request." };
    }
    return unverified;
  }

  // Keep positions only. A follow-up must still be able to read the same
  // saved messages through the original thread's RPC after navigation.
  private replyPart(messages: Snapshot["messages"], position: ReplyPosition): string | null {
    const text = messages.map(message => speechFromBlocks(message.blocks.filter(block => block.kind === "text")))
      .filter(Boolean).join("\n").trim();
    const start = position.offset;
    if (start >= text.length) return null;
    const end = start + MAX_SPOKEN_REPLY;
    if (end >= text.length) return `REPLY: ${text.slice(start).trim()}`;
    const boundary = Math.max(text.lastIndexOf(" ", end), text.lastIndexOf("\n", end));
    const offset = boundary > start + MAX_SPOKEN_REPLY / 2 ? boundary :
      /[\uD800-\uDBFF]/.test(text.charAt(end - 1)) ? end - 1 : end;
    const continuation = crypto.randomUUID();
    if (this.positions.size >= 12) this.positions.delete(this.positions.keys().next().value!);
    this.positions.set(continuation, { ...position, offset });
    return `REPLY: ${text.slice(start, offset).trim()}… [Partial result. Offer to continue. continuation="${continuation}"]`;
  }

  private async readMore(value: unknown): Promise<string> {
    const unavailable = "UNAVAILABLE: this part is no longer available. Check the chat. Do not repeat the request.";
    const position = typeof value === "string" && this.positions.get(value);
    if (!position) return unavailable;
    const turn = await this.newTurn();
    if (!turn || !this.spend(turn.number)) return "NOT SENT: wait for the person to ask for the next part.";
    const generation = this.generation;
    const snapshot = await this.snapshot().catch(() => null);
    if (this.closed || generation !== this.generation || !snapshot || snapshot.threadId !== position.threadId) return unavailable;
    const ids = new Set(position.ids);
    const replies = snapshot.messages.filter(message => ids.has(message.id) && message.role === "bot" &&
      message.runId === position.runId && savedMessage(message));
    if (replies.length !== ids.size || replies.some((message, index) => message.id !== position.ids[index])) return unavailable;
    return this.replyPart(replies, position) ?? unavailable;
  }

  private async readConversation(): Promise<string> {
    let snapshot: Snapshot | null;
    try {
      snapshot = await this.snapshot();
    } catch {
      return "ERROR: the conversation could not be read.";
    }
    if (this.closed) return "ERROR: the call ended.";
    const lines = (snapshot?.messages ?? [])
      .filter((message) => message.role === "user" || (message.role === "bot" && savedMessage(message)))
      .slice(-8)
      .map((message) => {
        const text = speechFromBlocks(message.blocks.filter(block => block.kind === "text")).replace(/\s+/g, " ").trim();
        return text
          ? `${message.role === "user" ? "Person" : this.options.micoName}: ${clip(text).slice(0, 600)}`
          : "";
      })
      .filter(Boolean);
    const ask = pendingAsk(snapshot);
    if (ask) {
      lines.push(
        isApprovalAskBlock(ask.block)
          ? `WAITING FOR APPROVAL: ${this.presentApproval(ask)}`
          : isSecretAskBlock(ask.block)
            ? "WAITING: a code or credential must be entered on screen."
            : `QUESTION FOR THE PERSON: "${clip(ask.block.text)}"`,
      );
    }
    const working = snapshot?.run && RUN_ACTIVE.has(snapshot.run.status);
    if (working) lines.push(`${this.options.micoName} is working right now.`);
    return lines.length ? lines.join("\n") : "The conversation is empty.";
  }

  private async answerRequest(callId: string, decision: unknown): Promise<string> {
    if (decision !== "allow" && decision !== "deny")
      return "NOT SENT: the decision must be allow or deny.";
    const turn = await this.newTurn();
    if (!turn)
      return "NOT SENT (no_user_turn): the person has not answered yet. Ask them for a yes or no.";
    let snapshot: Snapshot | null;
    try {
      snapshot = await this.snapshot();
    } catch {
      return "NOT SENT: the conversation could not be read.";
    }
    const ask = pendingAsk(snapshot);
    if (!snapshot || !ask?.message.runId || !isApprovalAskBlock(ask.block)) return "NOT SENT: no approval is waiting.";
    const presented = this.response;
    if (!presented?.committed || presented.itemId !== this.latestItem || presented.key !== this.approvalKey(ask)) {
      return "NOT SENT: read_conversation again and ask for a fresh answer after a short pause, or use the screen.";
    }
    // The person's own words decide, never the model's reading of them.
    const heard = spokenApprovalAction(turn.words, ask.block.actions);
    if (heard !== decision) {
      return heard
        ? `NOT SENT: the person said ${heard === "allow" ? "yes" : "no"}, not ${decision === "allow" ? "yes" : "no"}.`
        : "NOT SENT: the person's last words were not a clear yes or no. Use read_conversation and ask again; permanent permissions only on screen.";
    }
    if (!this.spend(turn.number)) return "NOT SENT: the turn changed or ended. Wait for fresh speech.";
    this.interrupt();
    const runId = ask.message.runId;
    return this.withReceipt(callId, async () => {
      try {
        await this.waitForRpc(15_000, () => this.options.rpc.threads.answer({
          botId: this.options.botId, runId, messageId: ask.message.id,
          answer: decision, clientNonce: callClientNonce(this.options.callId),
        }));
      } catch {
        return { state: "uncertain", text: "UNCERTAIN: the answer may not have been saved. Do not answer again; tell the person to check the screen." };
      }
      if (this.closed || this.now() >= this.expires) return unverified;
      if (decision === "deny") return { state: "completed", text: "ANSWERED: denied." };
      if (this.settled.has(runId)) return { state: "completed", text: "ANSWERED: allowed once. The result was already reported." };
      return {
        state: "working", waiting: { snapshot, runId },
        text: `ANSWERED: allowed once. ${this.options.micoName} continues; the result will arrive as a notice.`,
      };
    });
  }
}
