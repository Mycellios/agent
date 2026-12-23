import { expect, it } from "vitest";
import { detectPlans, delayMinutes } from "./assistance-policy.js";
const now = Date.parse("2026-12-23T08:00:00Z");
const train = "My train arrives in Berlin at 10:30 on Friday.";
const meeting = "I agreed to meet Kai at Berlin station at 10:00 on Friday.";
const plans = (...texts: string[]) =>
  detectPlans(
    texts.map((text, i) => ({
      id: String(i),
      at: new Date(now + i).toISOString(),
      text,
    })),
    "UTC",
    now,
  );
it("matches two dated plans, including a single message, and invalidates a corrected conflict", () => {
  expect(plans(train, meeting).conflicts[0]).toMatchObject({
    due: "2026-12-25T10:00:00.000Z",
    sources: ["0", "1"],
  });
  expect(plans(train + " " + meeting).conflicts[0]?.sources).toEqual(["0"]);
  expect(plans(train, meeting, "Correction. " + train.replace("10:30", "09:00")).conflicts).toEqual([]);
  expect(plans(train, meeting, "I moved my meeting with Kai to 11:00.").conflicts).toEqual([]);
  expect(plans(train, meeting, "I cancelled my meeting with Kai.").conflicts).toEqual([]);
});
it("rejects different dates, cities, ambiguous people, tentative and third-party plans", () => {
  for (const other of [
    meeting.replace("Berlin", "Rome"),
    meeting.replace("Friday", "Saturday"),
    meeting.replace("I agreed", "Anna agreed"),
    meeting + "?",
    "Maybe " + meeting,
    meeting.replace("10:00", "10:00 EST"),
  ])
    expect(plans(train, other).conflicts).toEqual([]);
  expect(
    plans(train.replace("Berlin", "San Francisco"), meeting.replace("Berlin", "San Diego")).conflicts,
  ).toEqual([]);
});
it("understands Spanish and retains the earliest meeting", () => {
  const result = plans(
    "Mi tren llega a Madrid mañana a las 12:30.",
    "He quedado con Ana en Madrid mañana a las 12:00.",
    "Tengo una reunión con Luis en Madrid mañana a las 11:00.",
  );
  expect(result.conflicts).toHaveLength(1);
  expect(result.conflicts[0]?.draft).toContain("Luis");
});
it.each([
  ["Mi tren llega a las 12:30 a Sevilla mañana", "He quedado con Ana a las 12:00 en Madrid mañana", 0],
  ["Mi tren llega a Madrid mañana a las 12:30", "He quedado con Ana mañana a las 12:00 en Madrid", 1],
  ["My flight lands in Berlin tomorrow at 10:30", "I have a meeting with Kai in Berlin tomorrow at 10:00", 1],
] as const)("extracts locations independently of word order: %s", (arrival, appointment, count) => {
  expect(plans(arrival, appointment).conflicts).toHaveLength(count);
});
it("uses adaptive spacing with four-hour decay", () => {
  expect(delayMinutes("quiet", "goal", [], now)).toBe(60);
  expect(delayMinutes("active", "conflict", [], now)).toBe(7.5);
  expect(
    delayMinutes("normal", "goal", [{ kind: "goal", action: "sent", at: now - 14400000, id: "x" }], now),
  ).toBe(45);
});

import { checkMailbox, verifiedApproval } from "./assistance-mail.js";
import { withinBudget, initial } from "./assistance-store.js";
import { AssistanceUpdate } from "@mycellios/contracts";
import type { ConnectorProvider } from "@mycellios/adapter-kit";

const condition = "I can book the venue once Maya approves quote Q-184.";
const wait = plans(condition).waits[0]!;
const sent = {
  messageId: "sent",
  threadId: "t",
  labelIds: ["SENT"],
  subject: "Quote Q-184",
  sender: "me@example.test",
  to: "Maya <maya@example.test>",
  internalDate: now - 2000,
};
const answer = {
  messageId: "incoming",
  threadId: "t",
  labelIds: ["INBOX"],
  subject: "Re: Quote Q-184",
  sender: "maya@example.test",
  to: "me@example.test",
  internalDate: now + 1000,
  messageText: "I approve quote Q-184. Please book the venue.",
};
it("only accepts a unique approval from the recipient in the same thread with current Sent evidence", () => {
  expect(verifiedApproval(wait, [sent], [sent, answer], now + 2000)?.quote).toBe("I approve quote Q-184.");
  for (const change of [
    { sender: "maya@other.test" },
    { subject: "Q-1840" },
    { threadId: "other" },
    { messageText: "I will approve Q-184" },
    { messageText: "I do not approve Q-184" },
    { messageText: "I approve Q-184. I withdraw my approval." },
    { messageText: "I approve Q-184. Also Q-185" },
    { messageText: "I approve Q-184. " + "x".repeat(2000) },
    { internalDate: now - 1 },
  ]) {
    expect(verifiedApproval(wait, [sent], [sent, { ...answer, ...change }], now + 2000)).toBeNull();
  }
  expect(verifiedApproval(wait, [sent, sent], [sent, answer], now + 2000)).toBeNull();
  expect(verifiedApproval(wait, [sent], [answer], now + 2000)).toBeNull();
  expect(
    verifiedApproval(wait, [sent], [sent, answer, { ...sent, internalDate: now + 1500 }], now + 2000),
  ).toBeNull();
  expect(plans(condition, "I cancelled the venue for quote Q-184.").waits).toEqual([]);
});
it("pins the consented account and executes only the two Gmail reads", async () => {
  const calls: string[] = [];
  const connector = {
    async *execute(call, context) {
      calls.push(call.tool);
      expect(context.connectedConnections?.map((c) => c.providerRef)).toEqual(["account"]);
      expect(call.connectionId).toBe("box");
      yield {
        type: "result",
        data: {
          data: { messages: calls.length === 1 ? [sent] : [sent, answer] },
        },
      };
    },
  } satisfies Pick<ConnectorProvider, "execute">;
  const read = (list: (typeof wait)[]) =>
    checkMailbox(
      connector,
      {
        id: "box",
        connectorId: "composio",
        provider: "gmail",
        providerRef: "account",
        displayName: "Mail",
      },
      { userId: "u", spaceId: "s", botId: "b" },
      list,
      now + 2000,
    );
  expect(await read([wait, wait])).toEqual([]);
  expect(await read([wait])).toHaveLength(1);
  expect(calls).toEqual(["GMAIL_FETCH_EMAILS", "GMAIL_FETCH_MESSAGE_BY_THREAD_ID"]);
});
it("checks the shared reserve and all outstanding follow-up holds, rejecting untrusted settings", () => {
  const usage = { spent: 200, held: 800, used: 1100 };
  expect(withinBudget({ ...initial, limit: 1400 }, 2000, usage, 500)).toBe(false);
  expect(withinBudget({ ...initial, reserve: 401 }, 2000, usage, 500)).toBe(false);
  expect(withinBudget({ ...initial, reserve: 400, limit: 1500 }, 2000, usage, 500)).toBe(true);
  expect(
    AssistanceUpdate.safeParse({
      revision: 1,
      change: { kind: "rate", id: "x", action: "send" },
    }).success,
  ).toBe(false);
});
it("uses the local day boundary for an approval deadline and ignores a late reply", () => {
  const before = plans("I need Maya's approval for Q-184 before Friday.").waits[0]!;
  const by = plans("I need Maya's approval for Q-184 by Friday.").waits[0]!;
  expect(before.due).toBe("2026-12-25T00:00:00.000Z");
  expect(by.due).toBe("2026-12-25T23:59:00.000Z");
  const late = Date.parse(before.due!) + 1;
  expect(verifiedApproval(before, [sent], [sent, { ...answer, internalDate: late }], late)).toBeNull();
});

it("treats a declined suggestion as feedback and lets a useful rating clear its delay", () => {
  const declined = { action: "declined", at: now - 1000, kind: "goal", id: "one" } as const;
  expect(delayMinutes("normal", "goal", [declined], now)).toBeGreaterThan(59);
  expect(delayMinutes("normal", "goal", [declined, { ...declined, action: "useful", at: now }], now)).toBe(15);
  expect(delayMinutes("normal", "idea", [declined], now)).toBe(30);
});

it("cites the dated plan and every intervening time correction", () => {
  const result = plans(train, meeting, "It now arrives at 09:00", "It now arrives at 11:30");
  expect(result.conflicts[0]?.sources.sort()).toEqual(["0", "1", "2", "3"]);
});

it.each([
  "Actually, my train arrives at 9:00 am",
  "My train has been delayed to 09:00",
  "Mejor dicho, mi tren llega a las 9:00",
])("uses an unambiguous arrival correction without repeating the place or day: %s", (edit) => {
  const result = plans(train, meeting, edit);
  expect(result.conflicts).toEqual([]);
  expect(result.events[0]).toMatchObject({ time: "09:00", sources: ["0", "2"] });
});
