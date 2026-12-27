import type { OpenWait, ThreadMessage } from "@mycellios/contracts";
import { groupVoiceChats } from "@mycellios/core";
import { describe, expect, it, vi } from "vitest";
vi.mock("@lingui/core/macro", () => ({ t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values) }));
import { mergeWaits, waitAnchors } from "./conversation-waits";
import { conversationWaitLabel, rosterWaitLabel, waitDate } from "./event-wait-label";

const iso = (minute: number) => new Date(Date.UTC(2026, 10, 22, 10, minute)).toISOString();
const wait = (extra: Partial<OpenWait> = {}): OpenWait => ({ waitId: "w", threadId: "main", note: "n", request: "r",
  openedAt: iso(2), expiresAt: iso(50), timeoutMinutes: 48, status: "waiting", ...extra });
const message = (id: string, role: "user" | "bot", minute: number, runId?: string) =>
  ({ id, threadId: "main", role, createdAt: iso(minute), runId, blocks: [{ kind: "text", text: id }] }) as unknown as ThreadMessage;

describe("where a wait belongs", () => {
  const items = groupVoiceChats([message("ask", "user", 1), message("progress", "bot", 1, "one"), message("reply", "bot", 3, "one"),
    message("later", "bot", 9, "two"), message("next", "user", 10)]);
  it("closes the turn that opened it", () => {
    expect([...waitAnchors(items, [wait()], false).keys()]).toEqual([2]);
    const silent = groupVoiceChats([message("ask", "user", 1), message("reply", "bot", 3, "one"), message("next", "user", 10)]);
    expect([...waitAnchors(silent, [wait()], false).keys()]).toEqual([1]);
  });
  it("waits for older history instead of appearing in the wrong place", () => {
    expect(waitAnchors(items, [wait({ openedAt: iso(-5) })], true).size).toBe(0);
    expect(waitAnchors(items, [wait({ openedAt: iso(-5) })], false).size).toBe(1);
  });
});

it("keeps a wait that left the list as over, and one already cancelled as cancelled", () => {
  const merged = mergeWaits([wait(), wait({ waitId: "x", status: "closed" })], []);
  expect(merged.map(item => conversationWaitLabel(item, "Bruno"))).toEqual(["Wait over", "Wait cancelled"]);
});

it("reads a time as today, tomorrow, a date or due", () => {
  const now = new Date(2026, 10, 22, 10).getTime();
  const at = (hours: number) => new Date(now + hours * 3_600_000).toISOString();
  const label = (hours: number) => conversationWaitLabel(wait({ resumeAt: at(hours) }), "Bruno", now);
  expect(label(-1)).toBe("Bruno will continue shortly");
  expect(label(2)).toMatch(/^Bruno will continue today at 12:00/);
  expect(label(20)).toMatch(/^Bruno will continue tomorrow at 6:00/);
  expect(label(100)).toBe(`Bruno will continue on ${waitDate(at(100), now)}`);
  expect(conversationWaitLabel(wait({ status: "paused" }), "Bruno", now)).toBe("Paused · Bruno won’t continue for now");
  expect(conversationWaitLabel(wait({ status: "continuing", outcome: "expired" }), "Bruno", now)).toBe("Time limit reached · Bruno is resuming the request");
  expect(rosterWaitLabel({ count: 2, kind: "time", resumeAt: at(20) }, now)).toMatch(/^Continues tomorrow, 6:00/);
  expect(rosterWaitLabel({ count: 1, kind: "routine", routineName: "Report" }, now)).toBe("Waiting for “Report”");
  expect(rosterWaitLabel({ count: 3, kind: "run" }, now)).toBe("Waiting for 3 things");
  expect(rosterWaitLabel(undefined, now)).toBeNull();
});
