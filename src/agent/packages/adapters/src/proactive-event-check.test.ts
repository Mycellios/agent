import { ProactiveLookUpdate } from "@mycellios/contracts";
import { describe, expect, it, vi } from "vitest";
import { TemporaryMcpFailure } from "./connector-safety.js";
import { currentLook, lookReceipt } from "./look-attention.js";
import {
  checkProactiveEventSource,
  compareProactiveEventSnapshot,
  reviewChanges,
} from "./proactive-event-check.js";
import { PROACTIVE_EVENT_INTERVAL_MS } from "./proactive-event-state.js";
import { proactiveLookStatus, updateProactiveLook } from "./proactive-look.js";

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
      ProactiveLookUpdate.safeParse({
        botId: "mico",
        jarvisSources: ["jmail", "jchat"],
      }).success,
    ).toBe(true);
    expect(ProactiveLookUpdate.safeParse({ botId: "mico", jarvisSources: [] }).success).toBe(true);
    expect(ProactiveLookUpdate.safeParse({ botId: "mico", eventSources: ["jmail"] }).success).toBe(
      false,
    );
    expect(
      ProactiveLookUpdate.safeParse({
        botId: "mico",
        eventSources: ["gmail", "calendar"],
      }).success,
    ).toBe(true);
    expect(ProactiveLookUpdate.safeParse({ botId: "mico", eventSources: [] }).success).toBe(true);
    expect(
      ProactiveLookUpdate.safeParse({
        botId: "mico",
        eventFilter: "Only new appointments",
      }).success,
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
      {
        data: {
          messages: [{ messageId: "older", messageTimestamp: later(-1).toISOString() }],
        },
      },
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
                  ? expect.objectContaining({
                      ids_only: false,
                      include_payload: false,
                    })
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
                          ? {
                              items: records,
                              nextPageToken: overflow ? "page-three" : undefined,
                            }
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

describe("private Jarvis looks", () => {
  function fixture() {
    const owner = { userId: "owner", spaceId: "space", botId: "bot" };
    const scope = {
      ...owner,
      id: "routine",
      threadId: "chat",
      watch: null,
      watchState: null,
    };
    const server = {
      id: "personal",
      slug: "jarvis",
      name: "Personal",
      endpoint: "https://example.test/api/v1/mcp/mico",
      revision: 1,
      secretId: "oauth",
      allMicos: true,
      assignments: [] as object[],
    };
    const servers = [server];
    const rules: object[] = [];
    let prefs: unknown = { proactive: { enabled: true, every: "daily" } },
      watchState: unknown;
    const now = Date.now(),
      at = new Date(now - 60_000).toISOString(),
      base = new Date(now - 120_000);
    const message = {
      messageId: "message",
      mailbox: "main",
      from: [{ name: "Ana", address: "ana@example.test" }],
      sentAt: at,
      sent: false,
      seen: false,
      subject: "Decision",
      text: `Confirm Tuesday?${"x".repeat(2500)}SECRET END`,
    };
    const events = [
      {
        eventId: "1",
        conversationId: "room",
        at,
        title: "Chat",
        network: "test",
        preview: "Are you free?",
      },
    ];
    const callServerTool = vi.fn(
      async (_server: unknown, context: { signal: AbortSignal }, tool: string, args: unknown) => {
        expect(context.signal).toBeInstanceOf(AbortSignal);
        if (tool === "jmail_sender_search_threads") {
          expect(args).toEqual({
            view: "inbox",
            q: "is:unread",
            limit: 40,
            offset: 0,
          });
          return {
            structuredContent: {
              threads: [
                {
                  threadId: "thread",
                  mailbox: "main",
                  lastAt: at,
                  unread: 1,
                  preview: "unsafe preview",
                },
              ],
            },
          };
        }
        if (tool === "jmail_sender_read_thread") {
          expect(args).toEqual({ threadId: "thread" });
          return {
            structuredContent: { threadId: "thread", messages: [message] },
          };
        }
        if (tool === "jarvis_chat_incoming") {
          expect(args).toMatchObject({ limit: 40, since: expect.any(String) });
          return {
            content: [{ type: "text", text: JSON.stringify({ items: events }) }],
          };
        }
        throw Error("Unexpected tool");
      },
    );
    const db = {
      mcpServer: { findMany: async () => servers },
      spaceSettingOverride: { findUnique: async () => null },
      userActionApprovalRule: { findMany: async () => rules },
      bot: {
        findFirst: async () => ({ micoPreferences: prefs }),
        update: async ({ data }: { data: { micoPreferences: unknown } }) => {
          prefs = data.micoPreferences;
        },
      },
      routine: {
        findFirst: async () => ({
          id: "routine",
          active: true,
          timezone: "UTC",
          watchState,
        }),
        update: async () => {},
      },
      run: { findMany: async () => [] },
      event: { findMany: async () => [] },
      $queryRaw: vi.fn(),
      $transaction: async (fn: (tx: unknown) => Promise<unknown>): Promise<unknown> => fn(db),
    };
    const deps = {
      prisma: db,
      mcp: {
        callServerTool,
        oauthConnected: vi.fn(async () => true),
        listServerTools: vi.fn(async () =>
          ["jmail_sender_search_threads", "jmail_sender_read_thread", "jarvis_chat_incoming"].map(
            (name) => ({ name, readOnly: true }),
          ),
        ),
      },
      jobs: { enqueue: vi.fn() },
    };
    const save = (patch: Parameters<typeof updateProactiveLook>[2]) =>
      updateProactiveLook(deps as never, owner, patch, {}, base);
    const poll = (
      source: "jmail" | "jchat",
      previous?: Parameters<typeof checkProactiveEventSource>[3],
      time = new Date(now),
    ) => checkProactiveEventSource(deps as never, scope, source, previous, time);
    const review = (
      source: "jmail" | "jchat",
      snapshot: Parameters<typeof checkProactiveEventSource>[3],
    ) => {
      watchState = {
        version: 1,
        snapshots: { [source]: snapshot },
        recentEvents: [],
        review: {
          runId: "run",
          sources: [source],
          keys: snapshot?.pending,
          since: base.toISOString(),
        },
      };
      return reviewChanges(deps as never, {
        ...scope,
        id: "run",
        routineId: "routine",
      });
    };
    return {
      server,
      servers,
      rules,
      owner,
      save,
      poll,
      review,
      clearReview() {
        watchState = null;
      },
      base,
      message,
      events,
      callServerTool,
      deps,
    };
  }

  it.each(["jmail", "jchat"] as const)(
    "retries a transient %s read once with the same active review and grant",
    async (source) => {
      const f = fixture();
      await f.save({ jarvisSources: [source] });
      const baseline = await f.poll(source, undefined, f.base);
      const next = await f.poll(source, baseline.snapshot);
      const review = () => f.review(source, next.snapshot);
      const calls = f.callServerTool;
      const unavailable = new TemporaryMcpFailure("unavailable");
      calls.mockClear().mockRejectedValueOnce(unavailable);
      expect((await review())?.source).toBe(source);
      expect(calls).toHaveBeenCalledTimes(source === "jmail" ? 3 : 2);

      calls.mockClear().mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"));
      calls.mockRejectedValueOnce(unavailable);
      await expect(review()).rejects.toBe(unavailable);
      expect(calls).toHaveBeenCalledTimes(2);

      calls.mockClear().mockRejectedValueOnce(new Error("forbidden"));
      await expect(review()).rejects.toThrow("forbidden");
      expect(calls).toHaveBeenCalledTimes(1);

      calls.mockClear().mockImplementationOnce(async () => {
        f.clearReview();
        throw unavailable;
      });
      await expect(review()).rejects.toBe(unavailable);
      expect(calls).toHaveBeenCalledTimes(1);

      calls.mockClear().mockImplementationOnce(async () => {
        f.server.revision++;
        throw unavailable;
      });
      await expect(review()).rejects.toThrow("Inactive grant");
      expect(calls).toHaveBeenCalledTimes(1);
    },
  );
  it.each(["jmail", "jchat"] as const)(
    "baselines, verifies only exact %s changes and stops on revocation",
    async (source) => {
      const f = fixture();
      expect(await f.save({ jarvisSources: [source] })).toEqual({ ok: true });
      expect(f.deps.jobs.enqueue).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ scheduledFor: f.base.toISOString() }),
        }),
      );
      await f.save({ eventSources: ["gmail"] });
      const baseline = await f.poll(source, undefined, f.base);
      expect(baseline.event.outcome).toBe("baseline");
      const next = await f.poll(source, baseline.snapshot);
      expect(next.event.outcome).toBe("changed");
      expect(JSON.stringify(next)).not.toMatch(/thread|Decision|free|room|preview/);
      expect((await f.poll(source, next.snapshot)).event.outcome).toBe("unchanged");
      f.events.push({
        ...f.events[0]!,
        eventId: "2",
        preview: "not requested",
      });
      const reviewed = await f.review(source, next.snapshot);
      expect(reviewed?.source).toBe(source);
      expect(reviewed?.hasJarvisMessages).toBe(true);
      const mayPublish = () =>
        currentLook(
          f.deps.prisma as never,
          {
            ...f.owner,
            id: "run",
            routineId: "routine",
            threadId: "chat",
            clientNonce: "look-event:test",
          },
          lookReceipt("Private reply", true, source),
        );
      expect(await mayPublish()).toBe(true);
      expect(reviewed?.prompt).toContain(source === "jmail" ? "Confirm Tuesday?" : "Are you free?");
      expect(reviewed?.prompt).not.toMatch(/unsafe preview|SECRET END|not requested/);
      if (source === "jmail") {
        f.message.seen = true;
        expect(await f.review(source, next.snapshot)).toBeNull();
        f.message.seen = false;
        f.message.sent = true;
        expect(await f.review(source, next.snapshot)).toBeNull();
      }
      f.callServerTool.mockClear();
      f.server.revision++;
      expect(await mayPublish()).toBe(false);
      expect((await f.poll(source, next.snapshot)).event.outcome).toBe("unavailable");
      await expect(f.review(source, next.snapshot)).rejects.toThrow();
      expect(f.callServerTool).not.toHaveBeenCalled();
      expect(await f.save({ jarvisSources: [] })).toEqual({ ok: true });
      f.server.revision--;
      expect((await f.poll(source)).event.outcome).toBe("unavailable");
    },
  );
  it.each(["jmail", "jchat"] as const)(
    "keeps the %s baseline through automatic OAuth rotation but stops on a new sign-in",
    async (source) => {
      const f = fixture();
      expect(await f.save({ jarvisSources: [source] })).toEqual({ ok: true });
      const baseline = await f.poll(source, undefined, f.base);
      const rotated = { ...f.server, secretId: "rotated" };
      const directory = await f.deps.mcp.listServerTools();
      f.callServerTool.mockClear();
      f.deps.mcp.listServerTools.mockImplementationOnce(async () => {
        f.servers[0] = rotated;
        return directory;
      });
      const next = await f.poll(source, baseline.snapshot);
      expect(next.event.outcome).toBe("changed");
      expect(next.snapshot?.grant).toBe(baseline.snapshot?.grant);
      expect(f.callServerTool.mock.calls[0]?.[0]).toBe(rotated);
      expect((await f.review(source, next.snapshot))?.source).toBe(source);
      expect((await f.poll(source, next.snapshot)).event.outcome).toBe("unchanged");
      rotated.revision++;
      f.callServerTool.mockClear();
      expect((await f.poll(source, next.snapshot)).event.outcome).toBe("unavailable");
      expect(f.callServerTool).not.toHaveBeenCalled();
    },
  );

  it.each(["jmail", "jchat"] as const)(
    "catches up on %s after a two-hour outage, bounded to one day and the activation time",
    async (source) => {
      const f = fixture();
      await f.save({ jarvisSources: [source] });
      const baseline = await f.poll(source, undefined, f.base);
      const resumed = new Date(f.base.getTime() + 2 * 3_600_000);
      const recovered = await f.poll(source, baseline.snapshot, resumed);
      expect(recovered.event.outcome).toBe("changed");
      expect(recovered.snapshot?.pendingFrom).toBe(f.base.toISOString());
      const later = new Date(resumed.getTime() + 3_600_000);
      expect((await f.poll(source, recovered.snapshot, later)).snapshot?.pending).toEqual(
        recovered.snapshot?.pending,
      );
      const expired = new Date(f.base.getTime() + 25 * 3_600_000);
      expect((await f.poll(source, baseline.snapshot, expired)).event.outcome).toBe("unchanged");
    },
  );

  it("catches a late mail delivery without replaying pre-activation or already seen mail", async () => {
    const f = fixture();
    await f.save({ jarvisSources: ["jmail"] });
    const baseline = await f.poll("jmail", undefined, f.base);
    f.callServerTool.mockResolvedValueOnce({ structuredContent: { threads: [] } });
    const empty = await f.poll(
      "jmail",
      baseline.snapshot,
      new Date(Date.parse(f.message.sentAt) + 1000),
    );
    expect(empty.event.outcome).toBe("unchanged");
    const arrived = await f.poll("jmail", empty.snapshot);
    expect(arrived.event.outcome).toBe("changed");
    expect(arrived.snapshot?.pendingFrom).toBe(f.base.toISOString());
    expect((await f.review("jmail", arrived.snapshot))?.source).toBe("jmail");
    expect((await f.poll("jmail", arrived.snapshot)).event.outcome).toBe("unchanged");
    f.callServerTool.mockResolvedValueOnce({
      structuredContent: {
        threads: [
          {
            threadId: "old",
            mailbox: "main",
            unread: 1,
            lastAt: f.base.toISOString(),
            preview: "old",
          },
        ],
      },
    });
    expect((await f.poll("jmail", arrived.snapshot)).event.outcome).toBe("unchanged");
  });

  it("shows only authorized read-only tools and refuses a write-capable replacement", async () => {
    const f = fixture();
    f.deps.mcp.listServerTools.mockResolvedValue([
      { name: "jmail_sender_search_threads", readOnly: true },
      { name: "jmail_sender_read_thread", readOnly: true },
    ]);
    const state = await proactiveLookStatus(
      f.deps.prisma as never,
      f.owner,
      {},
      f.base,
      f.deps.mcp,
    );
    expect(state?.jarvisAvailable).toEqual(["jmail"]);
    expect((await f.save({ jarvisSources: ["jchat"] })).ok).toBe(false);
    expect((await f.save({ jarvisSources: ["jmail"] })).ok).toBe(true);
    f.deps.mcp.listServerTools.mockResolvedValue([
      { name: "jmail_sender_search_threads", readOnly: true },
      { name: "jmail_sender_read_thread", readOnly: false },
    ]);
    expect((await f.poll("jmail")).event.outcome).toBe("unavailable");
    expect(f.callServerTool).not.toHaveBeenCalled();
    expect((await f.save({ jarvisSources: [] })).ok).toBe(true);
  });

  it("rejects ambiguous endpoints, restricted assignments, approval holds and disconnected OAuth", async () => {
    const f = fixture();
    f.servers.push({ ...f.server, id: "second" });
    expect((await f.save({ jarvisSources: ["jmail"] })).ok).toBe(false);
    f.servers.pop();
    f.server.assignments.push({
      botId: "bot",
      userId: "owner",
      spaceId: "space",
      allowAllTools: false,
      allowedTools: ["jarvis_chat_incoming", "jmail_sender_search_threads"],
    });
    expect((await f.save({ jarvisSources: ["jmail"] })).ok).toBe(false);
    expect((await f.save({ jarvisSources: ["jchat"] })).ok).toBe(true);
    f.rules.push({
      effect: "deny",
      matchKind: "tool",
      matchValue: "mcp__jarvis__jarvis_chat_incoming",
    });
    expect((await f.poll("jchat")).event.outcome).toBe("unavailable");
    f.rules.pop();
    f.deps.mcp.oauthConnected.mockResolvedValue(false);
    expect((await f.poll("jchat")).event.outcome).toBe("unavailable");
    expect(f.callServerTool).not.toHaveBeenCalled();
  });
});
