import { expect, it } from "vitest";
import { DEFAULT_FOLLOW_UP_SETTINGS as settings, FollowUpSettings } from "@mycellios/contracts";
import { alertTime, followUpRequest, meaningful, mergeFollowUps, type State } from "./follow-up-policy.js";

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
