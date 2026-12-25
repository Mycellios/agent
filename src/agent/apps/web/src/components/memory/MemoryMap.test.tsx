// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Colony } from "../../lib/memory-map";
import type { VaultGraphEdge, VaultGraphNode } from "../../lib/memory-vault";
import { MemoryMap } from "./MemoryMap";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => text + part + (values[index] ?? ""), ""),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));

vi.mock("@mycellios/ui-web", () => ({
  BotAvatar: ({ size }: { size: number }) => <span style={{ width: size, height: size }} />,
  Button: ({
    children,
    variant: _variant,
    size: _size,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: string;
    size?: string;
  }) => <button {...props}>{children}</button>,
  NativeSelect: ({
    size: _size,
    ...props
  }: React.SelectHTMLAttributes<HTMLSelectElement> & { size?: string }) => (
    <select {...props} />
  ),
  NativeSelectOption: (props: React.OptionHTMLAttributes<HTMLOptionElement>) => (
    <option {...props} />
  ),
}));

function node(id: string, group: string): VaultGraphNode {
  return { id, label: id, group, ghost: false, essential: false, degree: 0 };
}

function colonies(keys: string[]): Colony[] {
  return keys.map((key) => ({
    key,
    name: key,
    color: "black",
    root: `root-${key}`,
    count: 1,
  }));
}

function renderMap({
  groups,
  nodes,
  edges = [],
  onList = vi.fn(),
}: {
  groups: Colony[];
  nodes: VaultGraphNode[];
  edges?: VaultGraphEdge[];
  onList?: () => void;
}) {
  act(() => {
    root.render(
      <MemoryMap
        groups={groups}
        nodes={nodes}
        edges={edges}
        selected={null}
        matches={null}
        onOpen={vi.fn()}
        onNew={vi.fn()}
        onList={onList}
      />,
    );
  });
  return onList;
}

function selectionButton() {
  return [...host.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Showing a selection"),
  );
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// 9 bots + general = 2 pages; the first bot has 50 notes, far above the
// per-page placement limit, so the first page is a selection.
const manyKeys = ["general", ...Array.from({ length: 9 }, (_, i) => `bot-${i}`)];
const manyNodes: VaultGraphNode[] = [
  ...manyKeys.map((key) => node(`root-${key}`, key)),
  ...Array.from({ length: 50 }, (_, i) => node(`note-${i}`, "bot-0")),
];

it("shows the list action alongside the pager when a paged page is limited", () => {
  const onList = renderMap({ groups: colonies(manyKeys), nodes: manyNodes });
  const pager = host.querySelector<HTMLSelectElement>('select[aria-label="Page"]');
  expect(pager).not.toBeNull();
  expect([...pager!.options].map((option) => option.textContent)).toEqual(["1 / 2", "2 / 2"]);
  expect(selectionButton()).toBeTruthy();
  expect(selectionButton()!.closest(".mem-hint-actions")).not.toBeNull();
  act(() => selectionButton()!.click());
  expect(onList).toHaveBeenCalledTimes(1);
});

it("shows only the pager when a paged page is not limited", () => {
  const groups = colonies(manyKeys);
  renderMap({
    groups,
    nodes: groups.map((group) => node(`root-${group.key}`, group.key)),
  });
  expect(host.querySelector('select[aria-label="Page"]')).not.toBeNull();
  expect(selectionButton()).toBeUndefined();
});

it("shows the list action on a single limited page and no pager", () => {
  const groups = colonies(["general", "bot-0", "bot-1"]);
  renderMap({
    groups,
    nodes: [
      ...groups.map((group) => node(`root-${group.key}`, group.key)),
      ...Array.from({ length: 50 }, (_, i) => node(`note-${i}`, "bot-0")),
    ],
  });
  expect(host.querySelector('select[aria-label="Page"]')).toBeNull();
  expect(selectionButton()).toBeTruthy();
});

it("keeps the hint on a single unlimited page", () => {
  const groups = colonies(["general", "bot-0"]);
  renderMap({
    groups,
    nodes: groups.map((group) => node(`root-${group.key}`, group.key)),
  });
  expect(host.querySelector('select[aria-label="Page"]')).toBeNull();
  expect(selectionButton()).toBeUndefined();
  expect(host.textContent).toContain("Choose a Mico");
});
