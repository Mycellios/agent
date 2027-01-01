import { expect, it } from "vitest";
import { globalFollowUps, nextFollowUpChange } from "./global-follow-ups.js";
import type { AssistanceView } from "./assistance.js";
import type { AssistanceOffer } from "./assistance.js";
import { followUpList } from "./assistance.js";

const now = Date.parse("2026-12-21T10:00Z");
const offer = (
  id: string,
  kind: AssistanceOffer["kind"],
  patch?: Partial<AssistanceOffer>,
): AssistanceOffer => ({
  id,
  kind,
  title: id,
  draft: "",
  sources: [],
  due: null,
  notBefore: null,
  laterUntil: null,
  useful: false,
  ...patch,
});

it("keeps commitments before goals after upcoming deadlines", () => {
  const urgent = { due: "2026-12-21T15:00Z" };
  const offers = [
    offer("1", "commitment", urgent),
    offer("2", "commitment", urgent),
    offer("3", "commitment"),
    offer("4", "goal"),
    offer("5", "idea"),
  ];
  const result = followUpList(offers, now);
  expect(result.first.map((item) => item.id)).toEqual(["1", "2", "3"]);
  expect(result.more.map((item) => item.id)).toEqual(["4", "5"]);
  expect(followUpList(offers.slice(0, 3), now).first).toEqual(offers.slice(0, 3));
});

it("keeps open and snoozed items when an older host omitted the unset dates", () => {
  const open = offer("old", "goal");
  const later = offer("later", "waiting", { laterUntil: now + 60000 });
  for (const item of [open, later]) {
    Reflect.deleteProperty(item, "due");
    Reflect.deleteProperty(item, "notBefore");
  }
  const list = followUpList([open, later, offer("invalid", "goal", { due: "" })], now);
  expect(list.first).toEqual([open]);
  expect(list.later).toEqual([later]);
});

it("keeps snoozed and future items separate until their time comes", () => {
  const offers = [
    offer("1", "conflict", { laterUntil: now + 1, due: "2026-12-21T11:00Z" }),
    offer("2", "waiting", { notBefore: "2026-12-21T10:01Z" }),
    offer("3", "unblocked"),
  ];
  expect(followUpList(offers, now)).toEqual({
    first: [offers[2]],
    more: [],
    later: offers.slice(0, 2),
  });
  expect(followUpList(offers, now + 60_000).first).toEqual(offers);
});

it("promotes only the latest batch until the exact hour without overriding availability", () => {
  const offers = [
    offer("pin", "goal", { pinned: true }),
    offer("old", "goal", { alertAt: now - 1 }),
    offer("future", "idea", { alertAt: now + 1 }),
    offer("new", "goal", { alertAt: now }),
    offer("later", "waiting", { alertAt: now, laterUntil: now + 3_600_000 }),
    offer("wait", "unblocked", { alertAt: now, notBefore: "2026-12-21T11:00Z" }),
    offer("invalid", "goal", { alertAt: now, due: "invalid" }),
    offer("soon", "idea", { due: "2026-12-21T13:00Z" }),
    offer("missed", "waiting", { due: "2026-12-21T09:00Z" }),
  ];
  expect(followUpList(offers, now).first.map((o) => o.id)).toEqual(["new", "pin", "soon"]);
  const stable = offers.filter((o) => o.id !== "future");
  expect(followUpList(stable, now + 3_599_999).first[0]?.id).toBe("new");
  expect(followUpList(stable, now + 3_600_000).first.map((o) => o.id)).toEqual([
    "pin",
    "soon",
    "missed",
  ]);
});

it("binds sent history to its Space and suppresses older promotions even after closure", () => {
  const pin = offer("pin", "goal", { pinned: true });
  const item = offer("same", "idea");
  const local = {
    bots: [],
    offers: [pin, { ...item, alertAt: now - 500 }],
    history: [],
  } as unknown as AssistanceView;
  const remote = {
    server: "b",
    spaceId: "1",
    name: "B",
    update: async () => {},
    view: {
      ...local,
      offers: [item],
      history: [{ id: item.id, kind: item.kind, action: "sent" as const, at: now }],
    },
  };
  const list = globalFollowUps(local, [remote], now);
  expect(list.first[0]?.origin).toBe(remote);
  expect(list.first[1]?.item.id).toBe("pin");
  expect(nextFollowUpChange(local, [remote], now)).toBe(now + 3_600_000);
  expect(globalFollowUps(local, [remote], now + 3_600_000).first[0]?.item.id).toBe("pin");
  remote.view.offers = [];
  expect(globalFollowUps(local, [remote], now).first[0]?.item.id).toBe("pin");
});

it("rotates hosts at equal urgency, preserving nearby deadlines and actionable replies", () => {
  const due = "2026-12-21T11:00Z";
  const offers = ["1", "2", "3"].map((id) => offer(id, "commitment", { due }));
  offers.push(offer("goal", "goal"), offer("reply", "waiting"), offer("ready", "unblocked"));
  const local = { bots: [], offers, history: [] } as unknown as AssistanceView;
  const remote = {
    server: "b",
    spaceId: "1",
    name: "B",
    update: async () => {},
    view: { ...local, offers: offers.slice(0, 2) },
  };
  const { first, more } = globalFollowUps(local, [remote], now);
  expect([...first, ...more].slice(0, 5).map((o) => o.origin?.server)).toEqual([
    undefined,
    "b",
    undefined,
    "b",
    undefined,
  ]);
  expect(more.slice(-3).map((o) => o.item.id)).toEqual(["reply", "ready", "goal"]);
  expect(nextFollowUpChange(local, [remote], now)).toBe(Date.parse(due) + 1);
});
