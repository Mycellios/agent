// @vitest-environment jsdom
import type { Bot, Group } from "@mycellios/contracts";
import { act, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) => String.raw({ raw: parts }, ...values),
  }),
}));
vi.mock("./dialogs", () => ({
  DeleteBotDialog: ({ bot, onConfirm }: { bot: Bot; onConfirm: (deleteMemories: boolean) => Promise<void> }) => (
    <button type="button" data-testid="confirm-bot" onClick={() => void onConfirm(true)}>{bot.name}</button>
  ),
  DeleteItemDialog: ({ item, onConfirm }: { item: Group; onConfirm: () => Promise<void> }) => (
    <button type="button" data-testid="confirm-group" onClick={() => void onConfirm()}>{item.name}</button>
  ),
}));

import { ArchivedChats } from "./archived-chats";

const bot = { id: "bot", name: "Writer", color: "#9B5CF6", status: "idle" } as Bot;
const group = { id: "group", name: "Team", members: [] } as unknown as Group;
const actions = { restoreBot: vi.fn(), restoreGroup: vi.fn(), deleteBot: vi.fn(), deleteGroup: vi.fn() };
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const action of Object.values(actions)) action.mockReset().mockResolvedValue(undefined);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (bots: Bot[], groups: Group[]) =>
  act(async () => root.render(<ArchivedChats bots={bots} groups={groups} {...actions} />));
const click = (selector: string) => act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());

it("says when nothing is archived", async () => {
  await render([], []);
  expect(host.textContent).toBe("No archived chats.");
});

it("restores Micos and groups, and says when that fails", async () => {
  await render([bot], [group]);
  await click('[aria-label="Restore Writer"]');
  expect(actions.restoreBot).toHaveBeenCalledExactlyOnceWith(bot);
  actions.restoreGroup.mockRejectedValue(new Error(" "));
  await click('[aria-label="Restore Team"]');
  expect(actions.restoreGroup).toHaveBeenCalledExactlyOnceWith(group);
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(host.querySelector<HTMLButtonElement>('[aria-label="Restore Team"]')!.disabled).toBe(false);
});

it("deletes only after the confirmation, which closes when it is done", async () => {
  await render([bot], [group]);
  await click('[aria-label="Delete Writer"]');
  expect(actions.deleteBot).not.toHaveBeenCalled();
  await click('[data-testid="confirm-bot"]');
  expect(actions.deleteBot).toHaveBeenCalledExactlyOnceWith(bot, true);
  expect(host.querySelector('[data-testid="confirm-bot"]')).toBeNull();
  await click('[aria-label="Delete Team"]');
  await click('[data-testid="confirm-group"]');
  expect(actions.deleteGroup).toHaveBeenCalledExactlyOnceWith(group);
  expect(host.querySelector('[data-testid="confirm-group"]')).toBeNull();
});
