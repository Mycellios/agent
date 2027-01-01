import { currentConflict } from "./assistance-conflict.js";
import { expect, it } from "vitest";
import { DEFAULT_FOLLOW_UP_SETTINGS as settings, FollowUpSettings } from "@mycellios/contracts";
import {
  explicitPlans,
  alertTime,
  followUpRequest,
  meaningful,
  recordReview,
  reviewAt,
  mergeFollowUps,
  restoreFollowUp,
  closeFollowUp,
  State,
} from "./follow-up-policy.js";

const empty: State = { items: [], contextStart: 0, lastAlert: null };
const message = {
  id: "m1",
  at: "2026-12-17T07:00:00Z",
  text: "Tengo que entregar el informe mañana a las 16:00.",
};
const plan = {
  title: "¿Revisamos el informe?",
  topic: "commitment",
  source: "m1",
  quote: "entregar el informe",
  due: "2026-12-18T16:00",
};
const merge = (items: unknown[], before = empty) =>
  mergeFollowUps(before, [message], { items, resolved: [] }, settings, "Europe/Madrid", "test-key");

it("skips acknowledgements but keeps a short change or cancellation", () => {
  for (const text of ["ok!", "👍", "Sí.", "muchas gracias", "Thanks", "obrigado"])
    expect(meaningful(text)).toBe(false);
  for (const text of ["Cancelado", "Ya lo envié", "OK, mañana a las 14"]) expect(meaningful(text)).toBe(true);
});
it("uses only selected topics, no tool access and exact source evidence", () => {
  const request = followUpRequest("model", [message], [], settings, "UTC");
  expect(request).not.toHaveProperty("tools");
  expect(JSON.parse(request.messages[1]!.content).topics).toEqual(["commitment", "waiting", "goal"]);
  expect(
    merge([
      { ...plan, source: "another" },
      { ...plan, quote: "fiction" },
      { ...plan, title: "token: abcdef" },
      { ...plan, due: "2026-12-19T16:00" },
      { ...plan, due: "2026-12-18T15:00" },
      { ...plan, topic: "idea" },
    ]).items,
  ).toEqual([]);
  expect(FollowUpSettings.safeParse({ ...settings, startHour: 20 }).success).toBe(false);
});
it("deduplicates, checks four hours before the local deadline and accepts an evidenced cancellation", () => {
  const state = merge([plan, plan]);
  expect(state.items).toHaveLength(1);
  const item = state.items[0]!;
  expect(item.due).toBe("2026-12-18T15:00:00.000Z");
  expect(alertTime(item, settings, "Europe/Madrid", new Date(message.at), null)?.toISOString()).toBe(
    "2026-12-18T11:00:00.000Z",
  );
  expect(alertTime(item, settings, "Europe/Madrid", new Date("2026-12-18T11:00Z"), "2026-12-18T10:00:00Z")?.toISOString())
    .toBe("2026-12-18T11:00:00.000Z");
  const last = "2026-12-18T11:00:00Z";
  expect(alertTime(item, settings, "UTC", new Date(last), last, [Date.parse(last)])?.toISOString())
    .toBe("2026-12-18T11:30:00.000Z");
  expect(alertTime({ ...item, due: "2026-12-18T11:20Z" }, settings, "UTC", new Date(last), last, [Date.parse(last)])?.toISOString())
    .toBe("2026-12-18T11:05:00.000Z");
  expect(alertTime({ ...item, notified: true }, settings, "UTC", new Date(message.at), null)).toBeNull();
  const cancelled = mergeFollowUps(
    state,
    [{ ...message, text: "Cancelado el informe" }],
    { items: [], resolved: [{ source: "m1", id: item.id, quote: "Cancelado el informe" }] },
    settings,
    "Europe/Madrid",
    "test-key",
  );
  expect(cancelled.items).toEqual([]);
});
it("moves a morning deadline into the previous evening, never sends a late alert or alerts on ideas", () => {
  const early = { ...merge([plan]).items[0]!, due: "2026-12-18T08:00:00Z" };
  expect(alertTime(early, settings, "UTC", new Date(message.at), null)?.toISOString()).toBe(
    "2026-12-17T18:00:00.000Z",
  );
  expect(alertTime(early, settings, "UTC", new Date(early.due), null)).toBeNull();
  expect(
    alertTime({ ...early, topic: "idea" }, { ...settings, idea: true }, "UTC", new Date(message.at), null),
  ).toBeNull();
});
it("keeps explicit plans, replies and optional ideas locally without inventing times", () => {
  const messages = [
    "Necesito responder a Ana",
    "Voy a preparar el presupuesto",
    "Una idea: otro formato",
    "No he terminado",
  ].map((text, i) => ({ ...message, id: String(i), text }));
  const result = explicitPlans(messages, empty, "UTC");
  expect(result.items.map((it) => it.topic)).toEqual(["waiting", "goal", "idea"]);
  expect(result.items.every((it) => it.due === null)).toBe(true);
  expect(mergeFollowUps(empty, messages, result, settings, "UTC", "").items.map((it) => it.topic)).toEqual([
    "waiting",
    "goal",
  ]);
});
it("recognizes a completed plan without treating an unrelated cancellation as evidence", () => {
  const state = merge([plan]);
  for (const text of ["No he terminado", "Tengo que cancelar el vuelo", "Ya terminaron otro informe"])
    expect(explicitPlans([{ ...message, text }], state, "UTC").resolved).toEqual([]);
  expect(explicitPlans([{ ...message, text: "Ya la envié." }], state, "UTC").resolved).toHaveLength(1);
});

it.each([
  ["I need to send the proposal on Friday at 15:00", "I sent the proposal"],
  ["Tengo que enviar la propuesta el viernes a las 15:00", "Ya envié la propuesta"],
  ["I need to reserve a hotel by Friday", "Done, I already reserved the hotel"],
])("matches a weekday deadline by its complete object: %s", (text, done) => {
  const plans = [text, text + " for Kai"].map((text, i) => ({ ...message, id: String(i), text }));
  const result = explicitPlans([...plans, { ...message, text: done }], empty, "UTC");
  expect(result.items.map((item) => item.source)).toEqual(["1"]);
});

it.each([
  ["fr", "Mon train arrive demain à Paris à 18h30.", "Demain, j’ai rendez-vous avec Léa à Paris à 17h00.", "Paris", "Léa", "Bonjour"],
  ["ja", "明日18時30分に東京に到着します。", "明日17時に東京で美咲と会います。", "東京", "美咲", "こんにちは"],
])("grounds %s conflicts in both original messages, including on replay", (language, arrival, meeting, place, person, greeting) => {
  const sources = [{ ...message, text: arrival }, { ...message, id: "m2", text: meeting }];
  const conflict = { language, arrival: { source: "m1", quote: arrival }, meeting: { source: "m2", quote: meeting }, place, person, day: "2026-12-18", arrivalTime: "18:30", meetingTime: "17:00" };
  const check = (patch = {}) => mergeFollowUps(empty, sources, { items: [], resolved: [], conflict: { ...conflict, ...patch } }, settings, "UTC", "", true);
  expect(check().conflict?.draft).toContain(greeting);
  const c = check().conflict!;
  expect(currentConflict(c, sources, "UTC")).toBe(true);
  expect(currentConflict(c, sources.slice(1), "UTC")).toBe(false);
  expect(currentConflict(c, [{ ...sources[0]!, text: "edited" }, sources[1]!], "UTC")).toBe(false);
  expect(currentConflict(c, [...sources, { ...message, id:"m3", text:language === "fr" ? "Le rendez-vous est annulé." : "予定を変更します。" }], "UTC")).toBe(false);
  for (const patch of [{ person: "Invented" }, { place: "Madrid" }, { meetingTime: "14:00" }, { day: "2026-12-19" }, { arrival: { source: "m1", quote: "fake" } }, { draft: "https://bad.test" }])
    expect(check(patch).conflict).toBeUndefined();
  expect(mergeFollowUps(empty, sources, { items: [], resolved: [], conflict }, settings, "UTC", "").conflict).toBeUndefined();
  expect(followUpRequest("model", sources, [], settings, "UTC", true)).toMatchObject({ max_tokens: 850 });
});

it("adapts review windows per connection, decays after inactivity and resets on useful work", () => {
  const ordinary = { ...message, text: "¿Cómo funciona un mapa?" };
  const start = Date.parse(ordinary.at);
  const minutes = (state: State, primary = false, connection = "a", hours = 0) => {
    const now = start + hours * 3600000;
    const source = { ...ordinary, at: new Date(now).toISOString() };
    return (reviewAt(state, [source], connection, primary, now) - now) / 60000;
  };
  const state = { ...empty };
  expect(minutes(state)).toBe(1);
  expect(minutes(state, true)).toBe(15);
  for (const wait of [1, 15, 60, 60]) {
    recordReview({ ...state }, state, "a", start);
    expect(minutes(state)).toBe(wait);
  }
  expect(minutes(state, false, "b")).toBe(1);
  recordReview({ ...state }, state, "b", start);
  expect(minutes(state)).toBe(60);
  expect(minutes(state, false, "a", 2)).toBe(15);
  expect(minutes(state, false, "a", 4)).toBe(1);
  expect(reviewAt(state, [ordinary, message], "a", false, start)).toBe(start + 60000);
  const changed = mergeFollowUps(state, [message], explicitPlans([message], state, "UTC"), settings, "UTC", "key");
  recordReview(state, changed, "a", start);
  expect(minutes(changed)).toBe(1);
  const correction = { ...ordinary, text: "Corrección, ya lo envié" };
  expect(reviewAt(changed, [correction], "a", true, start)).toBe(start + 60000);
});

const correctionSource = (text: string, hour = 8) => ({
  id: "change-" + hour, at: new Date(Date.parse(message.at) + (hour - 7) * 3600000).toISOString(), text,
});
function localChanges(state: State, ...messages: typeof message[]) {
  return mergeFollowUps(state, messages, explicitPlans(messages, state, "UTC"), settings, "UTC", "");
}

it.each([
  ["Tengo que enviar el informe mañana a las 16:00.", "Corrección, mañana a las 18:00", "Ana se encarga del informe"],
  ["I need to send the report tomorrow at 16:00.", "Correction, tomorrow at 18:00", "Ana will handle the report"],
])("tracks corrections and handoffs with a stable id and one reversible snapshot: %s", (text, change, handoff) => {
  const initial = localChanges(empty, { ...message, text });
  const plan = initial.items[0]!;
  plan.notified = true;
  initial.drafts = [{ permission: "p", evidence: [plan.draftKey!], kind: "commitment", text: "Obsolete" }];
  const moved = localChanges(initial, correctionSource(change));
  expect(moved.items).toHaveLength(1);
  expect(moved.items[0]).toMatchObject({ id: plan.id, due: "2026-12-18T18:00:00.000Z", notified: false });
  expect(moved.drafts).toEqual([]);
  expect(initial.drafts).toHaveLength(1);
  const history = moved.changes![0]!;
  expect(history).toMatchObject({ kind: "updated", quote: change, previous: { quote: text } });
  const restored = restoreFollowUp(State.parse(moved), plan.id, history.version, new Date("2026-12-17T08:30Z"))!;
  expect(restored.items[0]).toMatchObject(plan);
  expect(restoreFollowUp(restored, plan.id, history.version)).toBeNull();
  expect(localChanges(restored, correctionSource(change)).items).toEqual(restored.items);
  const delegated = localChanges(moved, correctionSource(handoff, 9));
  expect(delegated.items).toHaveLength(1);
  expect(delegated.items[0]).toMatchObject({ id: plan.id, topic: "waiting", due: null, title: handoff });
  expect(delegated.changes).toHaveLength(1);
  expect(delegated.changes![0]).toMatchObject({ kind: "handoff", previous: moved.items[0] });
  expect(restoreFollowUp(delegated, plan.id, history.version)).toBeNull();
});

it("processes corrections in order in one review, then reopens a cancellation without replaying it", () => {
  const changed = localChanges(empty, message, correctionSource("El informe pasa al sábado a las 14:00"));
  expect(changed.items).toHaveLength(1);
  expect(changed.items[0]?.due).toBe("2026-12-19T14:00:00.000Z");
  const cancel = correctionSource("Cancelado el informe", 9);
  const closed = localChanges(changed, cancel);
  expect(closed.items).toEqual([]);
  expect(closed.changes![0]?.kind).toBe("cancelled");
  const row = closed.changes![0]!;
  const reopened = restoreFollowUp(closed, row.previous.id, row.version, new Date("2026-12-17T10:00Z"))!;
  expect(reopened.items[0]).toMatchObject(changed.items[0]!);
  expect(localChanges(reopened, cancel)).toEqual(reopened);
  expect(closeFollowUp(reopened, row.previous.id, cancel)).toBe(reopened);
});

it("checks references and current versions before accepting model revisions or undo", () => {
  const before = merge([plan]);
  const id = before.items[0]!.id;
  const update = (text: string, replaces = id) => mergeFollowUps(before, [correctionSource(text)], {
    items: [{ ...plan, source: "change-8", quote: text, title: "Ana revisa el informe", topic: "waiting", replaces, handoff: true }],
    resolved: [{ source: "change-8", quote: text, id: replaces }],
  }, settings, "UTC", "");
  const changed = update("Informe entregado, Ana se encarga del informe");
  expect(changed.items[0]).toMatchObject({ id, due: null, topic: "waiting" });
  expect(changed.changes![0]?.kind).toBe("handoff");
  changed.items[0]!.title = "Manual edit";
  expect(restoreFollowUp(changed, id, changed.changes![0]!.version)).toBeNull();
  expect(update("Ana se encarga del informe", "invented").items).toEqual(before.items);
  for (const text of ["Ana no se encarga del informe", "Ana se encarga del recibo", "¿Ana se encarga del informe?", "El informe sigue pendiente"])
    expect(update(text).items).toEqual(before.items);
});

it("leaves ambiguous, negated and invented model closures open", () => {
  const before = localChanges(empty, message, correctionSource("Voy a enviar el informe de gastos"));
  expect(before.items).toHaveLength(2);
  for (const text of ["Cancelado el informe", "Ya lo hice", "No he enviado el informe", "Terminé el vuelo", "Voy a cancelar el informe"]) {
    const changed = mergeFollowUps(before, [correctionSource(text, 9)], {
      items: [], resolved: [{ id: before.items[0]!.id, source: "change-9", quote: text }],
    }, settings, "UTC", "");
    expect(changed.items).toEqual(before.items);
  }
});

it("lets a verified peer result be reopened without reusing the old receipt", () => {
  const before = merge([plan]);
  const id = before.items[0]!.id;
  const peer = { ...correctionSource("Otro Mico confirmó la entrega."), id: "peer:receipt" };
  const closed = closeFollowUp(before, id, peer);
  expect(closed.items).toEqual([]);
  const row = closed.changes![0]!;
  expect(row.kind).toBe("completed");
  const reopened = restoreFollowUp(closed, id, row.version, new Date("2026-12-17T09:00Z"))!;
  expect(closeFollowUp(reopened, id, peer)).toEqual(reopened);
});
