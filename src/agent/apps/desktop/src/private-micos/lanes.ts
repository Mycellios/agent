import { createHash, randomUUID } from "node:crypto";
import type { AdapterContext, AgentRunRequest, AgentRuntime, ConnectorTool } from "@mycellios/adapter-kit";
import type { PrivateMessage, PrivateMico, PrivateMicoEvent, PrivateNote } from "@mycellios/contracts";
import type { PrivateMicoStore } from "./store.js";

/**
 * The local lane and session pool of Private Micos (specs/private-mico/spec.md, layer L7).
 *
 * Each conversation has one lane: messages wait there in order and one turn runs at a time.
 * Messages that arrive while a turn runs are answered together by the next turn. Across lanes a
 * bounded number of turns run at once, and lanes holding a person's message go before lanes
 * holding only automated work. Each conversation keeps one live session for 30 idle minutes: its
 * instructions, tools and message window stay in memory, so a warm turn reads only the new
 * messages from the store. Any change to the Mico, its notes or the account starts a new one.
 */

export const PRIVATE_SESSION_IDLE_MS = 30 * 60_000;
export const PRIVATE_TURN_CONCURRENCY = 2;
/** The context window a session keeps: the newest messages up to this many, and characters. */
export const PRIVATE_HISTORY_MESSAGES = 80;
export const PRIVATE_HISTORY_CHARS = 400_000;
/** Essential notes the instructions carry, like the cloud's 8 KiB essential memory. */
export const PRIVATE_NOTES_CHARS = 8 * 1024;

export type PrivateTurnPriority = "person" | "automation";

export interface PrivateToolSet {
  definitions: ConnectorTool[];
  execute(name: string, args: Record<string, unknown>, run: { runId: string; signal: AbortSignal }): Promise<unknown>;
  cancel(): void;
}

export type PrivateModelAccess = Pick<AgentRunRequest, "model" | "agentEngine" | "nativeConfig">;

export interface PrivateLaneDeps {
  store(): PrivateMicoStore;
  runtime: AgentRuntime;
  /** The Mico's own folder on this PC. */
  workspace(micoId: string): string;
  /** Built once per session; local MCP servers the Mico enabled start here. */
  tools(mico: PrivateMico, workspace: string, conversationId: string): PrivateToolSet | Promise<PrivateToolSet>;
  /** Changes when the local tool setup changes (MCP servers, command sandbox), renewing sessions. */
  toolsKey?(mico: PrivateMico): string;
  /** Resolves the engine to a local CLI, a local model or the person's own key; throws otherwise. */
  model(mico: PrivateMico): Promise<PrivateModelAccess>;
  emit(event: PrivateMicoEvent): void;
  idleMs?: number;
  concurrency?: number;
}

type Session = {
  key: string;
  micoId: string;
  instructions: string;
  tools: PrivateToolSet;
  window: PrivateMessage[];
  lastSeq: number;
  idle?: ReturnType<typeof setTimeout>;
};

type Lane = {
  conversationId: string;
  micoId: string;
  waiting: Array<{ priority: PrivateTurnPriority; order: number }>;
  running?: { controller: AbortController; runId: string };
};

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** Visible error text only: short, and never a stack or a request. */
function failureText(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  return message && message.length <= 500 ? message : "This turn could not finish.";
}

export function privateInstructions(mico: PrivateMico, notes: PrivateNote[]) {
  const lines = [
    `You are ${mico.name}, a private Mico. You run only on this PC: your conversations, notes and files stay here.`,
    "Your tools work in your own folder on this PC, plus any local tools the owner of this PC enabled for you. You have no cloud apps, messaging or other Micos.",
  ];
  if (mico.instructions.trim()) lines.push("", mico.instructions.trim());
  let budget = PRIVATE_NOTES_CHARS;
  const kept: string[] = [];
  for (const note of notes) {
    const block = `## ${note.path}\n${note.content.trim()}`;
    if (block.length > budget) break;
    kept.push(block);
    budget -= block.length;
  }
  if (kept.length) lines.push("", "Your notes (saved with remember):", ...kept);
  return lines.join("\n");
}

/** A message as the model reads it: its text and where its attached files are in the folder. */
export function privateMessageContent(message: Pick<PrivateMessage, "text" | "attachments">) {
  if (!message.attachments?.length) return message.text;
  const files = message.attachments.map((file) => `- ${file.path} (${file.mimeType}, ${file.bytes} bytes)`);
  return [message.text, `Attached files, saved in your folder:\n${files.join("\n")}`].filter(Boolean).join("\n\n");
}

function trimWindow(window: PrivateMessage[]) {
  let chars = window.reduce((sum, message) => sum + message.text.length, 0);
  let start = Math.max(0, window.length - PRIVATE_HISTORY_MESSAGES);
  for (let index = 0; index < start; index += 1) chars -= window[index]!.text.length;
  while (start < window.length - 1 && chars > PRIVATE_HISTORY_CHARS) chars -= window[start++]!.text.length;
  return start ? window.slice(start) : window;
}

export class PrivateMicoLanes {
  private readonly lanes = new Map<string, Lane>();
  private readonly sessions = new Map<string, Session>();
  /** Per conversation: the newest person message a turn already took. */
  private readonly answered = new Map<string, number>();
  private order = 0;
  private running = 0;
  private closed = false;

  constructor(private readonly deps: PrivateLaneDeps) {}

  /** Queues a turn for a stored message. A lane already waiting answers it in the same turn. */
  enqueue(micoId: string, conversationId: string, priority: PrivateTurnPriority = "person") {
    if (this.closed) throw new Error("Private Micos are closed.");
    let lane = this.lanes.get(conversationId);
    if (!lane) {
      lane = { conversationId, micoId, waiting: [] };
      this.lanes.set(conversationId, lane);
    }
    lane.waiting.push({ priority, order: ++this.order });
    // People first: a person's message is never behind automation in its own lane.
    lane.waiting.sort((a, b) => (a.priority === b.priority ? a.order - b.order : a.priority === "person" ? -1 : 1));
    this.state(lane);
    this.pump();
  }

  /** Stops the running turn and drops what waits, in this conversation only. */
  async stop(conversationId: string) {
    const lane = this.lanes.get(conversationId);
    if (!lane) return;
    lane.waiting = [];
    if (lane.running) {
      lane.running.controller.abort();
      await this.deps.runtime.abort(lane.running.runId).catch(() => undefined);
    } else {
      this.lanes.delete(conversationId);
      this.deps.emit({ type: "state", conversationId, state: "idle", waiting: 0 });
    }
  }

  /** Drops a Mico's lanes and sessions (deleted, moved or edited elsewhere). */
  async forget(micoId: string) {
    await Promise.all([...this.lanes.values()].filter((lane) => lane.micoId === micoId).map((lane) => this.stop(lane.conversationId)));
    for (const [conversationId, session] of this.sessions)
      if (session.micoId === micoId) this.drop(conversationId);
  }

  /** Sign-out or account change: everything stops and no session survives. */
  async close() {
    this.closed = true;
    await Promise.all([...this.lanes.keys()].map((id) => this.stop(id)));
    for (const conversationId of [...this.sessions.keys()]) this.drop(conversationId);
    this.answered.clear();
  }

  isBusy() {
    return [...this.lanes.values()].some((lane) => lane.running || lane.waiting.length);
  }

  /** Live sessions, for tests and diagnostics (counts only). */
  sessionCount() {
    return this.sessions.size;
  }

  private drop(conversationId: string) {
    const session = this.sessions.get(conversationId);
    if (!session) return;
    clearTimeout(session.idle);
    session.tools.cancel();
    this.sessions.delete(conversationId);
  }

  private state(lane: Lane, error?: string) {
    this.deps.emit({
      type: "state",
      conversationId: lane.conversationId,
      state: lane.running ? "running" : lane.waiting.length ? "queued" : "idle",
      waiting: lane.waiting.length,
      ...(error ? { error } : {}),
    });
  }

  private pump() {
    const limit = this.deps.concurrency ?? PRIVATE_TURN_CONCURRENCY;
    while (!this.closed && this.running < limit) {
      const next = [...this.lanes.values()]
        .filter((lane) => !lane.running && lane.waiting.length)
        .sort((a, b) => {
          const pa = a.waiting[0]!.priority === "person" ? 0 : 1, pb = b.waiting[0]!.priority === "person" ? 0 : 1;
          return pa - pb || a.waiting[0]!.order - b.waiting[0]!.order;
        })[0];
      if (!next) return;
      this.running += 1;
      void this.turn(next).finally(() => {
        this.running -= 1;
        this.pump();
      });
    }
  }

  /** The conversation's live session, rebuilt when its Mico, notes or tools changed or it expired. */
  private async session(mico: PrivateMico, conversationId: string, signal: AbortSignal): Promise<Session> {
    const store = this.deps.store();
    const notes = store.listNotes(mico.id);
    const key = digest([
      store.scope, mico.id, mico.revision, conversationId, notes.map((note) => [note.path, note.updatedAt]),
      this.deps.toolsKey?.(mico) ?? "",
    ]);
    let session = this.sessions.get(conversationId);
    if (session?.key !== key) {
      if (session) this.drop(conversationId);
      const workspace = this.deps.workspace(mico.id);
      const tools = await this.deps.tools(mico, workspace, conversationId);
      if (signal.aborted || this.closed) {
        tools.cancel();
        throw new Error("This turn was stopped.");
      }
      const window = store.recentMessages(conversationId, PRIVATE_HISTORY_MESSAGES);
      session = {
        key,
        micoId: mico.id,
        instructions: privateInstructions(mico, notes),
        tools,
        window,
        lastSeq: window.at(-1)?.seq ?? 0,
      };
      this.sessions.set(conversationId, session);
    } else {
      // Warm: only the messages stored since the last turn are read.
      const fresh = store.messages(conversationId, session.lastSeq);
      if (fresh.length) {
        session.window = trimWindow([...session.window, ...fresh]);
        session.lastSeq = fresh.at(-1)!.seq;
      }
    }
    clearTimeout(session.idle);
    return session;
  }

  private release(conversationId: string, session: Session) {
    if (this.sessions.get(conversationId) !== session) return;
    clearTimeout(session.idle);
    session.idle = setTimeout(() => this.drop(conversationId), this.deps.idleMs ?? PRIVATE_SESSION_IDLE_MS);
    session.idle.unref?.();
  }

  private async turn(lane: Lane) {
    const { conversationId } = lane;
    lane.waiting = [];
    const controller = new AbortController(), runId = randomUUID();
    lane.running = { controller, runId };
    this.state(lane);
    let draft = "";
    let session: Session | undefined;
    let error: string | undefined;
    let lastPending: number | undefined;
    try {
      const store = this.deps.store();
      const mico = store.getMico(lane.micoId);
      // The engine is checked first: a refused one (Credits without consent) starts no tool.
      const access = await this.deps.model(mico);
      session = await this.session(mico, conversationId, controller.signal);
      // Every person message not yet answered is part of this turn. Messages sent during the
      // previous turn are stored before its answer, so the answered mark, not the order, decides.
      const answered = this.answered.get(conversationId)
        ?? session.window.findLast((message) => message.role === "assistant")?.seq ?? 0;
      const pending = session.window.filter((message) => message.role === "user" && message.seq > answered);
      if (!pending.length) return;
      lastPending = pending.at(-1)!.seq;
      const tools = session.tools, workspace = this.deps.workspace(mico.id);
      const request: AgentRunRequest = {
        ...access,
        botId: mico.id,
        threadId: conversationId,
        runId,
        prompt: pending.map(privateMessageContent).join("\n\n"),
        instructions: session.instructions,
        history: session.window.filter((message) => !pending.includes(message)).map((message) => ({
          id: message.id,
          createdAt: message.createdAt,
          role: message.role,
          content: privateMessageContent(message),
        })),
        tools: tools.definitions,
        contextStrategy: "current",
        usageOperationKind: "answer",
        executeTool: (name, args) => tools.execute(name, args, { runId, signal: controller.signal }),
      };
      const context: Partial<AdapterContext> = {
        operationId: runId,
        traceId: runId,
        userId: "private",
        spaceId: "private",
        botId: mico.id,
        botName: mico.name,
        runId,
        signal: controller.signal,
        desktopWorkspace: true,
        resolveNativeWorkspace: async () => workspace,
      };
      let separate = false;
      for await (const event of this.deps.runtime.run(request, context)) {
        if (controller.signal.aborted) break;
        if (event.type === "text") {
          draft = event.replace ? event.text : draft + (separate && draft ? "\n\n" : "") + event.text;
          separate = false;
          this.deps.emit({ type: "draft", conversationId, text: draft });
        } else if (event.type === "turn") separate = true;
        else if (event.type === "tool") this.deps.emit({ type: "activity", conversationId, text: event.name });
        else if (event.type === "progress" && event.activity) this.deps.emit({ type: "activity", conversationId, text: event.text.slice(0, 200) });
        else if (event.type === "ask" || event.type === "takeover") {
          const question = event.type === "ask" ? event.text : event.reason;
          draft = draft ? `${draft}\n\n${question}` : question;
        } else if (event.type === "done") {
          if (event.text && !draft) draft = event.text;
        }
      }
      if (!draft.trim() && !controller.signal.aborted) throw new Error("The model did not answer.");
      // Stopped or answered: these messages are not asked again. The answer itself joins the
      // window on the next turn, which reads it with anything sent meanwhile, in order.
      this.answered.set(conversationId, lastPending);
      if (!draft.trim()) return;
      const { message } = store.appendMessage(conversationId, {
        role: "assistant",
        text: draft,
        ...(controller.signal.aborted ? { incomplete: true as const } : {}),
      });
      this.deps.emit({ type: "message", message });
    } catch (failure) {
      const stopped = controller.signal.aborted;
      if (!stopped) error = failureText(failure);
      let kept = false;
      if (draft.trim()) {
        try {
          const { message } = this.deps.store().appendMessage(conversationId, { role: "assistant", text: draft, incomplete: true });
          kept = true;
          this.deps.emit({ type: "message", message });
        } catch {
          /* The store closed (sign-out); nothing is kept. */
        }
      }
      // A failure before any answer leaves the messages waiting, so the next send retries them.
      if ((stopped || kept) && lastPending !== undefined) this.answered.set(conversationId, lastPending);
    } finally {
      lane.running = undefined;
      if (session) this.release(conversationId, session);
      if (!lane.waiting.length) this.lanes.delete(conversationId);
      this.state(lane, error);
    }
  }
}
