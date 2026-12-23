import { currentConflict } from "./assistance-conflict.js";
import { expect, it } from "vitest";
import { DEFAULT_FOLLOW_UP_SETTINGS as settings, FollowUpSettings } from "@mycellios/contracts";
import {
  explicitPlans,
  alertTime,
  followUpRequest,
  meaningful,
  mergeFollowUps,
  type State,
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
  expect(alertTime(item, settings, "Europe/Madrid", new Date(message.at), "2026-12-18T10:00:00Z")).toBeNull();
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
