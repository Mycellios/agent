import { followVoiceOpening } from "./voice-opening";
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
    get(input: { botId: string }): Promise<ThreadSnapshot | null>;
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
const POLL_MS = 1_500;
const BACKGROUND_POLL_MS = 2_000;
const BACKGROUND_LIMIT_MS = 10 * 60_000;

type Snapshot = ThreadSnapshot;

function pendingAsk(snapshot: Snapshot | null) {
  if (snapshot?.run?.status !== "waiting_input") return null;
  for (let index = snapshot.messages.length - 1; index >= 0; index -= 1) {
    const message = snapshot.messages[index];
    if (message?.runId !== snapshot.run.id) continue;
    const block = message.blocks.find((item) => item.kind === "ask" && item.status !== "answered");
    if (block && block.kind === "ask") return { message, block };
  }
  return null;
}

function savedMessage(id: string) {
  return !id.startsWith("progress:") && !id.startsWith("subagent:");
}

function clip(text: string) {
  return text.length > MAX_SPOKEN_REPLY ? `${text.slice(0, MAX_SPOKEN_REPLY)}…` : text;
}

/**
 * Runs the speech model's tools for one realtime call and enforces what the model cannot
 * bypass: a sending tool needs new words from the person since the previous send, each tool
 * call runs once, an uncertain send is never retried, and an approval is answered only when
 * the person's own last words were a clear yes or no.
 */
export class RealtimeCallTools {
  private latestItem = "";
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
  private readonly feeds = new Set<AbortController>();
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(
    private readonly options: {
      botId: string;
      micoName: string;
      callId: string;
      rpc: RealtimeCallRpc;
      /** A later finding the call should mention (a slow request that finished). */
      notify: (text: string) => void;
      hangUp: () => void;
      sleep?: (ms: number) => Promise<void>;
      now?: () => number;
    },
  ) {
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
  }

  close() {
    this.closed = true;
    for (const feed of this.feeds) feed.abort();
    this.feeds.clear();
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
    this.response = this.prompt = this.playback = undefined;
  }

  // Qwen assigns the speech item id on commit. WebRTC supplies it at onset.
  speechStarted(itemId?: string) {
    const played = this.playback;
    this.interrupt();
    const elapsed = this.now() - this.playbackFinishedAt;
    if (played?.state === "finished" && !this.pendingTranscripts.size &&
        elapsed >= APPROVAL_GUARD_MS && elapsed <= 15_000)
      this.response = { key: played.key, itemId, committed: false };
  }

  /** The provider committed audio whose transcript has not arrived yet. */
  transcriptPending(itemId: string) {
    if (!itemId || this.completedItems.has(itemId) || this.pendingTranscripts.has(itemId)) return;
    if (this.response && !this.response.committed &&
        (this.response.itemId === undefined || this.response.itemId === itemId)) {
      this.response.itemId = itemId;
      this.response.committed = true;
    } else this.response = undefined;
    this.prompt = this.playback = undefined;
    this.latestItem = itemId;
    this.words = "";
    // The relay can drop the transcript of an interrupted earlier turn.
    for (const previous of this.pendingTranscripts) this.completedItems.add(previous);
    this.pendingTranscripts.clear();
    this.pendingTranscripts.add(itemId);
  }

  /** A late or failed transcript cannot restore an earlier approval. */
  transcriptDone(itemId: string, text?: string) {
    if (!itemId || this.completedItems.has(itemId)) return;
    this.completedItems.add(itemId);
    const pending = this.pendingTranscripts.delete(itemId);
    if (pending && this.latestItem !== itemId) return;
    this.latestItem = itemId;
    if (!pending || this.response?.itemId !== itemId) this.response = undefined;
    this.turnNumber++;
    this.words = text?.trim() ?? "";
  }

  private async newTurn() {
    const deadline = this.now() + TRANSCRIPT_WAIT_MS;
    while (this.pendingTranscripts.size > 0 && this.now() < deadline && !this.closed) {
      await this.sleep(100);
    }
    if (this.closed || this.pendingTranscripts.size || !this.words || this.turnNumber <= this.authorizedThrough) return null;
    return { number: this.turnNumber, words: this.words };
  }

  // Snapshot reads may overlap a correction, hangup or another tool using the same turn.
  private spend(turn: number) {
    if (this.closed || this.pendingTranscripts.size || turn !== this.turnNumber ||
        turn <= this.authorizedThrough) return false;
    this.authorizedThrough = turn;
    return true;
  }

  /** Runs one function call from the provider and returns the text to hand back. */
  async run(callId: string, name: string, rawArguments: string): Promise<string | null> {
    if (this.handled.has(callId)) return null;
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
        return this.askMico(typeof args.request === "string" ? args.request : "");
      case "read_conversation":
        return this.readConversation();
      case "answer_request":
        return this.answerRequest(args.decision);
      case "end_call":
        this.options.hangUp();
        return "OK: hanging up.";
      default:
        return `ERROR: unknown tool ${name}.`;
    }
  }

  private async snapshot() {
    return this.options.rpc.threads.get({ botId: this.options.botId });
  }

  private approvalKey(ask: NonNullable<ReturnType<typeof pendingAsk>>) {
    return JSON.stringify([ask.message.runId, ask.message.id, ask.block]);
  }

  // Only the next utterance can answer the exact request returned to this call.
  private presentApproval(ask: NonNullable<ReturnType<typeof pendingAsk>>) {
    this.prompt = undefined;
    const plain = new Set(["kind", "text", "approvalEffectId", "status", "actions"]);
    if (!ask.block.text.trim() || ask.block.text.length > MAX_SPOKEN_REPLY || !savedMessage(ask.message.id)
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

  private async askMico(request: string): Promise<string> {
    const text = request.trim();
    if (!text) return "NOT SENT: the request was empty.";
    const turn = await this.newTurn();
    if (!turn) {
      return "NOT SENT (no_user_turn): the person has not asked for anything new since the last request. Wait for them.";
    }
    let before: Snapshot | null;
    try {
      before = await this.snapshot();
    } catch {
      return "NOT SENT: the conversation could not be read. Ask the person to try again.";
    }
    const ask = pendingAsk(before);
    if (ask && isSecretAskBlock(ask.block)) {
      return "NOT SENT: the Mico is waiting for a code or credential. Ask the person to enter it on screen.";
    }
    if (ask && isApprovalAskBlock(ask.block)) {
      return `NOT SENT: an approval is waiting: ${this.presentApproval(ask)}`;
    }
    // From here the words authorize this send, whatever its outcome: never a second try.
    if (!this.spend(turn.number)) return "NOT SENT: the turn changed or ended. Wait for fresh speech.";
    const known = new Set(before?.messages.map((message) => message.id));
    const clientNonce = callClientNonce(this.options.callId);
    const { botId } = this.options;
    let sent: unknown;
    try {
      if (before?.run && RUN_ACTIVE.has(before.run.status)) {
        await this.options.rpc.threads.followUp({ botId, text, clientNonce });
      } else {
        sent = await this.options.rpc.threads.send({ botId, text, clientNonce });
      }
    } catch {
      return "UNCERTAIN: the request may not have reached the Mico. Do not send it again; tell the person to check the chat.";
    }
    const runId = sent && typeof sent === "object" && "runId" in sent && typeof sent.runId === "string"
      ? sent.runId : undefined;
    const feed = this.replyFeed(before?.cursor, runId);
    const deadline = this.now() + ASK_REPLY_WAIT_MS;
    while (this.now() < deadline && !this.closed) {
      await feed.wait(Math.min(POLL_MS, deadline - this.now()));
      if (this.closed) break;
      const outcome = await this.outcome(known, runId).catch(() => null);
      if (outcome) { feed.close(); return outcome; }
    }
    if (!this.closed) void this.watchInBackground(known, feed, runId);
    else feed.close();
    return `STILL WORKING: ${this.options.micoName} is still on it. Tell the person you will mention it when it finishes.`;
  }

  /** Stream events only wake a read. Never speak a draft or run another send on reconnect. */
  private replyFeed(cursor?: number, runId?: string) {
    const { rpc, botId } = this.options;
    const controller = new AbortController();
    const { signal } = controller;
    let pending = false;
    let wake: (() => void) | undefined;
    const changed = () => {
      if (wake) wake();
      else pending = true;
    };
    if (!this.closed && rpc.threads.subscribe && cursor !== undefined && runId) {
      this.feeds.add(controller);
      signal.addEventListener("abort", changed, { once: true });
      void followVoiceOpening(
        () => rpc.threads.subscribe!({ botId, cursor }, { signal }),
        { botId, runId, after: cursor, signal }, undefined, changed,
      );
    }
    return {
      wait: async (ms: number) => {
        if (pending) { pending = false; return; }
        if (!this.feeds.has(controller)) return this.sleep(ms);
        await new Promise<void>(resolve => {
          const timer = setTimeout(() => wake?.(), ms);
          wake = () => { clearTimeout(timer); wake = undefined; resolve(); };
        });
      },
      close: () => { this.feeds.delete(controller); controller.abort(); },
    };
  }

  /** The reply to a request, once its turn settled or stopped for the person; null while running. */
  private async outcome(known: ReadonlySet<string>, runId?: string): Promise<string | null> {
    const snapshot = await this.snapshot();
    if (!snapshot) return null;
    const run = runId && snapshot.run?.id !== runId
      ? snapshot.activeRuns?.find(item => item.id === runId) : snapshot.run;
    const settled = !run || !RUN_ACTIVE.has(run.status);
    if (!settled) return null;
    const replies = snapshot.messages.filter(
      (message) => message.role === "bot" && !known.has(message.id) && (!runId || message.runId === runId) &&
        savedMessage(message.id),
    );
    if (runId && !run && !replies.length) return null;
    const text = replies
      .map((message) => speechFromBlocks(message.blocks))
      .filter(Boolean)
      .join("\n");
    const ask = !runId || snapshot.run?.id === runId ? pendingAsk(snapshot) : null;
    if (ask && isSecretAskBlock(ask.block)) {
      return `REPLY: ${clip(text)}\nWAITING: a code or credential must be entered on screen.`;
    }
    if (ask && isApprovalAskBlock(ask.block)) {
      return `REPLY: ${clip(text)}\nWAITING FOR APPROVAL: ${this.presentApproval(ask)}`;
    }
    if (ask)
      return `REPLY: ${clip(text)}\nQUESTION FOR THE PERSON: "${clip(ask.block.text)}". Their next request answers it.`;
    if (run?.status === "failed") return `FAILED: ${clip(text) || "the request did not finish."}`;
    if (run?.status === "cancelled") return "CANCELLED: the request was cancelled. Do not retry it.";
    if (run?.status === "waiting_takeover") return "WAITING: the person needs to take over on screen.";
    if (run?.status === "waiting_input") return "WAITING: input is needed. Check the conversation.";
    if (!text.trim()) {
      if (!run) return null;
      return "UNAVAILABLE: no saved result. Do not claim success or repeat the request.";
    }
    return `REPLY: ${clip(text)}`;
  }

  private async watchInBackground(known: ReadonlySet<string>, feed = this.replyFeed(), runId?: string) {
    const deadline = this.now() + BACKGROUND_LIMIT_MS;
    while (this.now() < deadline && !this.closed) {
      await feed.wait(BACKGROUND_POLL_MS);
      if (this.closed) return;
      const outcome = await this.outcome(known, runId).catch(() => null);
      if (this.closed) return;
      if (outcome) {
        feed.close();
        this.options.notify(
          `NOTICE: ${this.options.micoName} has an update on the earlier request. ${outcome}`,
        );
        return;
      }
    }
    feed.close();
  }

  private async readConversation(): Promise<string> {
    let snapshot: Snapshot | null;
    try {
      snapshot = await this.snapshot();
    } catch {
      return "ERROR: the conversation could not be read.";
    }
    const lines = (snapshot?.messages ?? [])
      .filter((message) => message.role === "user" || (message.role === "bot" && savedMessage(message.id)))
      .slice(-8)
      .map((message) => {
        const text = speechFromBlocks(message.blocks).replace(/\s+/g, " ").trim();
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

  private async answerRequest(decision: unknown): Promise<string> {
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
    if (!ask || !isApprovalAskBlock(ask.block)) return "NOT SENT: no approval is waiting.";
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
    try {
      this.interrupt();
      await this.options.rpc.threads.answer({
        botId: this.options.botId,
        runId: ask.message.runId ?? "",
        messageId: ask.message.id,
        answer: decision,
        clientNonce: callClientNonce(this.options.callId),
      });
    } catch {
      return "UNCERTAIN: the answer may not have been saved. Do not answer again; tell the person to check the screen.";
    }
    if (decision === "deny") return "ANSWERED: denied.";
    void this.watchInBackground(
      new Set(snapshot?.messages.map((message) => message.id)), undefined, ask.message.runId ?? undefined,
    );
    return `ANSWERED: allowed once. ${this.options.micoName} continues; the result will arrive as a notice.`;
  }
}
