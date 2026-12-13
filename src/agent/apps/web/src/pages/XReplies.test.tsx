// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const create = vi.fn(async (input: Record<string, unknown>) => ({ id: "bot-x", ...input }));
let bots: Array<Record<string, unknown>> = [];
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (parts: TemplateStringsArray, ...values: unknown[]) => parts.reduce((out, part, index) => out + part + (values[index] ?? ""), "") }),
  Trans: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock("../lib/space-rpc", () => ({ useSpaceRpc: () => ({ bots: { create } }) }));
vi.mock("../lib/query", () => ({
  useSpaceQueries: () => ({
    bots: { list: { key: () => ["bots", "list"], queryOptions: () => ({ queryKey: ["bots", "list"], queryFn: async () => bots }) } },
  }),
}));
import { findXMico, XReplies } from "./XReplies";

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
  bots = [];
  vi.clearAllMocks();
});
async function mount() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root!.render(<QueryClientProvider client={client}><XReplies /></QueryClientProvider>));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

it("finds the X Mico by its template key and ignores archived and other Micos", () => {
  const key = "template:x-replies:abc";
  expect(findXMico([{ id: "a", spawnKey: "marketplace:1" }, { id: "b", spawnKey: key, archivedAt: "2026-01-01" }, { id: "c", spawnKey: key, archivedAt: null }] as never)?.id).toBe("c");
  expect(findXMico([{ id: "a", spawnKey: null }] as never)).toBeUndefined();
  expect(findXMico(undefined)).toBeUndefined();
});

it("picks the oldest active X Mico when there are several", () => {
  const key = "template:x-replies:";
  const mico = (id: string, createdAt: string) => ({ id, spawnKey: `${key}${id}`, archivedAt: null, createdAt });
  expect(findXMico([mico("b", "2026-02-01T00:00:00.000Z"), mico("a", "2026-01-01T00:00:00.000Z"), mico("c", "2026-03-01T00:00:00.000Z")] as never)?.id).toBe("a");
});

it("offers adding the X Mico first and creates it from the template", async () => {
  await mount();
  expect(host.querySelector('[data-step="mico"]')).not.toBeNull();
  expect(host.querySelector('[data-step="extension"]')).toBeNull();
  expect(host.querySelector('[data-testid="x-replies-status"]')!.textContent).toBe("Not set up");
  const add = [...host.querySelectorAll("button")].find((button) => button.textContent === "Add X Mico")!;
  await act(async () => add.click());
  expect(create).toHaveBeenCalledTimes(1);
  const input = create.mock.calls[0]![0] as { name: string; spawnKey: string; instructions: string; computerMode: string };
  expect(input.name).toBe("X");
  expect(input.spawnKey.startsWith("template:x-replies:")).toBe(true);
  expect(input.instructions).toContain("Never open links to x.com or twitter.com");
  expect(input.computerMode).toBe("isolated");
});

it("moves on to the extension once the Mico exists and never offers a second one", async () => {
  bots = [{ id: "bot-x", name: "X", spawnKey: "template:x-replies:abc", archivedAt: null }];
  await mount();
  expect(host.querySelector('[data-step="mico"]')).toBeNull();
  expect(host.querySelector('[data-step="extension"]')?.textContent).toBe("Allow x.com in the extension");
  expect(host.querySelector('[data-testid="x-replies-status"]')!.textContent).toBe("Open in the extension");
  expect(create).not.toHaveBeenCalled();
});

it("points people to their own Composio account now that the shared X connection is retired", async () => {
  const own = vi.fn();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => root!.render(<QueryClientProvider client={client}><XReplies onUseOwnComposio={own} /></QueryClientProvider>));
  const button = [...host.querySelectorAll("button")].find((item) => item.textContent === "Other apps: connect your own Composio")!;
  await act(async () => button.click());
  expect(own).toHaveBeenCalledTimes(1);
});
