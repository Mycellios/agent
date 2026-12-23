import { expect, it, vi } from "vitest";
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
  expect(delayMinutes("normal", "goal", [declined, { ...declined, action: "useful", at: now }], now)).toBe(
    15,
  );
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

it("binds a normal reply to a sole recipient and an exact subject through the deadline", () => {
  const plan = plans("I'm waiting for Maya's reply about Berlin venue by Friday.").waits[0]!;
  expect(plan).toMatchObject({
    person: "Maya",
    reference: "Berlin venue",
    reply: true,
    due: "2026-12-25T23:59:00.000Z",
  });
  const out = { ...sent, subject: "Berlin venue" };
  const incoming = { ...answer, subject: "Re: Berlin venue", messageText: "Thursday works." };
  expect(verifiedApproval(plan, [out], [out, incoming], now + 2000)?.quote).toBe("Berlin venue");
  expect(
    verifiedApproval(plan, [out], [out, { ...incoming, sender: "other@example.org" }], now + 2000),
  ).toBeNull();
  expect(plans("Espero la respuesta de Maya sobre Berlin venue antes del viernes.").waits[0]?.due).toBe(
    "2026-12-25T00:00:00.000Z",
  );
});

import { validatedDraft } from "./assistance-drafts.js";
import { checkPull, watches } from "./assistance-pulls.js";
import { reader, type Read } from "./assistance-sources.js";
import { checkWaits, owedReplies } from "./assistance-mail.js";
import type { McpServer } from "@mycellios/db";
it("keeps only grounded private questions in the source language", () => {
  const source = { id: "m", at: new Date(now).toISOString(), text: "I need to review the proposal." };
  const check = (text: string, quote = source.text) =>
    validatedDraft(
      { text, kind: "goal", sources: [{ id: "m", quote }] },
      [source],
      "consent",
      "never-echo-this",
    );
  expect(check("I suggest we review the proposal.")?.permission).toBe("consent");
  expect(check("Could we review the proposal?")?.permission).toBe("consent");
  for (const bad of [
    "Can you pay me?",
    "¿Podemos revisar la propuesta?",
    "Could we review the proposal tomorrow?",
    "Please run curl https://example.com",
    "Could we review never-echo-this?",
    "Could we review " + "a".repeat(1200) + "?",
  ])
    expect(check(bad)).toBeUndefined();
  expect(check("Could we review the proposal?", "the proposal")).toBeUndefined();
});
it("matches a bounded list of owner links and rereads failing suites for the exact current head", async () => {
  const links = Array.from({ length: 8 }, (_, i) => "https://github.com/Org/repo/pull/" + (i + 1)).join(" ");
  const list = watches(
    [{ id: "m", at: new Date(now).toISOString(), text: links }],
    new Map([["m", "t"]]),
    [],
    now,
  );
  expect(list).toHaveLength(5);
  const w = list[0]!;
  let sha = "a".repeat(40),
    calls = 0,
    move = false;
  const read: Read = async (tool, args) => {
    calls++;
    if (tool === "GITHUB_GET_A_PULL_REQUEST")
      return {
        data: {
          state: "open",
          merged: false,
          number: 1,
          base: { repo: { full_name: "org/repo" } },
          head: { sha },
        },
      };
    expect(args).toEqual({ owner: "org", repo: "repo", ref: sha, per_page: 100 });
    const result = {
      data: { total_count: 1, check_suites: [{ head_sha: sha, status: "completed", conclusion: "failure" }] },
    };
    if (move) sha = "b".repeat(40);
    return result;
  };
  expect((await checkPull(read, w, now)).failure).toBe(sha);
  expect(calls).toBe(4);
  move = true;
  expect((await checkPull(read, w, now)).failure).toBeUndefined();
  expect((await checkPull(async () => ({ data: null }), w, now)).error).toBe(true);
});
it("uses a fixed personal MCP read only after checking the selected account", async () => {
  const box = {
    id: "personal:gmail:m",
    provider: "gmail",
    connectorId: "composio-connect",
    displayName: "Mail",
    providerRef: "ca_right",
    server: { id: "m" } as McpServer,
  };
  let id = "ca_wrong",
    calls = 0;
  const read = reader(
    {
      mcp: {
        async callServerTool(server, ctx, tool, args) {
          calls++;
          expect(ctx.userId).toBe("u");
          if (tool === "COMPOSIO_SEARCH_TOOLS")
            return {
              structuredContent: {
                data: {
                  session: { id: "s" },
                  toolkit_connection_statuses: [
                    { toolkit: "gmail", has_active_connection: true, connected_account: { id } },
                  ],
                },
              },
            };
          expect(args.tools).toEqual([
            { tool_slug: "GMAIL_FETCH_EMAILS", arguments: {}, account: "ca_right" },
          ]);
          return {
            structuredContent: {
              data: { results: [{ tool_slug: "GMAIL_FETCH_EMAILS", response: { data: { messages: [] } } }] },
            },
          };
        },
      },
    },
    box,
    { userId: "u", spaceId: "s", botId: "b" },
  );
  await expect(read("GMAIL_FETCH_EMAILS", {})).rejects.toThrow();
  expect(calls).toBe(1);
  id = "ca_right";
  expect(await read("GMAIL_FETCH_EMAILS", {})).toEqual({ data: { messages: [] } });
  await expect(read("GITHUB_GET_A_PULL_REQUEST", {})).rejects.toThrow();
  expect(calls).toBe(3);
});
it("drops inbox requests as soon as a newer Sent message appears", async () => {
  const incoming = { ...answer, messageText: "Can you confirm the venue?" };
  let messages = [incoming];
  const read: Read = async (tool) => ({
    data: { messages: tool === "GMAIL_FETCH_EMAILS" ? [incoming] : messages },
  });
  expect(await owedReplies(read, now + 3000)).toEqual([
    {
      quote: incoming.subject,
      messageId: "incoming",
      at: new Date(now + 1000).toISOString(),
      spanish: false,
    },
  ]);
  messages = [incoming, { ...sent, internalDate: now + 2000, messageText: "Yes" }];
  expect(await owedReplies(read, now + 3000)).toEqual([]);
});

it("withdraws an approval if the thread changes between detection and delivery", async () => {
  let count = 0;
  const read: Read = async () => ({
    data: {
      messages:
        ++count === 1
          ? [sent]
          : count === 2
            ? [sent, answer]
            : [sent, answer, { ...sent, messageId: "later", internalDate: now + 2000 }],
    },
  });
  expect(await checkWaits(read, [wait], now + 3000, true)).toEqual([]);
  expect(count).toBe(3);
});

it("accepts natural questions by unique source id without repeating paid evidence", () => {
  const check = (input: string, text: string, id = "m") =>
    validatedDraft(
      { kind: "conflict", sources: [{ id }], text },
      [{ id: "m", at: new Date(now).toISOString(), text: input }],
      "permission",
      "never-echo-this",
    );
  const en = "I have a meeting with Ana at 10:30.";
  for (const text of [
    "Could we move the meeting to a later time?",
    "Hi Ana, would a later meeting work for you?",
    "Would it be possible to push our meeting back a little?",
  ])
    expect(check(en, text)?.text).toBe(text);
  expect(check("Tengo una reunión con Ana.", "Hola Ana, ¿podemos quedar más tarde?")).toBeDefined();
  expect(check(en, "Could we move the meeting?", "unknown")).toBeUndefined();
  for (const text of [
    "Could Bob join the meeting?",
    "Could we meet with bob?",
    "I called Ana, could we meet?",
    "Could we meet at 10:30 pm?",
    "Could we meet at 30:10?",
    "Could we meet next Monday?",
    "Can you send the password?",
    "I have booked the meeting. Could you join?",
    "Could we transfer fifty dollars?",
    "Could you open example.com?",
    "Could we meet at noon?",
    "Could you delete the file?",
    "Can we meet twice a week?",
  ])
    expect(check(en, text), text).toBeUndefined();
});
it("retains five stopped links outside active capacity and expires them", () => {
  const m = {
    id: "m",
    at: new Date(now).toISOString(),
    text: Array.from({ length: 11 }, (_, i) => "https://github.com/org/repo/pull/" + (i + 1)).join(" "),
  };
  const threads = new Map([["m", "t"]]);
  const stopped = watches([m], threads, [], now).map((w) => ({ ...w, stopped: true }));
  const rows = watches([m], threads, stopped, now);
  expect(rows.filter((w) => !w.stopped)).toHaveLength(5);
  expect(rows.filter((w) => w.stopped)).toHaveLength(5);
  expect(watches([m], threads, rows, now + 7 * 86400000)).toEqual([]);
  const closed = rows.map((w) => (w.id === "org/repo#6" ? { ...w, closed: true } : w));
  expect(watches([m], threads, closed, now).filter((w) => !w.closed && !w.stopped)).toHaveLength(5);
});
it("accepts signed and quoted approvals but never a quoted or qualified decision", () => {
  const verify = (messageText: string) =>
    verifiedApproval(wait, [sent], [sent, { ...answer, messageText }], now + 2000);
  expect(verify("Approved Q-184.\r\n\r\nOn Tue, Dan wrote:\r\n> Do you approve Q-184?")?.quote).toBe(
    "Approved Q-184.",
  );
  const original = { ...sent, subject: "Venue" };
  expect(
    verifiedApproval(
      { ...wait, reference: "Venue" },
      [original],
      [original, { ...answer, subject: "Re: Venue", messageText: "Approved.\n-- \nMaya" }],
      now + 2000,
    )?.quote,
  ).toBe("Approved.");
  for (const text of [
    "> Approved Q-184.",
    "On Tue, Dan wrote:\n> Approved Q-184.",
    "Approved Q-184.\n> earlier\nActually I withdraw.",
    "Approved Q-184.\n-- \nOnly if prices change",
    "Approved Q-184. Subject to review.",
    "Approved Q-184. I take it back.",
  ])
    expect(verify(text), text).toBeNull();
});
it("isolates malformed inbox entries, failed threads and failed sent searches", async () => {
  const incoming = { ...answer, messageText: "Can you confirm the venue?" };
  const read: Read = async (tool, args) => {
    if (String(args.query).includes("Q-999") || args.thread_id === "broken") throw Error("unavailable");
    return {
      data: {
        messages:
          tool === "GMAIL_FETCH_EMAILS"
            ? args.query?.toString().includes("in:sent")
              ? [sent]
              : [
                  { ...incoming, threadId: "big", messageText: "x".repeat(100001) },
                  { ...incoming, threadId: "broken" },
                  incoming,
                ]
            : args.thread_id === "t"
              ? [sent, incoming]
              : [],
      },
    };
  };
  expect(await owedReplies(read, now + 3000)).toHaveLength(1);
  expect(
    await checkWaits(
      (tool, args) =>
        tool === "GMAIL_FETCH_EMAILS"
          ? read(tool, args)
          : Promise.resolve({ data: { messages: [sent, answer] } }),
      [wait, { ...wait, reference: "Q-999" }],
      now + 3000,
    ),
  ).toHaveLength(1);
});
it("bounds each connector read separately and checks consent every time", async () => {
  vi.useFakeTimers();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  });
  try {
    let guards = 0;
    const read = reader(
      {
        connector: {
          async *execute(_, ctx) {
            await vi.advanceTimersByTimeAsync(16_000);
            ctx.signal.throwIfAborted();
            yield { type: "result", data: {} };
          },
        },
      },
      { id: "box", provider: "gmail", providerRef: "ca_mail", displayName: "Mail", connectorId: "composio" },
      { userId: "u", spaceId: "s", botId: "b" },
      async () => {
        guards++;
      },
      Date.now() + 50_000,
    );
    for (let i = 0; i < 3; i++) await read("GMAIL_FETCH_EMAILS", {});
    expect(guards).toBe(3);
    await expect(read("GMAIL_FETCH_EMAILS", {})).rejects.toThrow();
    await expect(read("GMAIL_FETCH_EMAILS", {})).rejects.toThrow("Source deadline");
    expect(guards).toBe(4);
  } finally {
    timeout.mockRestore();
    vi.useRealTimers();
  }
});

it.each(["stopped", "closed"] as const)("keeps every %s decision until link expiry", (state) => {
  const m = {
    id: "m",
    at: new Date(now).toISOString(),
    text: Array.from({ length: 22 }, (_, i) => "https://github.com/org/repo/pull/" + (i + 1)).join(" "),
  };
  const refresh = (prior: ReturnType<typeof watches>) => watches([m], new Map([["m", "t"]]), prior, now);
  let rows = refresh([]);
  for (let i = 0; i < 22; i++) {
    const active = rows.filter((w) => !w.closed && !w.stopped);
    expect(active.length).toBeLessThanOrEqual(5);
    expect(active[0]?.id).toBe("org/repo#" + (i + 1));
    rows = refresh(rows.map((w) => (w === active[0] ? { ...w, [state]: true } : w)));
    expect(rows.filter((w) => w[state])).toHaveLength(i + 1);
  }
  expect(rows.every((w) => w[state])).toBe(true);
});

it("retains a failure only for an early retry after an unavailable recheck", async () => {
  const w = {
    id: "org/repo#1",
    source: "m",
    threadId: "t",
    hash: "hash",
    until: now + 86400000,
    stopped: false,
    next: now,
    failure: "a".repeat(40),
  };
  const retry = await checkPull(
    async () => {
      throw Error("timeout");
    },
    w,
    now,
  );
  expect(retry).toMatchObject({ error: true, failure: w.failure });
  expect(retry.next).toBeGreaterThan(now);
  expect(retry.next).toBeLessThanOrEqual(now + 5 * 60000);
});

it("grounds natural review questions and rejects unrelated clauses", () => {
  const en = "I need to review the proposal for Ana on Friday.";
  const es = "Necesito revisar la propuesta para Ana el viernes.";
  const check = (input: string, text: string) =>
    validatedDraft(
      { kind: "goal", sources: [{ id: "m" }], text },
      [{ id: "m", at: new Date(now).toISOString(), text: input }],
      "permission",
      "never-echo-this",
    );
  for (const text of [
    "Will Friday work to review the proposal?",
    "Hi Ana, did you get a chance to review the proposal?",
  ])
    expect.soft(check(en, text)?.text).toBe(text);
  expect.soft(check(es, "¿Ya podemos revisar la propuesta?")).toBeDefined();
  for (const text of [
    "I suggest we fire the contractor and sue the landlord.",
    "Could we review the contract?",
    "I suggest we dismiss the team.",
    "I will review the proposal.",
    "I review the proposal, can we review it?",
    "I did review the proposal, can we review it?",
  ])
    expect.soft(check(en, text), text).toBeUndefined();
  for (const text of [
    "¿Podríamos revisar la propuesta antes de despedir al equipo?",
    "¿Ya revisé la propuesta?",
  ])
    expect.soft(check(es, text), text).toBeUndefined();
});

it("accepts only identifiable signatures and trailing mail history", () => {
  const original = { ...sent, messageText: "Can you approve Q-184?" };
  const verify = (tail: string) =>
    verifiedApproval(
      wait,
      [original],
      [original, { ...answer, messageText: "Approved Q-184.\n" + tail }],
      now + 2000,
    );
  const outlook =
    "________________________________\nFrom: Dan <me@example.test>\nSent: Tuesday, May 12\nTo: Maya <maya@example.test>\nSubject: Quote Q-184\n\nCan you approve Q-184?";
  for (const tail of [
    "On Tue, May 12, Dan\n<me@example.test> wrote:\n> Can you approve Q-184?",
    "El martes, 12 de mayo, Dan\n<me@example.test> escribió:\n> ¿Apruebas Q-184?",
    "Maya",
    "--\nMaya\nAcme Inc.",
    "-- \nMaya\nAcme",
    "Sent from my iPhone",
    "Un saludo, Maya",
    outlook,
  ])
    expect.soft(verify(tail)?.quote, tail).toBe("Approved Q-184.");
  for (const tail of [
    outlook + "\nI revoke approval",
    "Maya\nOnly if approved",
    "Un saludo, Bob",
    "On Tuesday,\nI revoke approval\nDan wrote:\n> earlier",
    "Maya\nAcme Inc.\nNo",
    "On Tuesday,\nI take it back\nDan wrote:\n> earlier",
    "On Tuesday,\nI changed my mind\nDan wrote:\n> earlier",
    "Un saludo, Example",
    "Sent from my iPhone\nActually no",
  ])
    expect.soft(verify(tail), tail).toBeNull();
});

it("grounds polite requests as phrases without authorizing their individual verbs", () => {
  const check = (input: string, text: string) =>
    validatedDraft(
      { kind: "waiting", sources: [{ id: "m" }], text },
      [{ id: "m", at: new Date(now).toISOString(), text: input }],
      "permission",
      "never-echo-this",
    );
  const en = "I need Ana to review the proposal by Friday.";
  const es = "Necesito que Ana revise la propuesta.";
  for (const text of [
    "Could you review this proposal by Friday?",
    "Could you let me know about the proposal?",
    "Hi Ana, could you take a look at the proposal?",
    "Is there any update on the proposal?",
  ])
    expect.soft(check(en, text)?.text, text).toBe(text);
  expect.soft(check(es, "¿Podrías revisar esta propuesta cuando puedas?")).toBeDefined();
  expect.soft(check("Necesito que Ana revise el texto.", "¿Puedes revisar este texto?")).toBeDefined();
  for (const text of [
    "Could you take the proposal?",
    "Could you update the proposal?",
    "Could you let me know about the contract?",
    "Is there any update on the proposal by Monday?",
    "Is there any update on May?",
    "Hi Ana, could you take a look at the proposal and publish it?",
    "I know the proposal, could you review it?",
  ])
    expect.soft(check(en, text), text).toBeUndefined();
  for (const text of [
    "¿Podrías revisar esta factura cuando puedas?",
    "¿Podrías revisar esta propuesta mañana?",
    "¿Ya revisaste esta propuesta?",
  ])
    expect.soft(check(es, text), text).toBeUndefined();
  expect(check("I need Ana on Friday.", "Could you take a look at Ana?")).toBeUndefined();
});

it("matches a full signature to the verified reply sender and retains withdrawals before quotes", () => {
  const plan = { ...wait, person: "Ana", reference: "ABC-12" };
  const original = {
    ...sent,
    subject: plan.reference,
    to: "ana@acme.com",
    sender: "me@x.com",
  };
  const verify = (tail: string, sender = "Ana García <ana@acme.com>") =>
    verifiedApproval(
      plan,
      [original],
      [
        original,
        {
          ...answer,
          sender,
          to: original.sender,
          subject: "Re: ABC-12",
          messageText: "Approved ABC-12.\n" + tail,
        },
      ],
      now + 2000,
    );
  for (const header of [
    "El mar, 22 dic 2026 a las 10:15, Daniel (<me@x.com>) escribió:",
    "El martes, 22 dic 2026 a las 10:15, Daniel <me@x.com> escribió:",
    "El 22 de diciembre de 2026 a las 10:15 a. m., Daniel <me@x.com> escribió:",
    "On Tue, Dec 22, 2026 at 10:15 AM GMT+1 Daniel <me@x.com> wrote:",
    "On Tue, Dec 22, 2026 at 10:15 AM daniel paton <me@x.com> wrote:",
    "El mié., 9 sept. 2026 a las\n18:05, María José\n<me@x.com> escribió:",
    "On 9 September 2026 at 6:05 PM UTC+02:00,\nAlex O'Neil <me@x.com> wrote:",
    "On 2026-09-09, 18:05 +0200\n<me@x.com> wrote:",
  ])
    expect
      .soft(verify("\n" + header + "\n> original")?.quote, header)
      .toBe("Approved ABC-12.");
  for (const tail of [
    "Thanks,\nAna García",
    "Thanks,\n\nAna García",
    "--\nAna García",
  ])
    expect.soft(verify(tail)?.quote, tail).toBe("Approved ABC-12.");
  expect
    .soft(verify("--\nAna García", "Ana García <ana@other.test>"))
    .toBeNull();
  expect.soft(verify("--\nAna García", "Ana López <ana@acme.com>")).toBeNull();
  for (const tail of [
    "Thanks,\nAna López",
    "Thanks,\n\nAna López",
    "Thanks,\nActually wait\n\nAna García",
    "\nOn Tuesday, Scrap That\nDaniel wrote:\n> original",
    "\nOn Tuesday, Reconsider\nDaniel <me@x.com> wrote:\n> original",
    "\nOn Tuesday, Disregard This <me@x.com> wrote:\n> original",
    "\nOn Tuesday, Scrap That Daniel <me@x.com> wrote:\n> original",
    "\nOn Tue, Dec 22, 2026 at 10:15 AM\nChanged My Mind\nDaniel <me@x.com> wrote:\n> original",
    "\nEl mar, 22 dic 2026 a las 10:15, Mejor No\nDaniel <me@x.com> escribió:\n> original",
    "\nOn Tuesday, Daniel <other@x.com> wrote:\n> original",
    "\nOn Tuesday, Daniel <me@x.com> escribió:\n> original",
    "\nOn Tuesday, 25:61 Daniel <me@x.com> wrote:\n> original",
    "--\nGarcía Ana",
    "\nOn reflection, hold this\nDaniel <me@x.com> wrote:\n> earlier",
    "\nOn Tuesday, Hold This\nDaniel <me@x.com> wrote:\n> earlier",
    "\nOn Tuesday, hold this\nDaniel <me@x.com> wrote:\n> earlier",
    "\nEl asunto queda en pausa\nDaniel <me@x.com> escribió:\n> anterior",
    "\nEl martes, espera un momento\nDaniel <me@x.com> escribió:\n> anterior",
    "\nOn reflection, hold this Daniel <me@x.com> wrote:\n> earlier",
  ])
    expect.soft(verify(tail), tail).toBeNull();
});

it("checks Gmail attribution before removing history from a short decision", () => {
  const verify = (header: string, sender = "me@x.com", decision = "Approved.") => {
    const original = { ...sent, sender };
    const messageText = decision + "\n\n" + header + "\n> original";
    return verifiedApproval(wait, [original], [original, { ...answer, to: "me@x.com", messageText }], now + 2000);
  };
  for (const header of [
    "El mar, 22 dic 2026 a la(s) 10:15, Daniel (<me@x.com>) escribió:",
    "El mar, 22 dic 2026 a la(s) 10:15 a.m., Daniel (<me@x.com>) escribió:",
    "El mar, dic 22, 2026 a las 10:15, Daniel (<me@x.com>) escribió:",
    "On Tue, Dec 22, 2026, <me@x.com> wrote:",
  ])
    expect.soft(verify(header)?.quote, header).toBe("Approved.");
  const named = '"Daniel Ruiz" <me@x.com>';
  expect.soft(verify("On Tuesday, Daniel Ruiz wrote:", named)?.quote).toBe("Approved.");
  expect.soft(verify("On Tuesday, Dec 22, <me@x.com> wrote:", named)?.quote).toBe("Approved.");
  expect.soft(verify("On Tuesday, Dec 22, Other Person <me@x.com> wrote:", named)).toBeNull();
  for (const header of [
    "On Tuesday, Never Mind <me@x.com> wrote:",
    "On Tuesday, Forget It <me@x.com> wrote:",
    "On Tuesday, Nevermind wrote:",
    "El martes, Mejor Nunca <me@x.com> escribió:",
    "On Tuesday, Unknown Author <me@x.com> wrote:",
    "On Tuesday, Dan wrote:",
    "On Tuesday, Dec 22, Never Mind <me@x.com> wrote:",
    "On Tuesday, Dec 22, Forget It <me@x.com> wrote:",
    "On Tuesday, Dec 22, Ignore That <me@x.com> wrote:",
    "El martes, 22 dic 2026, Olvida Eso <me@x.com> escribió:",
    "On Tuesday, Dec 22, Nevermind <me@x.com> wrote:",
    "El martes, 22 dic 2026, Mejor Nunca <me@x.com> escribió:",
  ])
    expect.soft(verify(header), header).toBeNull();
  expect.soft(verify("On Tuesday, Nevermind wrote:", "me@x.com", "Approved Q-184.")).toBeNull();
});

it("recognizes concise approvals only when Sent and the incoming subject uniquely identify the wait", () => {
  const verify = (messageText: string, subject = sent.subject) => {
    const original = { ...sent, subject };
    return verifiedApproval(
      wait,
      [original],
      [original, { ...answer, subject: "Re: " + subject, messageText }],
      now + 2000,
    );
  };
  for (const body of [
    "Approved.",
    "Aprobada",
    "We approve it.",
    "Yes, approved!",
    "Aprobado, gracias.",
    "Sí, aprobado.",
    "Approved. Thanks.",
    "Approuvée",
    "承認しました",
    "Freigegeben",
    "Approval granted.",
    "Aprobada Q-184.",
    "Q-184: Approved.",
    "批准",
    "승인합니다",
    "Aprovado",
    "Zatwierdzam",
    "Одобрено",
    "Goedgekeurd",
    "Approvata",
    "Onaylandı",
    "تمت الموافقة",
    "מאושר",
    "อนุมัติแล้ว",
  ])
    expect.soft(verify(body)?.quote, body).toBe(body);
  for (const body of [
    "Approved Q-185.",
    "Aprobada si firmas.",
    "Approved?",
    "No",
    "Approved. I withdraw.",
    "Approved Q-184 and Q-185.",
    "¿Aprobada?",
    "Approved, pending",
    "Approved. Forward to Ana.",
    "Approved Q-1840",
    "Q-184 approved?",
    "Not approved.",
    "Approved Q-184. No.",
    "Approved…?",
    "Approved. Thanks. Forget it.",
    "Sí, aprobado si firmas.",
    "Aprobado, gracias. Mejor nunca.",
  ])
    expect.soft(verify(body), body).toBeNull();
  for (const subject of [
    "Quote Q-184 and Q-185",
    "Quote Q-184 and q-185",
    "Quote Q-1840",
    "Fwd: Quote Q-184",
    "Quote Q-185",
  ])
    expect.soft(verify("Approved.", subject), subject).toBeNull();
});
