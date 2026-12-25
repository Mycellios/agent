// @vitest-environment jsdom

import type { Space } from "@mycellios/contracts";
import type { ComponentProps } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
}));
vi.mock("@lingui/core/macro", () => ({ t: (parts: TemplateStringsArray) => parts.join("") }));
vi.mock("@mycellios/ui-web", () => ({
  Button: ({ variant: _variant, size: _size, ...props }: ComponentProps<"button"> & {
    variant?: string; size?: string;
  }) => <button type="button" {...props} />,
}));

import { AccountProjects } from "./AccountProjects";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const personal = {
  id: "space-personal",
  name: "Personal",
  isDefault: true,
  hasContent: true,
  bots: [],
  groups: [],
  externalConversations: [],
  botSections: [],
} as Space;

async function show(props: Partial<ComponentProps<typeof AccountProjects>> = {}) {
  const noop = () => undefined;
  await act(async () => root.render(
    <AccountProjects spaces={[personal]} currentId={personal.id} shared={[]} onOpen={noop}
      onCreate={noop} onShared={noop} onSettings={noop} onFiles={noop} onMemory={noop} {...props} />,
  ));
}

it("lists shared projects by name and owner without switching to their private chats", async () => {
  const onOpen = vi.fn();
  const onShared = vi.fn();
  await show({ onOpen, onShared, shared: [{ id: "launch", name: "Launch", role: "member", ownerName: "Ana" }] });
  const shared = container.querySelector<HTMLButtonElement>('[data-testid="shared-space"]');
  expect(shared?.textContent).toBe("LaunchAna");
  await act(async () => shared!.click());
  expect(onShared).toHaveBeenCalledWith("launch");
  expect(onOpen).not.toHaveBeenCalled();
});

it("offers the first project without leaking the old default name or inactive shared rows", async () => {
  const onCreate = vi.fn();
  await show({ onCreate });
  expect(container.querySelector('[data-testid="shared-space"]')).toBeNull();
  expect(container.querySelector('[aria-current="page"]')?.textContent).toContain("Account");
  expect(container.textContent).not.toContain("Personal");
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="New project"]')!.click());
  expect(onCreate).toHaveBeenCalledOnce();
});

it("keeps the active project visible when folded and navigates to the selected Mico", async () => {
  const onOpen = vi.fn();
  const project = { ...personal, name: "Finance", id: "p", isDefault: false, bots: [{ id: "mico" }] } as Space;
  await show({ onOpen, spaces: [personal, project] });
  expect(container.querySelector('[aria-expanded="true"]')).toBeTruthy();
  const find = () => Array.from(container.querySelectorAll("button")).find(button => button.textContent?.includes("Finance"));
  await act(async () => find()!.click());
  expect(onOpen).toHaveBeenCalledWith("p", "/app/mico");
  await show({ spaces: [personal, project], currentId: "p" });
  await act(async () => container.querySelector<HTMLButtonElement>("[aria-expanded]")!.click());
  expect(find()?.getAttribute("aria-current")).toBe("page");
});

it("keeps an unread side conversation visible even in a folded project", async () => {
  const project = { ...personal, name: "Finance", id: "p", isDefault: false,
    bots: [{ id: "mico", conversations: { unread: 1 } }] } as Space;
  await show({ spaces: [personal, project] });
  const toggle = container.querySelector<HTMLButtonElement>('[aria-expanded="true"]')!;
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.querySelector('[data-project-signal="unread"]')).toBeTruthy();
  await act(async () => toggle.click());
  expect(toggle.querySelector("[data-project-signal]")).toBeNull();
  expect(container.querySelector('[data-destination="p"] [data-project-signal="unread"]')).toBeTruthy();
});
