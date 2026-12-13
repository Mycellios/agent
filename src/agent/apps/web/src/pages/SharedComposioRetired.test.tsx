// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
import { retiredSharedConnections, SharedComposioRetired } from "./SharedComposioRetired";

const row = (id: string, extra: Record<string, unknown> = {}) =>
  ({ id, connectorId: "composio", provider: "gmail", displayName: `App ${id}`, status: "connected", capabilities: [], createdAt: "2026-01-01T00:00:00Z", ...extra }) as never;

let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement;
afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  host?.remove();
});
function mount(node: ReactNode) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
}

it("lists only retired shared connections that are not revoked", () => {
  expect(retiredSharedConnections([row("a", { sharedRetired: true }), row("b", { sharedRetired: true, status: "revoked" }), row("c")]).map((entry) => entry.id)).toEqual(["a"]);
  expect(retiredSharedConnections(undefined)).toEqual([]);
});

it("shows nothing when no connection needs reconnecting", () => {
  mount(<SharedComposioRetired rows={[row("a")]} onReconnect={() => undefined} />);
  expect(host.querySelector('[data-testid="shared-composio-retired"]')).toBeNull();
});

it("offers to reconnect with the person's own Composio and keeps every row visible", () => {
  const onReconnect = vi.fn();
  mount(<SharedComposioRetired rows={[row("a", { sharedRetired: true }), row("b", { sharedRetired: true })]} onReconnect={onReconnect} />);
  expect([...host.querySelectorAll('[data-testid="shared-composio-row"]')].map((node) => node.textContent)).toEqual(["App a", "App b"]);
  act(() => (host.querySelector('[data-testid="shared-composio-reconnect"]') as HTMLButtonElement).click());
  expect(onReconnect).toHaveBeenCalledTimes(1);
});
