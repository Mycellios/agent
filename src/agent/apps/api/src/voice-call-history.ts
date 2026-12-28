import { randomUUID } from "node:crypto";
import { sanitizeReviewText, scheduleLocalMemoryReview } from "@mycellios/adapters";
import type { Actor, MessageBlock } from "@mycellios/contracts";
import { appendEventInTransaction, createThreadMessageInTransaction, runAsTenant } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import type { RouterDeps } from "./router.js";

type Line = { role: "user" | "bot"; text: string };
type Dependencies = Pick<RouterDeps, "prisma" | "events" | "jobs">;

// Keep the original position of a turn even when ASR finishes after the answer.
export class CallTranscript {
  private items = new Map<string, Line>();
  private remaining = 120_000;

  committed(id: string) {
    if (id && !this.items.has(id) && this.items.size < 500)
      this.items.set(id, { role: "user", text: "" });
  }

  final(id: string, role: Line["role"], raw: string) {
    if (!id || typeof raw !== "string" || !this.remaining) return;
    const prior = this.items.get(id);
    if (prior?.text || (prior && prior.role !== role) || (!prior && this.items.size >= 500)) return;
    const text = sanitizeReviewText(raw).replace(/\s+/g, " ").trim().slice(0, this.remaining);
    if (!text) return;
    this.remaining -= text.length;
    this.items.set(id, { role, text });
  }

  lines() {
    return [...this.items.values()].filter(line => line.text);
  }

  /** The provider can age out early audio during a long call. Search only the
   * finalized, sanitized lines already held for this call's private history. */
  excerpts(current: string, keywords: string) {
    const normalize = (value: string) => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
    const terms = [...new Set(normalize(keywords.slice(0, 160)).match(/[\p{L}\p{N}]+/gu))].slice(0, 8);
    const turns: Line[][] = [];
    for (const [id, line] of this.items) {
      if (id === current) break;
      if (!line.text) continue;
      if (!turns.length || line.role === "user") turns.push([]);
      turns.at(-1)!.push(line);
    }
    // Preserve chronology, and leave space for both sides of each exchange.
    const ranked = turns.map((turn, index) => {
      const text = normalize(turn.map(line => line.text).join(" "));
      const score = terms.filter(term => text.includes(term)).length;
      return { index, score, turn };
    });
    const chosen = terms.length
      ? ranked.filter(row => row.score).sort((a, b) => b.score - a.score || b.index - a.index).slice(0, 4)
      : ranked.filter(({ index }) => index < 2 || index >= ranked.length - 2);
    return chosen.sort((a, b) => a.index - b.index).flatMap(({ turn }) =>
      turn.slice(0, 2).map(({ role, text }) => ({ role, text: text.length > 360 ? text.slice(0, 359) + "…" : text })));
  }
}

// Extract short quotes, never infer a decision or turn a request into a completed task.
export function callRecap(lines: Line[], es: boolean) {
  const turns: Line[][] = [];
  for (const line of lines) {
    if (!turns.length || line.role === "user") turns.push([]);
    turns.at(-1)!.push(line);
  }
  // Prefer concrete commitments even when they came halfway through a long call.
  const priority = /\b(acordamos|decidimos|queda pendiente|pendientes?|tareas?|recuérdame|mañana|haré|voy a|plazo|agendado|agendada|agreed|decided|deadline|tomorrow|remind me|to do|will)\b/iu;
  const ranked = turns.map((turn, index) => ({
    turn, index,
    score: (turn.some(line => priority.test(line.text)) ? 4 : 0)
      + (turn.some(line => line.text.length > 24) ? 2 : 0)
      + (index === 0 ? 1 : 0),
  }));
  const selected = ranked.sort((a, b) => b.score - a.score || b.index - a.index)
    .slice(0, 4).sort((a, b) => a.index - b.index).map(entry => entry.turn);
  const agreements: string[] = [];
  const pending: string[] = [];
  const snippets = selected.map(turn => {
    const user = turn.find(line => line.role === "user");
    const reply = turn.at(-1);
    return [user, reply?.role === "bot" ? reply : undefined].map(line => {
      if (!line) return "";
      const label = line.role === "user" ? (es ? "Tú" : "You") : "Mico";
      const sentences = line.text.split(/(?<=[.!?])\s+/u);
      const quote = sentences.find(sentence => priority.test(sentence)) ?? line.text;
      const short = quote.length > 160 ? quote.slice(0, 157).trimEnd() + "…" : quote;
      const entry = label + " · " + short;
      // Only classify explicit first-person statements. Questions and suggestions
      // remain ordinary quotes, never confirmations of work.
      if (line.role === "user" && !/[?¿]/u.test(quote)) {
        if (/^(acordamos|decidimos|quedamos en|we agreed|we decided)\b/iu.test(quote)) {
          agreements.push(entry);
          return "";
        }
        if (/^(queda pendiente|pendiente|tengo que|recuérdame|(?:mañana )?haré|voy a|i need to|remind me|i will|to do)\b/iu.test(quote)) {
          pending.push(entry);
          return "";
        }
      }
      return entry;
    }).filter(Boolean).join("\n");
  });
  return [es ? "Resumen de la llamada" : "Call summary", ...snippets,
    agreements.length ? [es ? "Acuerdos" : "Agreements", ...agreements].join("\n") : "",
    pending.length ? [es ? "Pendientes" : "To do", ...pending].join("\n") : "",
  ].filter(Boolean).join("\n\n");
}

export async function saveCallHistory(deps: Dependencies, actor: Actor, botId: string, lines: Line[], es: boolean) {
  if (!lines.length) return;
  const taskKey = `mico-task:${botId}:call:${randomUUID()}`;
  const title = (es ? "Llamada · " : "Call · ") + new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC";
  await runAsTenant(actor, async () => {
    const saved = await deps.prisma.$transaction(async tx => {
      const owner = { userId: actor.userId, spaceId: actor.spaceId };
      const bot = await tx.bot.findFirst({
        where: { ...owner, id: botId, archivedAt: null },
        select: { thread: { select: { id: true, userId: true, spaceId: true, deleteAfter: true } } },
      });
      const main = bot?.thread;
      if (!main || main.userId !== owner.userId || main.spaceId !== owner.spaceId || main.deleteAfter) return;
      const call = await tx.thread.create({ data: {
        ...owner, taskBotId: botId, projectKey: `mico:${botId}`, taskKey, title, titleSource: "auto", startedBy: "user",
      } });
      async function append(threadId: string, role: Line["role"], blocks: MessageBlock[]) {
        const message = await createThreadMessageInTransaction(tx, {
          threadId, role, botId: role === "bot" ? botId : undefined, blocks, markUnread: false,
        });
        return appendEventInTransaction(tx, {
          spaceId: actor.spaceId, threadId, botId, type: "thread.message.created",
          payload: { messageId: message.id, seq: message.seq, role, blocks },
        });
      }
      for (const line of lines) await append(call.id, line.role, [{ kind: "text", text: line.text }]);
      const event = await append(main.id, "bot", [
        { kind: "text", text: callRecap(lines, es) },
        { kind: "thread_link", botId, threadId: call.id, title },
      ]);
      return { mainId: main.id, callId: call.id, seq: event.seq };
    }, { timeout: 30_000 });
    if (!saved) return;
    await Promise.all([
      deps.events.notify(saved.mainId, saved.seq),
      scheduleLocalMemoryReview(deps, saved.callId),
    ]).catch(() => getLogger().warn("Voice history follow-up failed"));
  });
}
