import { ProactiveLookUpdate } from "@mycellios/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  checkProactiveEventSource,
  compareProactiveEventSnapshot,
  reviewChanges,
} from "./proactive-event-check.js";
import { PROACTIVE_EVENT_INTERVAL_MS } from "./proactive-event-state.js";

const BASE = new Date("2026-12-15T09:00:00.000Z");
const later = (intervals: number) =>
  new Date(BASE.getTime() + intervals * PROACTIVE_EVENT_INTERVAL_MS);
const mailbox = (...ids: string[]) => ({
  data: {
    messages: ids.map((id) => ({
      id,
      messageTimestamp: later(3).toISOString(),
      subject: "private",
    })),
  },
});
const ACCOUNT = "a".repeat(64);

describe("proactive event settings", () => {
  it("allows opting in, clearing the sources and saving a filter alone", () => {
    expect(
      ProactiveLookUpdate.safeParse({ botId: "mico", eventSources: ["gmail", "calendar"] }).success,
    ).toBe(true);
    expect(ProactiveLookUpdate.safeParse({ botId: "mico", eventSources: [] }).success).toBe(true);
    expect(
      ProactiveLookUpdate.safeParse({ botId: "mico", eventFilter: "Only new appointments" })
        .success,
    ).toBe(true);
    for (const patch of [
      { eventSources: ["other"] },
      { eventSources: ["gmail", "gmail"] },
      { eventFilter: "x".repeat(201) },
      { recentEvents: [] },
    ]) {
      expect(ProactiveLookUpdate.safeParse({ botId: "mico", ...patch }).success).toBe(false);
    }
  });
});

describe("proactive connector snapshots", () => {
  it("baselines old items, coalesces additions and ignores reorder, removal and reappearance", () => {
    const baseline = compareProactiveEventSnapshot(
      undefined,
      ACCOUNT,
      "gmail",
      mailbox("a", "b"),
      BASE,
    );
    expect(baseline.event.outcome).toBe("baseline");
    expect(baseline.snapshot.pendingSince).toBeUndefined();
    const reorder = compareProactiveEventSnapshot(
      baseline.snapshot,
      ACCOUNT,
      "gmail",
      mailbox("b", "a"),
      later(1),
    );
    expect(reorder.event.outcome).toBe("unchanged");
    const changed = compareProactiveEventSnapshot(
      reorder.snapshot,
      ACCOUNT,
      "gmail",
      mailbox("c", "b"),
      later(2),
    );
    expect(changed.event.outcome).toBe("changed");
    const burst = compareProactiveEventSnapshot(
      changed.snapshot,
      ACCOUNT,
      "gmail",
      mailbox("d", "c", "a"),
      later(3),
    );
    expect(burst.event.outcome).toBe("changed");
    expect(burst.snapshot.pendingSince).toBe(later(2).toISOString());
    expect(JSON.stringify(burst)).not.toContain("private");
    expect(burst.snapshot.seen).toHaveLength(4);
    expect(burst.snapshot.seen.every((item) => /^[a-f0-9]{64}$/.test(item))).toBe(true);
    const settled = compareProactiveEventSnapshot(
      burst.snapshot,
      ACCOUNT,
      "gmail",
      mailbox("a"),
      later(20),
    );
    expect(settled.event.outcome).toBe("unchanged");
    expect(settled.snapshot.pendingSince).toBeUndefined();
  });

  it("ignores an older email that moved onto the first page", () => {
    const baseline = compareProactiveEventSnapshot(
      undefined,
      ACCOUNT,
      "gmail",
      mailbox("first"),
      BASE,
    );
    const result = compareProactiveEventSnapshot(
      baseline.snapshot,
      ACCOUNT,
      "gmail",
      { data: { messages: [{ messageId: "older", messageTimestamp: later(-1).toISOString() }] } },
      later(1),
    );
    expect(result.event.outcome).toBe("unchanged");
  });

  it("starts a baseline for a reconnected account and rejects malformed or oversized payloads", () => {
    const baseline = compareProactiveEventSnapshot(undefined, ACCOUNT, "gmail", mailbox("a"), BASE);
    expect(
      compareProactiveEventSnapshot(
        baseline.snapshot,
        "b".repeat(64),
        "gmail",
        mailbox("b"),
        later(1),
      ).event.outcome,
    ).toBe("baseline");
    expect(() =>
      compareProactiveEventSnapshot(baseline.snapshot, ACCOUNT, "gmail", { data: {} }, later(1)),
    ).toThrow();
    expect(() =>
      compareProactiveEventSnapshot(
        baseline.snapshot,
        ACCOUNT,
        "gmail",
        mailbox(...Array.from({ length: 21 }, (_, index) => String(index))),
        later(1),
      ),
    ).toThrow();
  });

  it("recognizes a Calendar revision but ignores existing entries aging into the date window", () => {
    const calendar = (...events: { id: string; updated: string; etag: string }[]) => ({
      data: { items: events },
    });
    const old = { id: "event-a", updated: later(-2).toISOString(), etag: "1" };
    const baseline = compareProactiveEventSnapshot(
      undefined,
      ACCOUNT,
      "calendar",
      calendar(old),
      BASE,
    );
    const widened = compareProactiveEventSnapshot(
      baseline.snapshot,
      ACCOUNT,
      "calendar",
      calendar(old, { ...old, id: "event-b" }),
      later(1),
    );
    expect(widened.event.outcome).toBe("unchanged");
    const updated = compareProactiveEventSnapshot(
      widened.snapshot,
      ACCOUNT,
      "calendar",
      calendar({ ...old, updated: later(2).toISOString(), etag: "2" }),
      later(3),
    );
    expect(updated.event.outcome).toBe("changed");
    const reread = compareProactiveEventSnapshot(
      updated.snapshot,
      ACCOUNT,
      "calendar",
      calendar({ ...old, updated: later(2).toISOString(), etag: "2" }),
      later(4),
    );
    expect(reread.event.outcome).toBe("unchanged");
  });
});

it.each(["gmail", "calendar"] as const)(
  "rechecks a personal %s grant and passes only changed fields to the model",
  async (source) => {
    const scope = {
      id: "routine",
      userId: "user",
      spaceId: "space",
      botId: "bot",
      threadId: "chat",
      watch: null,
      watchState: null,
    };
    let overflow = false;
    let fresh = false;
    let active = true,
      account = "ca_personal",
      changed = false;
    const server = {
      id: "personal",
      name: "Private",
      revision: 1,
      secretId: "secret",
      allMicos: false,
      assignments: [{ allowAllTools: true }],
    };
    const tool = source === "gmail" ? "GMAIL_FETCH_EMAILS" : "GOOGLECALENDAR_EVENTS_LIST";
    const callServerTool = vi.fn(
      async (_server: unknown, _ctx: unknown, name: string, args: { tools?: unknown }) => {
        const search = name === "COMPOSIO_SEARCH_TOOLS";
        if (!search) {
          expect(args.tools).toEqual([
            {
              account,
              tool_slug: tool,
              arguments:
                source === "gmail"
                  ? expect.objectContaining({ ids_only: false, include_payload: false })
                  : expect.objectContaining({
                      calendarId: "primary",
                      updatedMin: expect.any(String),
                      maxResults: 20,
                      orderBy: "updated",
                    }),
            },
          ]);
        }
        const nextPage = JSON.stringify(args).includes("page-two");
        const records = (changed ? ["new", "old"] : ["old"]).map((id) => ({
          id: fresh ? "after-import-" + id : id,
          updated: later(fresh ? 401 : 1).toISOString(),
          messageTimestamp: later(1).toISOString(),
          summary: `${id} subject`,
          subject: `${id} subject`,
          body: "private body",
        }));
        const data = search
          ? {
              session: { id: "session" },
              toolkit_connection_statuses: [
                {
                  toolkit: source === "gmail" ? "gmail" : "googlecalendar",
                  has_active_connection: true,
                  connected_account: { id: account },
                },
              ],
            }
          : {
              results: [
                {
                  tool_slug: tool,
                  response: {
                    data:
                      source === "gmail"
                        ? { messages: records }
                        : nextPage
                          ? { items: records, nextPageToken: overflow ? "page-three" : undefined }
                          : { items: [], nextPageToken: "page-two" },
                  },
                },
              ],
            };
        return { structuredContent: { data } };
      },
    );
    let watchState: unknown;
    const deps = {
      prisma: {
        mcpServer: { findMany: async () => (active ? [server] : []) },
        spaceSettingOverride: { findUnique: async () => null },
        userActionApprovalRule: { findMany: async () => [] },
        routine: { findFirst: async () => ({ watchState }) },
      },
      mcp: { callServerTool },
    } as unknown as Parameters<typeof checkProactiveEventSource>[0];
    const baseline = await checkProactiveEventSource(deps, scope, source, undefined, BASE);
    expect(baseline.event.outcome).toBe("baseline");
    expect(callServerTool).toHaveBeenCalledTimes(source === "gmail" ? 2 : 3);
    changed = true;
    const next = await checkProactiveEventSource(deps, scope, source, baseline.snapshot, later(1));
    expect(next.event.outcome).toBe("changed");
    const run = { ...scope, id: "run", routineId: "routine" };
    watchState = {
      version: 1,
      snapshots: { [source]: next.snapshot },
      recentEvents: [],
      review: { keys: next.snapshot?.pending, runId: "run", sources: [source] },
    };
    expect(JSON.stringify(watchState)).not.toContain("subject");
    callServerTool.mockRejectedValueOnce(new Error("temporary read failure"));
    const review = await reviewChanges(deps, run);
    expect(review?.source).toBe(source);
    expect(review?.prompt).toContain("new subject");
    expect(review?.prompt).not.toMatch(/old subject|private body/);
    if (source === "calendar") {
      overflow = true;
      const reset = await checkProactiveEventSource(deps, scope, source, next.snapshot, later(400));
      expect(reset.event.outcome).toBe("baseline");
      expect(reset.snapshot?.checkedAt).toBe(later(400).toISOString());
      expect(reset.snapshot?.pending).toBeUndefined();
      expect(JSON.stringify(callServerTool.mock.calls.at(-1))).toContain(
        new Date(+later(400) - 3601000).toISOString(),
      );
      overflow = false;
      fresh = true;
      const recovered = await checkProactiveEventSource(
        deps,
        scope,
        source,
        reset.snapshot,
        later(401),
      );
      expect(recovered.event.outcome).toBe("changed");
    }
    account = "ca_different";
    const rebound = await checkProactiveEventSource(deps, scope, source, next.snapshot, later(20));
    expect(rebound.event.outcome).toBe("baseline");
    if (source === "calendar")
      expect(JSON.stringify(callServerTool.mock.calls.at(-1))).toContain(
        new Date(+later(19) - 1000).toISOString(),
      );
    await expect(reviewChanges(deps, run)).rejects.toThrow("Account changed");
    active = false;
    expect(
      (await checkProactiveEventSource(deps, scope, source, next.snapshot, later(2))).event.outcome,
    ).toBe("unavailable");
  },
);
