import { createHash } from "node:crypto";
import { z } from "zod";
import type { Source, State } from "./follow-up-policy.js";

export const Topic = z.enum(["commitment", "waiting", "goal", "idea"]);
export const PlanItem = z.object({
  id: z.string(),
  topic: Topic,
  title: z.string(),
  source: z.string(),
  quote: z.string().max(240).optional(),
  evidenceHash: z.string().optional(),
  draftKey: z.string().optional(),
  restoredAt: z.string().optional(),
  at: z.string(),
  due: z.string().nullable(),
  notified: z.boolean(),
});
type Item = z.infer<typeof PlanItem>;

// One step per plan, never a linked chain of prior versions. The review cursor
// keeps these snapshots encrypted in the same chat and history generation.
export const PlanChange = z.object({
  previous: PlanItem,
  kind: z.enum(["updated", "handoff", "completed", "cancelled"]),
  source: z.string(),
  quote: z.string().max(240),
  evidenceHash: z.string(),
  at: z.string(),
  version: z.string(),
});
export type PlanChange = z.infer<typeof PlanChange>;

function version(change: Omit<PlanChange, "version">, current?: Item) {
  // Alert delivery may flip notified after the edit. That is not a plan edit.
  const identity = (item: Item) => [
    item.id,
    item.source,
    item.evidenceHash,
    item.at,
    item.topic,
    item.title,
    item.due,
    item.quote,
    item.restoredAt,
    item.draftKey,
  ];
  return createHash("sha256")
    .update(
      JSON.stringify([
        identity(change.previous),
        change.previous.notified,
        change.kind,
        change.source,
        change.quote,
        change.at,
        change.evidenceHash,
        current && identity(current),
      ]),
    )
    .digest("hex");
}

function removeDraft(state: State, item: Item) {
  if (!state.drafts?.length) return;
  // A legacy item has no draft binding. Invalidate ambiguous generated text.
  state.drafts = state.drafts.filter((draft) =>
    item.draftKey ? !draft.evidence.includes(item.draftKey) : draft.kind !== item.topic,
  );
}

export function changePlan(
  state: State,
  previous: Item,
  source: Source,
  quote: string,
  kind: PlanChange["kind"],
  next?: Item,
) {
  const change = {
    previous: { ...previous },
    kind,
    source: source.id,
    quote: quote.slice(0, 240),
    evidenceHash: createHash("sha256").update(source.text).digest("hex"),
    at: source.at,
  };
  const history = (state.changes ?? []).filter((row) => row.previous.id !== previous.id);
  history.push({ ...change, version: version(change, next) });
  state.changes = history.slice(-24);
  removeDraft(state, previous);
  state.items = state.items.flatMap((item) =>
    item.id !== previous.id ? [item] : next ? [next] : [],
  );
}

export function closeFollowUp(
  state: State,
  id: string,
  source: Source,
  kind: "completed" | "cancelled" = "completed",
): State {
  const previous = state.items.find((item) => item.id === id);
  if (
    !previous ||
    Date.parse(source.at) <
      Math.max(Date.parse(previous.at), Date.parse(previous.restoredAt ?? previous.at))
  )
    return state;
  const result = { ...state };
  changePlan(result, previous, source, source.text, kind);
  return result;
}

export function restoreFollowUp(
  state: State,
  id: string,
  expected: string,
  now = new Date(),
): State | null {
  const change = state.changes?.find((row) => row.previous.id === id);
  if (!change || change.version !== expected) return null;
  const current = state.items.find((item) => item.id === id);
  if (version(change, current) !== expected || (!current && state.items.length >= 24)) return null;
  const previous = { ...change.previous, restoredAt: now.toISOString() };
  const result = {
    ...state,
    changes: state.changes!.filter((row) => row !== change),
    items: current
      ? state.items.map((item) => (item === current ? previous : item))
      : [...state.items, previous],
  };
  if (current) removeDraft(result, current);
  return result;
}
