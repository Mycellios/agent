// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NeedsYouItem, NeedsYouList } from "@mycellios/contracts";
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: (strings: TemplateStringsArray, ...values: unknown[]) => strings.reduce((out, text, i) => out + text + (values[i] ?? ""), "") }) }));
vi.mock("../lib/relative-time", () => ({ formatRelativeTime: () => "1h ago" }));
vi.mock("@mycellios/ui-web", () => ({
  Button: ({ children, variant: _, size: __, ...props }: Record<string, unknown> & { children: ReactNode }) => <button type="button" {...props}>{children}</button>,
  BotAvatar: () => <span data-avatar />,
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
const list = (patch: Partial<NeedsYouList>): NeedsYouList => ({ available: true, items: [], counts: { now: 0, today: 0 }, nextCursor: null, ...patch });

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
  expect(openButton()?.textContent).toContain("3");
  await act(async () => openButton()!.click());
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

it("loads the next page on request", async () => {
  const { rpc } = await render(list({ items: [item({ key: "a" })], counts: { now: 2, today: 0 }, nextCursor: "question|1|a" }));
  rpc.needsYou.list.mockResolvedValueOnce(list({ items: [item({ key: "b", kind: "takeover" })], counts: { now: 2, today: 0 } }));
  await act(async () => openButton()!.click());
  await act(async () => showMore()!.click());
  expect(rpc.needsYou.list).toHaveBeenLastCalledWith({ cursor: "question|1|a" });
  expect(el.querySelectorAll("li")).toHaveLength(2);
  expect(showMore()).toBeUndefined();
});

it("keeps the pages the person opened when the list refreshes, without repeating items", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { rpc } = await render(list({ items: [item({ key: "a" })], counts: { now: 2, today: 0 }, nextCursor: "question|1|a" }));
  rpc.needsYou.list.mockResolvedValueOnce(list({ items: [item({ key: "b", botName: "Leo" })], counts: { now: 2, today: 0 } }));
  await act(async () => openButton()!.click());
  await act(async () => showMore()!.click());
  expect(keys()).toEqual(["Ana: Waiting for your answer", "Leo: Waiting for your answer"]);
  // The refresh reads the first page again, then the next one, until what was on screen is back.
  rpc.needsYou.list
    .mockResolvedValueOnce(list({ items: [item({ key: "a" })], counts: { now: 2, today: 0 }, nextCursor: "question|1|a" }))
    .mockResolvedValueOnce(list({ items: [item({ key: "a" }), item({ key: "b", botName: "Leo" })], counts: { now: 2, today: 0 } }));
  await tick(60_000);
  expect(rpc.needsYou.list.mock.calls.slice(-2).map(([input]) => input)).toEqual([{}, { cursor: "question|1|a", limit: 1 }]);
  expect(keys()).toEqual(["Ana: Waiting for your answer", "Leo: Waiting for your answer"]);
});

it("drops a page that arrives after the list was read again", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { rpc } = await render(list({ items: [item({ key: "a" })], counts: { now: 2, today: 0 }, nextCursor: "question|1|a" }));
  let deliver: (value: NeedsYouList) => void = () => {};
  rpc.needsYou.list.mockImplementationOnce(() => new Promise<NeedsYouList>((resolve) => { deliver = resolve; }));
  await act(async () => openButton()!.click());
  await act(async () => showMore()!.click());
  rpc.needsYou.list.mockResolvedValueOnce(list({ items: [item({ key: "c", botName: "Mia" })], counts: { now: 1, today: 0 } }));
  await tick(60_000);
  await act(async () => deliver(list({ items: [item({ key: "b", botName: "Leo" })], counts: { now: 2, today: 0 } })));
  expect(keys()).toEqual(["Mia: Waiting for your answer"]);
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
