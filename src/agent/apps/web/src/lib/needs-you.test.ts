import { expect, it } from "vitest";
import { needsYouEntries, needsYouPath, PC_AWAY_ALERT_MS } from "./needs-you";

const bot = (id: string, status: string, waiting = 0) => ({
  id, spaceId: "space", name: id, color: "#123456", status, ...(waiting ? { conversations: { waiting } } : {}),
});

it("lists what waits for the person: answers, takeovers and conversations to review", () => {
  const entries = needsYouEntries([{ bots: [bot("idle", "idle"), bot("asks", "waiting_input", 2), bot("screen", "waiting_takeover"), bot("side", "running", 1)] },
    { bots: [bot("asks", "waiting_input")] }]);
  expect(entries.map(entry => [entry.botId, entry.action, entry.count])).toEqual([
    ["asks", "answer", 0], ["asks", "review", 2], ["screen", "takeover", 0], ["side", "review", 1],
  ]);
  expect(needsYouEntries([{ bots: [bot("idle", "idle"), bot("busy", "running")] }])).toEqual([]);
});

it("leads an answer to the question and the rest to the Mico's main chat", () => {
  expect(needsYouPath({ botId: "a b", action: "answer" })).toBe("/app/a%20b?respond=1");
  expect(needsYouPath({ botId: "mico", action: "answer", waitingTaskThreadId: "side" })).toBe("/app/mico?respond=1&task=side");
  expect(needsYouPath({ botId: "mico", action: "review" })).toBe("/app/mico");
  expect(needsYouPath({ botId: "mico", action: "takeover" })).toBe("/app/mico");
});

it("carries the question and when it started waiting", () => {
  const [answer, takeover] = needsYouEntries([{ bots: [
    { ...bot("asks", "waiting_input"), waitingQuestion: "Which photo?", waitingSince: "2026-11-27T08:00:00.000Z" },
    { ...bot("screen", "waiting_takeover"), waitingQuestion: "ignored", waitingSince: "2026-11-27T09:00:00.000Z" },
  ] }]);
  expect(answer).toMatchObject({ action: "answer", question: "Which photo?", since: "2026-11-27T08:00:00.000Z" });
  expect(takeover).toMatchObject({ action: "takeover", since: "2026-11-27T09:00:00.000Z" });
  expect(takeover).not.toHaveProperty("question");
  expect(needsYouEntries([{ bots: [bot("old", "waiting_input")] }])[0]).not.toHaveProperty("question");
});

it("lists one row per PC away for a day, counting the roster's Micos that depend on it", () => {
  const now = Date.parse("2026-12-05T10:00:00.000Z");
  const entries = needsYouEntries([{ bots: [bot("ops", "idle"), bot("old", "idle"), bot("night", "idle"), bot("fine", "idle")] },
    { bots: [bot("writer", "waiting_input"), bot("ops", "idle")] }], [
    { botId: "ops", home: "mac", name: "MacBook", lastSeenAt: "2026-12-04T08:00:00.000Z" },
    { botId: "writer", home: "mac", name: "MacBook", lastSeenAt: "2026-12-04T08:00:00.000Z" },
    { botId: "old", home: "gone", name: null, lastSeenAt: null },
    { botId: "night", home: "desk", name: "Desk", lastSeenAt: "2026-12-04T22:00:00.000Z" },
    { botId: "elsewhere", home: "mac", name: "MacBook", lastSeenAt: "2026-12-04T08:00:00.000Z" },
  ], now);
  // The PC rows come after what the Micos themselves wait on; a PC switched off for the night is
  // not listed, nor a Mico outside the roster, and a Mico listed in two folders counts once.
  expect(entries.map(entry => [entry.key, entry.action, entry.count])).toEqual([
    ["writer:answer", "answer", 0], ["pc:mac", "move", 2], ["pc:gone", "move", 1],
  ]);
  expect(entries[1]).toMatchObject({ botId: "ops", home: "mac", homeName: "MacBook", since: "2026-12-04T08:00:00.000Z" });
  expect(entries[2]).toMatchObject({ botId: "old", home: "gone", homeName: null });
  expect(entries[2]).not.toHaveProperty("since");
  // Exactly a day away is listed; a minute less is not.
  const desk = [{ botId: "night", home: "desk", name: "Desk", lastSeenAt: "2026-12-04T10:00:00.000Z" }];
  expect(needsYouEntries([{ bots: [bot("night", "idle")] }], desk, now)).toHaveLength(1);
  expect(needsYouEntries([{ bots: [bot("night", "idle")] }], desk, now - PC_AWAY_ALERT_MS / 1440)).toEqual([]);
});

it("uses the server's learned threshold instead of the fixed day when it sends one", () => {
  const now = Date.parse("2026-12-05T10:00:00.000Z");
  const bots = [{ bots: [bot("night", "idle")] }];
  // Away 4 h from a PC whose usual absence is shorter: listed before a day.
  const early = [{ botId: "night", home: "desk", name: "Desk", lastSeenAt: "2026-12-05T06:00:00.000Z", alertAfter: "2026-12-05T09:00:00.000Z" }];
  expect(needsYouEntries(bots, early, now)).toHaveLength(1);
  // A PC usually off for a weekend: two days away is still not listed.
  const weekend = [{ botId: "night", home: "desk", name: "Desk", lastSeenAt: "2026-12-03T10:00:00.000Z", alertAfter: "2026-12-06T08:00:00.000Z" }];
  expect(needsYouEntries(bots, weekend, now)).toEqual([]);
  // An unreadable threshold falls back to the day.
  const broken = [{ botId: "night", home: "desk", name: "Desk", lastSeenAt: "2026-12-04T09:00:00.000Z", alertAfter: "soon" }];
  expect(needsYouEntries(bots, broken, now)).toHaveLength(1);
});

it("lists a Mico with failed turns in any chat until the person dismisses the newest one", () => {
  const mainChat = { ...bot("stuck", "idle"), runErrorId: "run-1" };
  const sideChat = { ...bot("side", "idle"), failedWork: { count: 3, latestRunId: "run-9", latestThreadId: "thread-7" } };
  const fine = { ...bot("fine", "idle"), runErrorId: null, failedWork: null };
  const entries = needsYouEntries([{ bots: [mainChat, fine] }]);
  expect(entries.map(entry => [entry.key, entry.action, entry.count])).toEqual([["stuck:error", "error", 1]]);
  expect(needsYouPath({ botId: "stuck", action: "error" })).toBe("/app/stuck");
  const side = needsYouEntries([{ bots: [sideChat] }]);
  expect(needsYouPath(side[0]!)).toBe("/app/side?task=thread-7");
  // A main-chat failure reported by failedWork has no thread and opens the main chat.
  const inMain = needsYouEntries([{ bots: [{ ...bot("m", "idle"), failedWork: { count: 1, latestRunId: "r", latestThreadId: null } }] }]);
  expect(needsYouPath(inMain[0]!)).toBe("/app/m");
  expect(needsYouEntries([{ bots: [mainChat, sideChat] }], [], Date.now(), new Set(["run-1", "run-9"]))).toEqual([]);
  expect(needsYouEntries([{ bots: [mainChat, sideChat] }], [], Date.now(), new Set(["run-1"])).map(entry => entry.key)).toEqual(["side:error"]);
  // A newer failure is a new error, even after an earlier one was dismissed.
  expect(needsYouEntries([{ bots: [{ ...mainChat, runErrorId: "run-2" }] }], [], Date.now(), new Set(["run-1"]))).toHaveLength(1);
});

it("turns several Micos stopped by their model provider into one row that leads to backups", () => {
  const stopped = (id: string, providerFailure?: true) => ({ ...bot(id, "idle"),
    failedWork: { count: 1, latestRunId: `run-${id}`, latestThreadId: null, ...(providerFailure ? { providerFailure } : {}) } });
  const grouped = needsYouEntries([{ bots: [stopped("a", true), stopped("b", true), stopped("c"), bot("asks", "waiting_input")] }]);
  expect(grouped.map(entry => [entry.key, entry.action, entry.count, Boolean(entry.providerGroup)])).toEqual([
    ["provider-failures", "error", 2, true], ["c:error", "error", 1, false], ["asks:answer", "answer", 0, false],
  ]);
  // One alone keeps its own row, which opens its chat.
  const single = needsYouEntries([{ bots: [stopped("a", true), bot("asks", "waiting_input")] }]);
  expect(single.map(entry => [entry.key, Boolean(entry.providerGroup)])).toEqual([["a:error", false], ["asks:answer", false]]);
});

it("turns failed turns of several Micos into one row that clears them all", () => {
  const failed = (id: string, extra = {}) => ({ ...bot(id, "idle"), ...extra });
  const entries = needsYouEntries([{ bots: [
    failed("a", { runErrorId: "run-a" }),
    failed("b", { failedWork: { count: 10, latestRunId: "run-b", latestThreadId: "thread-b" } }),
    failed("c", { failedWork: { count: 1, latestRunId: "run-c", latestThreadId: null } }),
    bot("asks", "waiting_input"),
  ] }]);
  expect(entries.map(entry => [entry.key, entry.count, Boolean(entry.failureGroup)])).toEqual([["failed-turns", 3, true], ["asks:answer", 0, false]]);
  expect(entries[0]!.runIds).toEqual(["run-a", "run-b", "run-c"]);
  expect(entries[0]).not.toHaveProperty("waitingTaskThreadId");
  // Clearing them leaves nothing; clearing some regroups the rest, and one alone is its own row again.
  expect(needsYouEntries([{ bots: [failed("a", { runErrorId: "run-a" }), failed("c", { runErrorId: "run-c" })] }], [], Date.now(), new Set(["run-a", "run-c"]))).toEqual([]);
  const one = needsYouEntries([{ bots: [failed("a", { runErrorId: "run-a" }), failed("c", { runErrorId: "run-c" })] }], [], Date.now(), new Set(["run-a"]));
  expect(one.map(entry => [entry.key, Boolean(entry.failureGroup)])).toEqual([["c:error", false]]);
});
