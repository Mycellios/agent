import { createHash } from "node:crypto";
import { access, inputs, latest } from "./follow-ups.js";
import { expect, it, vi } from "vitest";
import { pendingChatPlans, matchChatPlans, type RelatedRecord } from "./proactive-event-context.js";

vi.mock("./follow-ups.js", () => ({ access: vi.fn(), inputs: vi.fn(), latest: vi.fn() }));

const now = Date.parse("2026-12-15T09:00:00Z");
const plan = { id: "chat-message", ref: "MCO-123", at: now - 86400000 };
const meeting = { summary: "Private meeting MCO-123", start: { dateTime: "2026-12-16T09:00:00", timeZone: "UTC" } };
const reply = { subject: "Re: secret MCO-123", messageTimestamp: new Date(now).toISOString() };

it("joins four sources by a unique private plan, independent of order and duplicate rows", () => {
  const records: RelatedRecord[] = [
    { source: "gmail", item: reply, changed: true },
    { source: "outlook_mail", item: reply, changed: false },
    { source: "calendar", item: meeting, changed: false },
    { source: "outlook_calendar", item: meeting, changed: false },
  ];
  const expected = [{ chatMessageId: plan.id, meetings: ["calendar", "outlook_calendar"], replySubjects: ["gmail", "outlook_mail"] }];
  expect(matchChatPlans([plan], records, now)).toEqual(expected);
  expect(matchChatPlans([plan], [...records.reverse(), ...records], now)).toEqual(expected);
  expect(matchChatPlans([plan, { ...plan, id: "other" }], records, now)).toEqual([]);
  expect(matchChatPlans([plan], records.map(r => ({ ...r, changed: false })), now)).toEqual([]);
});
it("ignores cancelled, stale, ambiguous and unrelated subjects", () => {
  expect(matchChatPlans([plan], [
    { source: "calendar", item: { ...meeting, status: "cancelled" }, changed: true },
    { source: "calendar", item: { ...meeting, start: { dateTime: "2026-12-12T10:00:00Z" } }, changed: true },
    { source: "gmail", item: { ...reply, subject: "Re: MCO-123 and MCO-345" }, changed: true },
    { source: "outlook_mail", item: { ...reply, messageTimestamp: new Date(plan.at).toISOString() }, changed: true },
    { source: "outlook_mail", item: { ...reply, subject: "New topic MCO-123" }, changed: true },
  ], now)).toEqual([]);
});

it("relates an exact quoted everyday subject or a distinctive Spanish title near the commitment time", () => {
  const subject = "entrega del prototipo";
  const chat = { id: "propio", at: plan.at, subject, text: "necesito preparar la revisión del catálogo", due: now + 86400000 };
  const rows: RelatedRecord[] = [
    { source: "outlook_mail", item: { ...reply, subject: "RE: Entrega del prototipo" }, changed: true },
    { source: "calendar", item: { ...meeting, summary: "Revisión del catálogo" }, changed: false },
  ];
  expect(matchChatPlans([chat], rows, now)).toEqual([
    { chatMessageId: "propio", meetings: ["calendar"], replySubjects: ["outlook_mail"] },
  ]);
  expect(matchChatPlans([{ ...chat, due: now }], rows, now)[0]?.meetings).toEqual([]);
  expect(matchChatPlans([{ ...chat, subject: "entrega" }], rows, now)).toEqual([]);
});

it("requires current consent, an unchanged owner message and a fully processed private chat", async () => {
  const scope = { botId: "bot", userId: "owner", spaceId: "space", threadId: "chat" };
  const text = "Espero una respuesta sobre «Entrega del prototipo».";
  const original = { id: "m", text, at: new Date(plan.at).toISOString() };
  const snapshot = { row: { lastSeq: 12 }, state: { items: [{ source: "m", topic: "waiting",
    evidenceHash: createHash("sha256").update(text).digest("hex") }] } };
  vi.mocked(access).mockResolvedValue({ scope } as never);
  vi.mocked(latest).mockResolvedValue(snapshot as never);
  vi.mocked(inputs).mockImplementation(async (_db, _session, _after, _now, _secret, retained) =>
    ({ messages: retained ? [original] : [], sequences: new Map(), more: false, last: 12 }));
  const load = () => pendingChatPlans({} as never, scope, new Date(now));
  expect(await load()).toMatchObject([{ id: "m", subject: "entrega del prototipo" }]);
  original.text += " Se canceló.";
  expect(await load()).toEqual([]);
  original.text = text;
  vi.mocked(inputs).mockResolvedValueOnce({ messages: [original], sequences: new Map(), more: false, last: 13 });
  expect(await load()).toEqual([]);
  vi.mocked(access).mockResolvedValue({ scope: { ...scope, botId: "otro" } } as never);
  expect(await load()).toEqual([]);
});
