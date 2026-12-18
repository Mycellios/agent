// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NeedsYouItem, NeedsYouList } from "@mycellios/contracts";
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: (strings: TemplateStringsArray, ...values: unknown[]) => strings.reduce((out, text, i) => out + text + (values[i] ?? ""), "") }) }));
vi.mock("../lib/relative-time", () => ({ formatRelativeTime: () => "1h ago" }));
vi.mock("@mycellios/ui-web", () => ({
  Button: ({ children, variant: _, size: __, ...props }: Record<string, unknown> & { children: ReactNode }) => <button type="button" {...props}>{children}</button>,
  BotAvatar: () => <span data-avatar />,
  Disclosure: ({ summary, children, className: _, ...props }: Record<string, unknown> & { summary: ReactNode; children: ReactNode }) =>
    <section {...props}><h3>{summary}</h3>{children}</section>,
}));
vi.mock("@mycellios/ui-web/components/ui/sheet", () => ({
  Sheet: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <div role="dialog">{children}</div> : null),
  SheetContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SheetTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  SheetDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  SheetClose: ({ children }: { children: ReactNode }) => <button type="button">{children}</button>,
}));
import { NeedsYouOverview, needsYouItemPath, needsYouUnavailable } from "./NeedsYouOverview";

let root: Root, el: HTMLDivElement;
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); el = document.createElement("div"); document.body.append(el); root = createRoot(el); });
afterEach(async () => { await act(async () => root.unmount()); el.remove(); vi.useRealTimers(); });

const item = (patch: Partial<NeedsYouItem>): NeedsYouItem => ({
  key: "k", kind: "question", level: "now", botId: "bot1", botName: "Ana", botColor: "green", detail: null, count: 1,
  since: "2026-12-15T08:00:00.000Z", threadId: null, ...patch,
});
const list = (patch: Partial<NeedsYouList>): NeedsYouList => ({ available: true, items: [], counts: { now: 0, today: 0 }, nextCursor: null, truncated: false, ...patch });

async function render(answer: NeedsYouList | null, openChat = vi.fn()) {
  const rpc = { needsYou: { list: vi.fn(async (_input?: unknown): Promise<NeedsYouList | null> => answer) } };
  await act(async () => root.render(<NeedsYouOverview rpc={rpc as never} openChat={openChat} />));
  return { rpc, openChat };
}
const openButton = () => el.querySelector<HTMLButtonElement>("[data-testid=needs-you-overview-open]");

it("is absent while the server does not offer the list", async () => {
  await render(list({ available: false }));
  expect(el.innerHTML).toBe("");
});

it("groups items in Now and Today, names the Mico and opens the right chat", async () => {
  const { openChat } = await render(list({
    items: [
      item({ key: "a", kind: "approval" }),
      item({ key: "q", kind: "question", detail: "Which date works?", threadId: "side1" }),
      item({ key: "f", kind: "forgotten", level: "today", botName: "Leo", botId: "bot2", count: 3, detail: "Send the invoice" }),
    ],
    counts: { now: 2, today: 1 },
  }));
  expect(openButton()?.textContent).toBe("View all pending items");
  await act(async () => openButton()!.click());
  expect(el.querySelector('[aria-label="3 items"]')?.textContent).toBe("3");
  const now = el.querySelector("[data-needs-you-level=now]")!;
  const today = el.querySelector("[data-needs-you-level=today]")!;
  expect(now.querySelector("h3")?.textContent).toContain("Now");
  expect([...now.querySelectorAll("li button")].map((button) => button.getAttribute("aria-label"))).toEqual([
    "Ana: Waiting for your approval",
    "Ana: Which date works?",
  ]);
  expect(today.querySelector("li button")?.getAttribute("aria-label")).toBe("Leo: 3 open items untouched for a day, such as: Send the invoice");
  await act(async () => now.querySelectorAll<HTMLButtonElement>("li button")[1]!.click());
  expect(openChat).toHaveBeenCalledWith("/app/bot1?respond=1&task=side1");
  expect(el.querySelector("[role=dialog]")).toBeNull();
});

it("says so when nothing needs the person", async () => {
  await render(list({}));
  await act(async () => openButton()!.click());
  expect(el.querySelector("[data-testid=needs-you-overview-empty]")?.textContent).toBe("Nothing needs you right now.");
});

const showMore = () => [...el.querySelectorAll("button")].find((button) => button.textContent === "Show more");
const keys = () => [...el.querySelectorAll("li button")].map((button) => button.getAttribute("aria-label"));
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it("loads more by reading the list again from the top, up to one more page", async () => {
  const { rpc } = await render(list({ items: [item({ key: "a" })], counts: { now: 2, today: 0 }, nextCursor: "question|1|a" }));
  rpc.needsYou.list.mockResolvedValueOnce(list({ items: [item({ key: "a" }), item({ key: "b", kind: "takeover" })], counts: { now: 2, today: 0 } }));
  await act(async () => openButton()!.click());
  await act(async () => showMore()!.click());
  expect(rpc.needsYou.list).toHaveBeenLastCalledWith({ limit: 51 });
  expect(el.querySelectorAll("li")).toHaveLength(2);
  expect(showMore()).toBeUndefined();
});

it("keeps the pages the person opened when the list refreshes, without repeating items", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { rpc } = await render(list({ items: [item({ key: "a" })], counts: { now: 2, today: 0 }, nextCursor: "question|1|a" }));
  // The server answers fewer than asked: the read follows the cursor and keeps the first of each key.
  rpc.needsYou.list
    .mockResolvedValueOnce(list({ items: [item({ key: "a" })], counts: { now: 2, today: 0 }, nextCursor: "question|1|a" }))
    .mockResolvedValueOnce(list({ items: [item({ key: "a" }), item({ key: "b", botName: "Leo" })], counts: { now: 2, today: 0 } }));
  await act(async () => openButton()!.click());
  await act(async () => showMore()!.click());
  expect(keys()).toEqual(["Ana: Waiting for your answer", "Leo: Waiting for your answer"]);
  expect(rpc.needsYou.list.mock.calls.slice(-2).map(([input]) => input)).toEqual([{ limit: 51 }, { cursor: "question|1|a", limit: 50 }]);
  // The refresh rebuilds the same extent from the first page.
  rpc.needsYou.list.mockResolvedValueOnce(list({ items: [item({ key: "a" }), item({ key: "b", botName: "Leo" })], counts: { now: 2, today: 0 } }));
  await tick(60_000);
  expect(rpc.needsYou.list).toHaveBeenLastCalledWith({ limit: 51 });
  expect(keys()).toEqual(["Ana: Waiting for your answer", "Leo: Waiting for your answer"]);
});

it("puts an item that changed kind between pages back in its place, once", async () => {
  const { rpc } = await render(list({ items: [item({ key: "q1" }), item({ key: "q2" })], counts: { now: 3, today: 0 }, nextCursor: "question|2|q2" }));
  // q3 became an approval meanwhile: a cursor walk would skip it; the rebuilt list shows it first.
  rpc.needsYou.list.mockResolvedValueOnce(list({
    items: [item({ key: "q3", kind: "approval", botName: "Mia" }), item({ key: "q1" }), item({ key: "q2" })], counts: { now: 3, today: 0 },
  }));
  await act(async () => openButton()!.click());
  await act(async () => showMore()!.click());
  expect(keys()).toEqual(["Mia: Waiting for your approval", "Ana: Waiting for your answer", "Ana: Waiting for your answer"]);
  expect(el.querySelectorAll("li")).toHaveLength(3);
});

it("drops a read that a newer read replaced", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { rpc } = await render(list({ items: [item({ key: "a" })], counts: { now: 2, today: 0 }, nextCursor: "question|1|a" }));
  let deliver: (value: NeedsYouList) => void = () => {};
  rpc.needsYou.list.mockImplementationOnce(() => new Promise<NeedsYouList>((resolve) => { deliver = resolve; }));
  await tick(60_000);
  rpc.needsYou.list.mockResolvedValueOnce(list({ items: [item({ key: "a" }), item({ key: "c", botName: "Mia" })], counts: { now: 2, today: 0 } }));
  await act(async () => openButton()!.click());
  await act(async () => showMore()!.click());
  await act(async () => deliver(list({ items: [item({ key: "b", botName: "Leo" })], counts: { now: 1, today: 0 } })));
  expect(keys()).toEqual(["Ana: Waiting for your answer", "Mia: Waiting for your answer"]);
});

/** A read held open until the test settles it, as a refresh still in flight. */
function heldRead(rpc: { needsYou: { list: { mockImplementationOnce: (fn: () => Promise<NeedsYouList>) => unknown } } }) {
  const held: { resolve: (value: NeedsYouList) => void; reject: (cause: unknown) => void } = { resolve: () => {}, reject: () => {} };
  rpc.needsYou.list.mockImplementationOnce(() => new Promise<NeedsYouList>((resolve, reject) => Object.assign(held, { resolve, reject })));
  return held;
}

for (const [name, settle] of [
  ["refused", (held: ReturnType<typeof heldRead>) => held.reject({ code: "FORBIDDEN" })],
  ["switched off", (held: ReturnType<typeof heldRead>) => held.resolve(list({ available: false }))],
] as const) {
  it(`ignores a stale refresh that answers ${name} after a newer "Show more", and keeps refreshing`, async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { rpc } = await render(list({ items: [item({ key: "a" })], counts: { now: 2, today: 0 }, nextCursor: "question|1|a" }));
    const stale = heldRead(rpc);
    await tick(60_000);
    rpc.needsYou.list.mockResolvedValueOnce(list({ items: [item({ key: "a" }), item({ key: "b", botName: "Leo" })], counts: { now: 2, today: 0 } }));
    await act(async () => openButton()!.click());
    await act(async () => showMore()!.click());
    await act(async () => settle(stale));
    expect(keys()).toEqual(["Ana: Waiting for your answer", "Leo: Waiting for your answer"]);
    const calls = rpc.needsYou.list.mock.calls.length;
    rpc.needsYou.list.mockResolvedValueOnce(list({ items: [item({ key: "c", botName: "Mia" })], counts: { now: 1, today: 0 } }));
    await tick(60_000);
    expect(rpc.needsYou.list.mock.calls.length).toBe(calls + 1);
    expect(keys()).toEqual(["Mia: Waiting for your answer"]);
  });
}

for (const [name, answer] of [
  ["switched off", (rpc: { needsYou: { list: ReturnType<typeof vi.fn> } }) => rpc.needsYou.list.mockResolvedValueOnce(list({ available: false }))],
  ["refused", (rpc: { needsYou: { list: ReturnType<typeof vi.fn> } }) => heldRead(rpc as never)],
] as const) {
  it(`hides the list and stops asking when "Show more" is ${name}`, async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { rpc } = await render(list({ items: [item({ key: "a" })], counts: { now: 2, today: 0 }, nextCursor: "question|1|a" }));
    const held = answer(rpc as never) as ReturnType<typeof heldRead> | undefined;
    await act(async () => openButton()!.click());
    const click = act(async () => showMore()!.click());
    if (held && "reject" in held) await act(async () => held.reject({ code: "FORBIDDEN" }));
    await click;
    expect(el.innerHTML).toBe("");
    const calls = rpc.needsYou.list.mock.calls.length;
    await tick(5 * 60_000);
    expect(rpc.needsYou.list.mock.calls.length).toBe(calls);
  });
}

it("hides the list when a later page of the same read is no longer offered", async () => {
  const { rpc } = await render(list({ items: [item({ key: "a" })], counts: { now: 2, today: 0 }, nextCursor: "question|1|a" }));
  rpc.needsYou.list
    .mockResolvedValueOnce(list({ items: [item({ key: "a" })], counts: { now: 2, today: 0 }, nextCursor: "question|1|a" }))
    .mockResolvedValueOnce(list({ available: false }));
  await act(async () => openButton()!.click());
  await act(async () => showMore()!.click());
  expect(el.innerHTML).toBe("");
});

it("keeps the list and retries when \"Show more\" fails for another reason", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { rpc } = await render(list({ items: [item({ key: "a" })], counts: { now: 2, today: 0 }, nextCursor: "question|1|a" }));
  rpc.needsYou.list.mockResolvedValueOnce(null);
  await act(async () => openButton()!.click());
  await act(async () => showMore()!.click());
  expect(keys()).toEqual(["Ana: Waiting for your answer"]);
  expect(el.querySelector("[role=alert]")?.textContent).toBe("Could not refresh this list.");
  rpc.needsYou.list.mockResolvedValueOnce(list({ items: [item({ key: "a" }), item({ key: "b", botName: "Leo" })], counts: { now: 2, today: 0 } }));
  await tick(5_000);
  expect(keys()).toEqual(["Ana: Waiting for your answer", "Leo: Waiting for your answer"]);
  expect(el.querySelector("[role=alert]")).toBeNull();
});

it("says so when the list is incomplete", async () => {
  await render(list({ items: [item({ key: "a" })], counts: { now: 1, today: 0 }, truncated: true }));
  await act(async () => openButton()!.click());
  expect(el.querySelector("[data-testid=needs-you-overview-incomplete]")?.textContent).toBe("This list is incomplete: some items only appear in each Mico's chat.");
});

it("never says that nothing needs the person when an incomplete list came back empty", async () => {
  await render(list({ truncated: true }));
  await act(async () => openButton()!.click());
  expect(el.querySelector("[data-testid=needs-you-overview-empty]")).toBeNull();
  expect(el.querySelector("[data-testid=needs-you-overview-incomplete]")?.textContent).toBe("This list is incomplete: some items only appear in each Mico's chat.");
});

it("does not say so when the list is complete", async () => {
  await render(list({ items: [item({ key: "a" })], counts: { now: 1, today: 0 } }));
  await act(async () => openButton()!.click());
  expect(el.querySelector("[data-testid=needs-you-overview-incomplete]")).toBeNull();
});

it("keeps trying after a failed first read, and stops only when the list is not offered", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { rpc } = await render(null);
  expect(el.innerHTML).toBe("");
  rpc.needsYou.list.mockResolvedValueOnce(null);
  await tick(5_000);
  expect(el.innerHTML).toBe("");
  rpc.needsYou.list.mockResolvedValueOnce(list({ items: [item({ key: "a" })], counts: { now: 1, today: 0 } }));
  await tick(10_000);
  expect(openButton()).not.toBeNull();
  expect(rpc.needsYou.list).toHaveBeenCalledTimes(3);
  expect(needsYouUnavailable({ code: "NOT_FOUND" })).toBe(true);
  expect(needsYouUnavailable({ code: "FORBIDDEN" })).toBe(true);
  expect(needsYouUnavailable({ code: "INTERNAL_SERVER_ERROR" })).toBe(false);
  expect(needsYouUnavailable(new TypeError("Failed to fetch"))).toBe(false);
});

it("stops asking once the server says the list is not offered", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { rpc } = await render(list({ available: false }));
  await tick(5 * 60_000);
  expect(rpc.needsYou.list).toHaveBeenCalledTimes(1);
});

it("leads to the main chat for items without a conversation", () => {
  expect(needsYouItemPath({ botId: "b 1", kind: "failed_work", threadId: null })).toBe("/app/b%201");
  expect(needsYouItemPath({ botId: "b1", kind: "failed_routine", threadId: "t1" })).toBe("/app/b1?task=t1");
  expect(needsYouItemPath({ botId: "b1", kind: "approval", threadId: null })).toBe("/app/b1?respond=1");
});

describe("the person's own actions", () => {
  const withActions = (patch: Partial<NeedsYouList>) => list({ actions: true, held: [], ...patch });
  async function renderActions(answer: NeedsYouList, update: (input: unknown) => unknown = vi.fn(async () => ({ available: true, changed: true }))) {
    const rpc = { needsYou: { list: vi.fn(async (_input?: unknown): Promise<NeedsYouList | null> => answer), update: vi.fn(update) } };
    await act(async () => root.render(<NeedsYouOverview rpc={rpc as never} openChat={vi.fn()} />));
    await act(async () => openButton()!.click());
    return rpc;
  }
  const actionButton = (key: string, label: string) =>
    el.querySelector(`[data-needs-you-actions="${key}"]`)?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) ?? null;

  it("offers no action on a server that does not take them", async () => {
    const rpc = { needsYou: { list: vi.fn(async () => list({ items: [item({ key: "run:a" })], counts: { now: 1, today: 0 } })), update: vi.fn() } };
    await act(async () => root.render(<NeedsYouOverview rpc={rpc as never} openChat={vi.fn()} />));
    await act(async () => openButton()!.click());
    expect(el.querySelector("[data-needs-you-actions]")).toBeNull();
  });

  it("marks an item done with its key and time, then reads the list again without it", async () => {
    const rpc = await renderActions(withActions({ items: [item({ key: "run:a" }), item({ key: "run:b", kind: "approval" })], counts: { now: 2, today: 0 } }));
    rpc.needsYou.list.mockResolvedValueOnce(withActions({ items: [item({ key: "run:b", kind: "approval" })], counts: { now: 1, today: 0 } }));
    await act(async () => actionButton("run:a", "Mark as done")!.click());
    expect(rpc.needsYou.update).toHaveBeenCalledWith({ key: "run:a", since: "2026-12-15T08:00:00.000Z", kind: "question", count: 1, action: "done" });
    expect(el.querySelector('[data-needs-you-actions="run:a"]')).toBeNull();
    expect(el.querySelector('[data-needs-you-actions="run:b"]')).not.toBeNull();
  });

  it("shows Useful / Not useful as pressed and keeps the item listed", async () => {
    const rpc = await renderActions(withActions({ items: [item({ key: "run:a", feedback: "useful" })], counts: { now: 1, today: 0 } }));
    expect(actionButton("run:a", "Useful")?.getAttribute("aria-pressed")).toBe("true");
    expect(actionButton("run:a", "Not useful")?.getAttribute("aria-pressed")).toBe("false");
    rpc.needsYou.list.mockResolvedValueOnce(withActions({ items: [item({ key: "run:a", feedback: "not_useful" })], counts: { now: 1, today: 0 } }));
    await act(async () => actionButton("run:a", "Not useful")!.click());
    expect(rpc.needsYou.update).toHaveBeenCalledWith({ key: "run:a", since: "2026-12-15T08:00:00.000Z", kind: "question", count: 1, action: "not_useful" });
    expect(actionButton("run:a", "Not useful")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("says when a change could not be saved and keeps the item", async () => {
    // A failed call whose rejection is already handled, so the fixture leaves no unhandled rejection behind.
    const failing = () => {
      const call = Promise.reject(Object.assign(new Error("offline"), { code: "INTERNAL_SERVER_ERROR" }));
      call.catch(() => undefined);
      return call;
    };
    await renderActions(withActions({ items: [item({ key: "run:a" })], counts: { now: 1, today: 0 } }), failing);
    await act(async () => actionButton("run:a", "Mark as done")!.click());
    expect(el.querySelector("[role=alert]")?.textContent).toBe("Could not save this change. Try again.");
    expect(actionButton("run:a", "Mark as done")?.disabled).toBe(false);
  });

  it("reads the list again and says so when the item changed since the person looked", async () => {
    // Refused as changed (now an approval); the rejection is already handled, so none is left behind.
    const changed = () => {
      const call = Promise.reject(Object.assign(new Error("changed"), { code: "CONFLICT" }));
      call.catch(() => undefined);
      return call;
    };
    const rpc = await renderActions(withActions({ items: [item({ key: "run:a" })], counts: { now: 1, today: 0 } }), changed);
    rpc.needsYou.list.mockResolvedValueOnce(withActions({ items: [item({ key: "run:a", kind: "approval" })], counts: { now: 1, today: 0 } }));
    const reads = rpc.needsYou.list.mock.calls.length;
    await act(async () => actionButton("run:a", "Mark as done")!.click());
    expect(rpc.needsYou.list.mock.calls.length).toBe(reads + 1);
    expect(el.querySelector("[data-testid=needs-you-overview-changed]")?.textContent)
      .toBe("This item changed since you looked, so the list was updated. Check it and try again.");
    expect(el.querySelector("[role=alert]")).toBeNull();
    expect(el.querySelector('[data-needs-you-item="approval"]')).not.toBeNull();
  });

  // Review round 2, finding 4: the refresh after "changed" fails.
  it("shows only the refresh error, never \"the list was updated\", when the read after a change fails", async () => {
    const handled = (error: Error) => {
      const call = Promise.reject(error);
      call.catch(() => undefined);
      return call;
    };
    const rpc = await renderActions(withActions({ items: [item({ key: "run:a" })], counts: { now: 1, today: 0 } }),
      () => handled(Object.assign(new Error("changed"), { code: "CONFLICT" })));
    rpc.needsYou.list.mockImplementationOnce(() => handled(Object.assign(new Error("offline"), { code: "INTERNAL_SERVER_ERROR" })));
    const reads = rpc.needsYou.list.mock.calls.length;
    await act(async () => actionButton("run:a", "Mark as done")!.click());
    expect(rpc.needsYou.list.mock.calls.length).toBe(reads + 1);
    expect(el.querySelector("[data-testid=needs-you-overview-changed]")).toBeNull();
    expect([...el.querySelectorAll("[role=alert]")].map((node) => node.textContent)).toEqual(["Could not refresh this list."]);
    // The screen still shows what it had, and the next click starts clean.
    expect(actionButton("run:a", "Mark as done")?.disabled).toBe(false);
  });

  it("lists held-back items apart and raises one anyway", async () => {
    const held = item({ key: "look:h", kind: "raised_look", level: "today" });
    const rpc = await renderActions(withActions({ items: [item({ key: "run:a" })], counts: { now: 1, today: 0 }, held: [held] }));
    const section = el.querySelector("[data-testid=needs-you-overview-held]")!;
    expect(section.textContent).toContain("Held back");
    expect(section.querySelector('[data-needs-you-actions="look:h"] button[aria-label="Mark as done"]')).toBeNull();
    rpc.needsYou.list.mockResolvedValueOnce(withActions({ items: [item({ key: "run:a" }), held], counts: { now: 1, today: 1 } }));
    const raise = [...section.querySelectorAll("button")].find((button) => button.textContent === "Raise anyway")!;
    await act(async () => raise.click());
    expect(rpc.needsYou.update).toHaveBeenCalledWith({ key: "look:h", since: "2026-12-15T08:00:00.000Z", kind: "raised_look", count: 1, action: "raise_anyway" });
    expect(el.querySelector("[data-testid=needs-you-overview-held]")).toBeNull();
    expect(el.querySelector('[data-needs-you-level=today] [data-needs-you-actions="look:h"]')).not.toBeNull();
  });
});
