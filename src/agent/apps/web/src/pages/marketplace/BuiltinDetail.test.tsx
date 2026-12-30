// @vitest-environment jsdom
import type { McpServer } from "@mycellios/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    i18n: { locale: "en" },
    t: (parts: TemplateStringsArray, ...values: unknown[]) => parts.reduce((out, part, index) => out + part + (values[index] ?? ""), ""),
  }),
  Trans: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
import { installFocusInput } from "../../lib/focus-input";
import type { MicoAccessModel } from "../../lib/use-mico-access";
import { BuiltinDetail } from "./BuiltinDetail";
import { BUILTIN_INTEGRATIONS, type BuiltinIntegration } from "./builtin-integrations";

const app = (slug: string) => BUILTIN_INTEGRATIONS.find(entry => entry.slug === slug) as BuiltinIntegration;
const server = (slug: string, extra: Record<string, unknown> = {}) =>
  ({ id: `srv-${slug}`, slug: `app-${slug}`, name: app(slug).name, endpoint: app(slug).endpoint, enabled: true, oauthStatus: "none", hasSecret: false, health: { status: "ok" }, createdAt: "2026-01-01T00:00:00Z", ...extra }) as unknown as McpServer;
let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement;
afterEach(() => { if (root) act(() => root!.unmount()); root = undefined; host?.remove(); });
type Props = Partial<Parameters<typeof BuiltinDetail>[0]>;
function mount(slug: string, serverValue: McpServer | McpServer[] | undefined, props: Props = {}) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const handlers = { onBack: vi.fn(), onConnect: vi.fn(), onAddAccount: vi.fn(), onReconnect: vi.fn(), onRename: vi.fn(), onDisconnect: vi.fn(), onDisconnectAll: vi.fn() };
  const servers = Array.isArray(serverValue) ? serverValue : serverValue ? [serverValue] : [];
  act(() => root!.render(<BuiltinDetail app={app(slug)} servers={servers} busy={false} signingIn={false} {...handlers} {...props} />));
  return handlers;
}
const byId = (id: string) => host.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement | null;
const text = () => host.textContent ?? "";
const remount = () => { act(() => root!.unmount()); host.remove(); };

it("shows the guide, prompts and a Connect action before the app is connected", () => {
  const { onConnect } = mount("composio-connect", undefined, { onStartChat: vi.fn() });
  expect(byId("builtin-status")!.textContent).toBe("Not connected");
  expect(text()).toContain("more than 1,000 other apps");
  expect(text()).toContain("What a Mico can do");
  expect(text()).toContain("Common questions");
  expect(text()).toContain("Where do I find my ck_ key?");
  expect(host.querySelectorAll('[data-testid="integration-uses"] li')).toHaveLength(4);
  expect(host.querySelectorAll('[data-testid="integration-prompts"] button')).toHaveLength(3);
  const sources = [...host.querySelectorAll('[data-testid="integration-sources"] a')].map(link => link.getAttribute("href"));
  expect(sources).toEqual(["https://docs.composio.dev/docs/composio-connect", "https://docs.composio.dev/docs"]);
  expect(text()).toContain("Sign in with Composio, or use an API key instead.");
  expect(byId("builtin-accounts")).toBeNull();
  expect(byId("builtin-disconnect")).toBeNull();
  act(() => byId("builtin-detail-connect")!.click());
  expect(onConnect).toHaveBeenCalledTimes(1);
});

it("keeps the same guide and prompts once connected and swaps the actions", () => {
  const onStartChat = vi.fn();
  const { onReconnect, onDisconnect, onConnect } = mount("composio-connect", server("composio-connect", { oauthStatus: "connected" }), { onStartChat });
  expect(byId("builtin-status")!.textContent).toBe("Connected");
  expect(byId("builtin-detail-connect")).toBeNull();
  expect(text()).toContain("Signed in with Composio.");
  expect(text()).toContain("What a Mico can do");
  const chips = [...host.querySelectorAll('[data-testid="integration-prompts"] button')] as HTMLButtonElement[];
  expect(chips.map(chip => chip.textContent)).toContain("Post a summary of this pull request to the team channel.");
  act(() => chips[1]!.click());
  expect(onStartChat).toHaveBeenCalledWith("Post a summary of this pull request to the team channel.");
  expect(byId("builtin-reconnect-srv-composio-connect")!.textContent).toBe("Sign in again");
  act(() => byId("builtin-reconnect-srv-composio-connect")!.click());
  expect(onReconnect).toHaveBeenCalledWith(expect.objectContaining({ id: "srv-composio-connect" }));
  expect(onConnect).not.toHaveBeenCalled();
  expect(onDisconnect).not.toHaveBeenCalled();
});

it("offers to change the key when the app is connected with one", () => {
  mount("composio-connect", server("composio-connect", { hasSecret: true }));
  expect(byId("builtin-status")!.textContent).toBe("Connected");
  expect(text()).toContain("An API key is saved for Composio.");
  expect(byId("builtin-reconnect-srv-composio-connect")!.textContent).toBe("Change key");
  remount();
  mount("github", server("github", { hasSecret: true }));
  expect(byId("builtin-reconnect-srv-github")!.textContent).toBe("Change key");
});

it("asks for confirmation before disconnecting one account", () => {
  const { onDisconnect, onDisconnectAll } = mount("composio-connect", server("composio-connect", { oauthStatus: "connected" }));
  act(() => byId("builtin-disconnect-srv-composio-connect")!.click());
  expect(onDisconnect).not.toHaveBeenCalled();
  expect(byId("builtin-disconnect-srv-composio-connect")).toBeNull();
  act(() => byId("builtin-disconnect-confirm-srv-composio-connect")!.click());
  expect(onDisconnect).toHaveBeenCalledWith(expect.objectContaining({ id: "srv-composio-connect" }));
  expect(onDisconnectAll).not.toHaveBeenCalled();
  expect(byId("builtin-disconnect-confirm-srv-composio-connect")).toBeNull();
  expect(byId("builtin-disconnect-srv-composio-connect")).toBeTruthy();
  expect(byId("builtin-disconnect")).toBeNull(); // One account: the account's own Disconnect is the only one.
});

it.each(["one", "all"] as const)(
  "withdraws a pending disconnect (%s) if an account is replaced during a refresh",
  (scope) => {
    const first = server("linear", { revision: 2, oauthStatus: "connected" });
    const second = server("linear", { id: "second", revision: 1, oauthStatus: "connected" });
    const handlers = mount("linear", [first, second]);
    const open = scope === "one" ? "builtin-disconnect-srv-linear" : "builtin-disconnect-all";
    const confirm =
      scope === "one" ? "builtin-disconnect-confirm-srv-linear" : "builtin-disconnect-all-confirm";
    const refresh = (current: McpServer[]) =>
      act(() =>
        root!.render(
          <BuiltinDetail
            app={app("linear")}
            servers={current}
            busy={false}
            signingIn={false}
            {...handlers}
          />,
        ),
      );
    act(() => byId(open)!.click());
    refresh([{ ...second }, { ...first }]);
    expect(byId(confirm)).toBeTruthy();
    refresh([second, { ...first, revision: 3 }]);
    expect(byId(confirm)).toBeNull();
    expect(handlers.onDisconnect).not.toHaveBeenCalled();
    expect(handlers.onDisconnectAll).not.toHaveBeenCalled();
    act(() => byId(open)!.click());
    act(() => byId(confirm)!.click());
    if (scope === "one")
      expect(handlers.onDisconnect).toHaveBeenCalledWith(
        expect.objectContaining({ id: first.id, revision: 3 }),
      );
    else expect(handlers.onDisconnectAll).toHaveBeenCalledTimes(1);
  },
);

it("does not include a newly added account in a disconnect-all confirmation", () => {
  const first = server("github", { revision: 1 });
  const second = server("github", { id: "second", revision: 1 });
  const handlers = mount("github", [first, second]);
  act(() => byId("builtin-disconnect-all")!.click());
  act(() =>
    root!.render(
      <BuiltinDetail
        app={app("github")}
        servers={[first, second, { ...first, id: "third" }]}
        busy={false}
        signingIn={false}
        {...handlers}
      />,
    ),
  );
  expect(byId("builtin-disconnect-all-confirm")).toBeNull();
  act(() =>
    root!.render(
      <BuiltinDetail
        app={app("github")}
        servers={[first, second]}
        busy={false}
        signingIn={false}
        {...handlers}
      />,
    ),
  );
  expect(byId("builtin-disconnect-all-confirm")).toBeNull();
  expect(handlers.onDisconnectAll).not.toHaveBeenCalled();
});

it("tells an expired sign-in apart from a disconnected app", () => {
  mount("linear", server("linear", { oauthStatus: "reconnect" }));
  expect(byId("builtin-status")!.textContent).toBe("Needs attention");
  expect(text()).toContain("Your sign-in with Linear has expired.");
  expect(byId("builtin-reconnect-srv-linear")!.textContent).toBe("Sign in again");
  expect(byId("builtin-account-srv-linear")).toBeTruthy();
});

it("reports a switched-off or unreachable server as needing attention", () => {
  mount("linear", server("linear", { oauthStatus: "connected", enabled: false }));
  expect(byId("builtin-status")!.textContent).toBe("Needs attention");
  expect(text()).toContain("Linear is switched off in MCP servers.");
  remount();
  mount("linear", server("linear", { oauthStatus: "connected", health: { status: "error" } }));
  expect(text()).toContain("Linear did not answer the last check.");
});

it("shows a short page for apps without a guide, with the facts and a way back", () => {
  const { onBack } = mount("linear", undefined);
  expect(byId("integration-guide")).toBeNull();
  expect(host.querySelector('[data-testid="integration-prompts"]')).toBeNull();
  expect(text()).toContain("Projects and issue tracking");
  expect(text()).toContain("Sign in with Linear in your browser to connect it.");
  expect(byId("builtin-information")!.textContent).toContain("mcp.linear.app");
  expect(byId("builtin-information")!.textContent).toContain("Sign-in");
  expect(byId("builtin-information")!.textContent).not.toContain("Privacy policy");
  act(() => (host.querySelector('button[aria-label="Back"]') as HTMLButtonElement).click());
  expect(onBack).toHaveBeenCalledTimes(1);
});

it("lists example requests as text when no Mico can receive them and locks actions while busy", () => {
  mount("buffer", undefined, { busy: true, signingIn: true });
  const box = host.querySelector('[data-testid="integration-prompts"]')!;
  expect(box.querySelectorAll("button")).toHaveLength(0);
  expect(box.textContent).toContain("Draft three posts about this week's update and schedule them in Buffer.");
  expect(byId("builtin-detail-connect")!.disabled).toBe(true);
  expect(byId("builtin-detail-connect")!.textContent).toBe("Connecting…");
  expect(byId("builtin-mico-access")).toBeNull(); // The page itself has no Space data; its container supplies access.
});

it("links to MCP servers for Mico access only when that screen is available", () => {
  const onOpenMcp = vi.fn();
  mount("linear", undefined, { onOpenMcp });
  const link = [...host.querySelectorAll("button")].find(button => button.textContent === "Manage Mico access")!;
  act(() => link.click());
  expect(onOpenMcp).toHaveBeenCalledTimes(1);
  remount();
  mount("linear", undefined);
  expect(text()).not.toContain("Manage Mico access");
});

it("shows website, privacy and terms links for the apps that carry them", () => {
  mount("composio-connect", undefined);
  const info = byId("builtin-information")!;
  expect([...info.querySelectorAll("a")].map(link => [link.textContent, link.getAttribute("href"), link.getAttribute("rel")])).toEqual([
    ["composio.dev", "https://composio.dev", "noopener noreferrer"],
    ["composio.dev/privacy", "https://composio.dev/privacy", "noopener noreferrer"],
    ["composio.dev/terms", "https://composio.dev/terms", "noopener noreferrer"],
  ]);
  expect(info.textContent).toContain("Website");
  expect(info.textContent).toContain("Privacy policy");
  expect(info.textContent).toContain("Terms");
  expect(info.textContent).not.toContain("Version");
  remount();
  const typefully = app("typefully");
  mount("typefully", undefined);
  expect([...byId("builtin-information")!.querySelectorAll("a")].map(link => link.getAttribute("href"))).toEqual([typefully.website, typefully.privacyUrl, typefully.termsUrl]);
});

it("shows a version when the catalog carries one", () => {
  const original = app("buffer").version;
  app("buffer").version = "1.4.0";
  try { mount("buffer", undefined); expect(byId("builtin-information")!.textContent).toContain("Version1.4.0"); }
  finally { if (original === undefined) delete app("buffer").version; else app("buffer").version = original; }
});

it("lists every account with its own state and actions, and adds another", () => {
  const second = server("composio-connect", { id: "srv-two", slug: "app-composio-connect-2", name: "Work", oauthStatus: "reconnect", createdAt: "2026-02-01T00:00:00Z" });
  const first = server("composio-connect", { oauthStatus: "connected" });
  const { onAddAccount, onReconnect, onDisconnectAll } = mount("composio-connect", [first, second]);
  expect(host.querySelectorAll('[data-testid^="builtin-account-srv"]')).toHaveLength(2);
  expect(byId("builtin-account-name-srv-two")!.textContent).toBe("Work");
  expect(byId("builtin-account-srv-two")!.textContent).toContain("Your sign-in with Composio has expired.");
  expect(byId("builtin-account-srv-composio-connect")!.textContent).toContain("Signed in with Composio.");
  expect(byId("builtin-status")!.textContent).toBe("Connected"); // A working account decides the page's state.
  act(() => byId("builtin-reconnect-srv-two")!.click());
  expect(onReconnect).toHaveBeenCalledWith(expect.objectContaining({ id: "srv-two" }));
  act(() => byId("builtin-add-account")!.click());
  expect(onAddAccount).toHaveBeenCalledTimes(1);
  // With several accounts a section removes them all, after a confirmation.
  act(() => byId("builtin-disconnect-all")!.click());
  expect(onDisconnectAll).not.toHaveBeenCalled();
  act(() => byId("builtin-disconnect-all-confirm")!.click());
  expect(onDisconnectAll).toHaveBeenCalledTimes(1);
});

it("hides the add action at the account limit and while busy", () => {
  const many = ["a", "b", "c", "d", "e"].map(id => server("linear", { id: `srv-${id}`, slug: `app-linear-${id}`, name: `Linear ${id}`, oauthStatus: "connected" }));
  mount("linear", many);
  expect(byId("builtin-add-account")).toBeNull();
  remount();
  mount("linear", many.slice(0, 1), { busy: true });
  expect(byId("builtin-add-account")!.disabled).toBe(true);
  expect(byId("builtin-reconnect-srv-a")!.disabled).toBe(true);
});

it("keeps the account name ready to type after a touch opens its inline editor", () => {
  const { onRename } = mount("linear", server("linear", { oauthStatus: "connected" }));
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const dispose = installFocusInput();
  try {
    const rename = byId("builtin-rename-srv-linear")!;
    act(() => {
      rename.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      rename.click();
    });
    const input = host.querySelector("input");
    expect(input).not.toBeNull();
    expect(document.activeElement === input).toBe(true);
    expect(onRename).not.toHaveBeenCalled();
  } finally {
    dispose();
    vi.unstubAllGlobals();
  }
});

it("renames an account from its row and keeps the page otherwise unchanged", () => {
  const { onRename } = mount("linear", server("linear", { oauthStatus: "connected" }));
  act(() => byId("builtin-rename-srv-linear")!.click());
  const input = host.querySelector("input") as HTMLInputElement;
  expect(input.value).toBe("Linear");
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => { setValue.call(input, "  Personal  "); input.dispatchEvent(new Event("input", { bubbles: true })); });
  act(() => byId("builtin-rename-save-srv-linear")!.click());
  expect(onRename).toHaveBeenCalledWith(expect.objectContaining({ id: "srv-linear" }), "Personal");
  expect(host.querySelector("input")).toBeNull();
});

it("does not rename when the label is empty or unchanged", () => {
  const { onRename } = mount("linear", server("linear", { oauthStatus: "connected" }));
  act(() => byId("builtin-rename-srv-linear")!.click());
  expect(byId("builtin-rename-save-srv-linear")!.disabled).toBe(false); // Unchanged text is allowed to close the editor…
  act(() => byId("builtin-rename-save-srv-linear")!.click());
  expect(onRename).not.toHaveBeenCalled(); // …without calling the server.
});

function access(overrides: Partial<MicoAccessModel> = {}): MicoAccessModel {
  const allowed = new Set(["bot-1:srv-composio-connect"]);
  return {
    micos: [{ id: "bot-1", name: "Ada" }, { id: "bot-2", name: "Bruno" }],
    accessFor: (botId, serverId) => allowed.has(`${botId}:${serverId}`) ? "full" : "none",
    isShared: () => false, setShared: vi.fn(),
    ready: true, error: null, busyKey: null, setAllowed: vi.fn(), ...overrides,
  };
}
const switchOf = (botId: string, serverId: string) => host.querySelector(`[data-testid="mico-access-switch-${botId}-${serverId}"]`) as HTMLElement;
const isDisabled = (element: HTMLElement) => element.hasAttribute("disabled") || element.getAttribute("aria-disabled") === "true" || element.hasAttribute("data-disabled");

it("can change one Mico's access while sharing stays on", () => {
  const model = access();
  mount("composio-connect", server("composio-connect", { oauthStatus: "connected" }), { access: model });
  const all = host.querySelector('[data-testid="mico-access-all-srv-composio-connect"]') as HTMLElement;
  act(() => all.click());
  expect(model.setShared).toHaveBeenCalledWith("srv-composio-connect", true);
  remount();
  const shared = access({ isShared: () => true, accessFor: botId => botId === "bot-2" ? "full" : "none" });
  mount("composio-connect", server("composio-connect", { oauthStatus: "connected", allMicos: true }), { access: shared });
  expect(byId("mico-access-all-srv-composio-connect")!.getAttribute("aria-checked")).toBe("true");
  expect(isDisabled(switchOf("bot-2", "srv-composio-connect"))).toBe(false);
  expect(switchOf("bot-2", "srv-composio-connect").getAttribute("aria-checked")).toBe("true");
  expect(switchOf("bot-1", "srv-composio-connect").getAttribute("aria-checked")).toBe("false");
  act(() => switchOf("bot-2", "srv-composio-connect").click());
  expect(shared.setAllowed).toHaveBeenCalledWith("bot-2", "srv-composio-connect", false);
  act(() => switchOf("bot-1", "srv-composio-connect").click());
  expect(shared.setAllowed).toHaveBeenLastCalledWith("bot-1", "srv-composio-connect", true);
  expect(shared.setShared).not.toHaveBeenCalled();
});

it("lets the owner revoke a limited grant", () => {
  const model = access({ isShared: () => true, accessFor: () => "limited" });
  mount("linear", server("linear", { oauthStatus: "connected", allMicos: true }), { access: model });
  const limited = switchOf("bot-1", "srv-linear");
  expect(limited.getAttribute("aria-checked")).toBe("true");
  expect(limited.getAttribute("aria-label")).toContain("Selected tools only");
  expect(isDisabled(limited)).toBe(false);
  act(() => limited.click());
  expect(model.setAllowed).toHaveBeenCalledWith("bot-1", "srv-linear", false);
});

it("lists the Micos with their access and changes it one Mico at a time", () => {
  const model = access();
  mount("composio-connect", server("composio-connect", { oauthStatus: "connected" }), { access: model });
  const section = byId("builtin-mico-access")!;
  expect(section.textContent).toContain("Connecting Composio does not give any Mico access.");
  expect([...section.querySelectorAll("li")].map(row => row.textContent)).toEqual(["Ada", "Bruno"]);
  expect(switchOf("bot-1", "srv-composio-connect").getAttribute("aria-checked")).toBe("true");
  expect(switchOf("bot-2", "srv-composio-connect").getAttribute("aria-checked")).toBe("false");
  expect(switchOf("bot-2", "srv-composio-connect").getAttribute("aria-label")).toBe("Bruno can use Composio");
  act(() => switchOf("bot-2", "srv-composio-connect").click());
  expect(model.setAllowed).toHaveBeenCalledWith("bot-2", "srv-composio-connect", true);
  act(() => switchOf("bot-1", "srv-composio-connect").click());
  expect(model.setAllowed).toHaveBeenLastCalledWith("bot-1", "srv-composio-connect", false);
});

it("gives each Mico one switch per account when there are several", () => {
  const second = server("composio-connect", { id: "srv-two", slug: "app-composio-connect-2", name: "Work", oauthStatus: "connected" });
  const model = access();
  mount("composio-connect", [server("composio-connect", { oauthStatus: "connected" }), second], { access: model });
  expect(switchOf("bot-1", "srv-two").getAttribute("aria-label")).toBe("Ada can use Work");
  expect(switchOf("bot-1", "srv-two").getAttribute("aria-checked")).toBe("false");
  act(() => switchOf("bot-1", "srv-two").click());
  expect(model.setAllowed).toHaveBeenCalledWith("bot-1", "srv-two", true);
});

it("locks the switches until everything is read and while one change is saved, and shows errors", () => {
  mount("linear", server("linear", { oauthStatus: "connected" }), { access: access({ ready: false }) });
  expect(isDisabled(switchOf("bot-1", "srv-linear"))).toBe(true);
  remount();
  mount("linear", server("linear", { oauthStatus: "connected" }), { access: access({ busyKey: "bot-2:srv-linear" }) });
  expect(isDisabled(switchOf("bot-1", "srv-linear"))).toBe(true);
  remount();
  mount("linear", server("linear", { oauthStatus: "connected" }), { access: access({ error: "Could not update agent access" }) });
  expect(byId("builtin-mico-access")!.querySelector('[role="alert"]')!.textContent).toBe("Could not update agent access");
  expect(isDisabled(switchOf("bot-1", "srv-linear"))).toBe(false);
});

it("asks to connect before offering access, and says so when there are no Micos", () => {
  mount("linear", undefined, { access: access() });
  expect(byId("builtin-mico-access")!.textContent).toContain("Connect Linear to choose which Micos may use it.");
  expect(host.querySelectorAll('[role="switch"]')).toHaveLength(0);
  remount();
  mount("linear", server("linear", { oauthStatus: "connected" }), { access: access({ micos: [] }) });
  expect(byId("builtin-mico-access")!.textContent).toContain("You have no Micos yet.");
});

it("does not let a switched-off account be given to a Mico", () => {
  mount("linear", server("linear", { oauthStatus: "connected", enabled: false }), { access: access() });
  expect(isDisabled(switchOf("bot-1", "srv-linear"))).toBe(true);
});
