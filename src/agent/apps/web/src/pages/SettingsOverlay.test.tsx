// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children?: ReactNode }) => children,
  useLingui: () => ({
    t: (strings: TemplateStringsArray) => strings.join(""),
    i18n: { locale: "en" },
  }),
}));

const delayedDialog = vi.hoisted(() => ({ enabled: false }));
const developer = vi.hoisted(() => ({ enabled: true }));
vi.mock("../lib/developer-mode", () => ({ useDeveloperMode: () => [developer.enabled, vi.fn()] }));

vi.mock("@mycellios/ui-web", () => ({
  BotAvatar: () => <span aria-hidden="true" />,
  Label: ({ children, htmlFor, ...props }: React.ComponentProps<"label">) => (
    <label htmlFor={htmlFor} {...props}>{children}</label>
  ),
  Switch: ({ checked, onCheckedChange, ...props }: React.ComponentProps<"button"> & { checked: boolean; onCheckedChange: (value: boolean) => void }) => <button {...props} role="switch" aria-checked={checked} onClick={() => onCheckedChange(!checked)} />,
  Button: ({ children, ...props }: React.ComponentProps<"button">) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  Dialog: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  AlertDialog: ({ children, open }: { children?: ReactNode; open?: boolean }) =>
    open ? <div role="alertdialog">{children}</div> : null,
  AlertDialogContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  AlertDialogHeader: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  AlertDialogTitle: ({ children }: { children?: ReactNode }) => <h3>{children}</h3>,
  AlertDialogDescription: ({ children }: { children?: ReactNode }) => <p>{children}</p>,
  AlertDialogFooter: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  AlertDialogCancel: ({ children }: { children?: ReactNode }) => (
    <button type="button">{children}</button>
  ),
  AlertDialogAction: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
  Input: (props: React.ComponentProps<"input">) => <input {...props} />,
  DialogClose: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DialogContent: ({
    children,
    showCloseButton: _showCloseButton,
    initialFocus: _initialFocus,
    ...props
  }: { children?: ReactNode; showCloseButton?: boolean; initialFocus?: unknown } & Omit<
    React.ComponentProps<"div">,
    "children"
  >) => {
    const [mounted, setMounted] = useState(!delayedDialog.enabled);
    useEffect(() => setMounted(true), []);
    return mounted ? <div {...props}>{children}</div> : null;
  },
  DialogTitle: (props: React.ComponentProps<"h2">) => <h2 {...props} />,
  OptionSelect: () => null,
}));

vi.mock("./AccountSettingsOverlay", () => ({
  ComputerSettingsPanel: () => null,
  AppearanceSettingsPanel: () => <div data-testid="appearance-panel" />,
  GeneralSettingsPanels: ({ mode }: { mode: string }) => mode === "general" ? (
    <div className="rk-general-settings">
      <h2>Private name</h2>
      <section data-slot="settings-group"><h3>Preferences</h3><input /></section>
      <section data-slot="settings-group" hidden><h3>Hidden</h3></section>
      <section data-slot="settings-section"><h3>Advanced</h3></section>
    </div>
  ) : null,
  UpdatesSettingsPanel: () => null,
  UsageSettingsPanel: () => <div data-testid="profile-usage-panel" />,
}));
// The PC list has its own component test.
vi.mock("../components/PcDevices", () => ({ PcDevices: () => null }));
// The Mico policy RPC has its own scoped component tests; this suite tests navigation.
vi.mock("./settings/MicoBehaviorSettings", () => ({
  MicoBehaviorSettings: ({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) => (
    <textarea data-testid="mico-draft" onChange={event => onDirtyChange(Boolean(event.target.value))} />
  ),
}));
vi.mock("./RunLogsSettingsPanel", () => ({
  RunLogsSettingsPanel: () => <p>Execution log panel</p>,
}));
const updaterStatus = vi.hoisted(() => vi.fn(async (): Promise<unknown> => ({ installKind: "compose" })));
vi.mock("../lib/rpc", () => {
  const client = {
    mcp: { servers: { list: async () => [] } },
    spaceSettings: { overrides: async () => [] },
    updater: { status: updaterStatus },
  };
  return { rpc: client, createSpaceRpc: () => client, rpcForSpace: () => client, selectedSpaceId: () => null };
});
vi.mock("./settings/ApiKeysSettings", () => ({ ApiKeysSettingsPanel: () => <p>Account keys panel</p> }));
vi.mock("./BillingSettingsPanel", () => ({ BillingSettingsPanel: () => null }));
vi.mock("./SkillLibrarySettings", () => ({ SkillLibrarySettings: () => null }));
vi.mock("./MemorySettingsOverlay", () => ({
  MemorySettingsOverlay: ({ config }: { config: { provider: string } | null }) => (
    <p data-testid="memory-panel">{config?.provider}</p>
  ),
}));
vi.mock("./SpaceExportSection", () => ({
  SpaceExportSection: ({ spaceId }: { spaceId: string }) => <p data-testid="space-export">{spaceId}</p>,
}));
vi.mock("./shell/archived-chats", () => ({
  ArchivedChats: ({ bots, groups }: { bots: unknown[]; groups: unknown[] }) => (
    <p data-testid="archived-chats">{bots.length + groups.length}</p>
  ),
}));
const { scopes, recordScope } = vi.hoisted(() => {
  const scopes: string[] = [];
  return {
    scopes,
    recordScope:
      (name: string) =>
      ({ scope }: { scope: string }) => {
        scopes.push(`${name}:${scope}`);
        return null;
      },
  };
});
vi.mock("./ModelSettingsOverlay", () => ({ ModelSettingsOverlay: recordScope("models") }));
vi.mock("./VoiceSettingsOverlay", () => ({ VoiceSettingsOverlay: recordScope("voice") }));
vi.mock("../components/ApprovalRulesSettings", () => ({
  ApprovalRulesSettings: recordScope("confirmations"),
}));
vi.mock("../components/ComputersUnavailableHint", () => ({
  computersAreUnavailable: () => false,
}));

import { SettingsOverlay } from "./SettingsOverlay";

it("hides developer navigation and a direct logs URL until enabled", async () => {
  developer.enabled = false;
  const view = await render({ section: "logs" });
  try {
    expect(view.container.querySelector('[data-testid="settings-nav-logs"]')).toBeNull();
    expect(view.container.textContent).not.toContain("Execution log panel");
    expect(
      view.container
        .querySelector('[data-testid="user-settings"]')
        ?.getAttribute("data-settings-section"),
    ).toBe("general");
    developer.enabled = true;
    await view.rerender({ section: "logs" });
    expect(view.container.textContent).toContain("Execution log panel");
    developer.enabled = false;
    await view.rerender({ section: "logs" });
    expect(view.container.textContent).not.toContain("Execution log panel");
  } finally {
    developer.enabled = true;
    await view.cleanup();
  }
});

it("keeps the macOS window buttons clear of the title and lets the header move the window", async () => {
  const host = window as unknown as { mycelliosDesktop?: { platform: string } };
  host.mycelliosDesktop = { platform: "darwin" };
  const view = await render({ section: "general" });
  try {
    const panel = view.container.querySelector('[data-testid="user-settings"]');
    expect(panel?.getAttribute("data-window-buttons")).toBe("darwin");
    expect(view.container.querySelector(".rk-settings-title")?.classList.contains("app-drag")).toBe(true);
    expect(view.container.querySelector('[data-testid="settings-header"]')?.classList.contains("app-drag")).toBe(true);
  } finally {
    delete host.mycelliosDesktop;
    await view.cleanup();
  }
  const web = await render({ section: "general" });
  try {
    expect(web.container.querySelector('[data-testid="user-settings"]')?.hasAttribute("data-window-buttons")).toBe(false);
    expect(web.container.querySelector('[data-testid="settings-header"]')?.classList.contains("app-drag")).toBe(false);
  } finally {
    await web.cleanup();
  }
});

it("reveals the active section after the settings portal mounts", async () => {
  delayedDialog.enabled = true;
  const reveal = vi.fn();
  const previousReveal = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
  Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: reveal });
  const scrollWidth = vi.spyOn(Element.prototype, "scrollWidth", "get").mockReturnValue(1000);
  const clientWidth = vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(300);
  let view: Awaited<ReturnType<typeof render>> | undefined;
  try {
    view = await render({ section: "logs" });
    expect(reveal).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
    expect(reveal.mock.contexts).toContain(
      view.container.querySelector('[data-testid="settings-nav-logs"]'),
    );
  } finally {
    await view?.cleanup();
    delayedDialog.enabled = false;
    scrollWidth.mockRestore();
    clientWidth.mockRestore();
    if (previousReveal) Object.defineProperty(Element.prototype, "scrollIntoView", previousReveal);
    else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});

async function render(props: Partial<React.ComponentProps<typeof SettingsOverlay>>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rerender = async (next: Partial<React.ComponentProps<typeof SettingsOverlay>>) => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <SettingsOverlay
            name="Jamie"
            onUsageOpen={() => undefined}
            timezone={null}
            onTimezoneChange={async () => undefined}
            memoryConfig={null}
            onMemoryConfigChange={() => undefined}
            onClose={() => undefined}
            section="general"
            onSectionChange={() => undefined}
            {...next}
          />
        </QueryClientProvider>,
      );
    });
  };
  await rerender(props);
  return {
    container,
    rerender,
    cleanup: async () => {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    },
  };
}

const navIds = (container: HTMLElement) =>
  [...container.querySelectorAll('[data-testid^="settings-nav-"]')].map((item) =>
    item.getAttribute("data-testid")!.slice("settings-nav-".length),
  );
const shownSection = (container: HTMLElement) =>
  container.querySelector('[data-testid="user-settings"]')?.getAttribute("data-settings-section");
const archived = {
  bots: [{ id: "old", name: "Old Mico" }], groups: [],
  restoreBot: vi.fn(), restoreGroup: vi.fn(), deleteBot: vi.fn(), deleteGroup: vi.fn(),
} as unknown as NonNullable<React.ComponentProps<typeof SettingsOverlay>["archived"]>;

it("shows one set of account settings, with memory and connections and nothing about projects", async () => {
  const { container, rerender, cleanup } = await render({
    archived, currentSpaceId: "home", memoryConfig: { provider: "mem0" } as never, section: "memory",
  });
  try {
    expect(container.querySelector('[data-testid="memory-panel"]')?.textContent).toBe("mem0");
    const nav = navIds(container);
    expect(nav).toEqual(expect.arrayContaining(["general", "appearance", "memory", "space-mcp", "models", "voice", "confirmations"]));
    expect(nav.filter((id) => /^space/.test(id))).toEqual(["space-mcp"]);
    expect(nav.slice(nav.indexOf("profile"), nav.indexOf("billing"))).toEqual(["profile", "archived-chats"]);
    await rerender({ archived, currentSpaceId: "home", section: "general" });
    expect(navIds(container)).toEqual(nav);
    expect(container.textContent).not.toMatch(/project/i);
  } finally {
    await cleanup();
  }
});

it("keeps archived chats and the account export out of a guest's settings", async () => {
  const { container, rerender, cleanup } = await render({ archived, currentSpaceId: "home", section: "archived-chats" });
  try {
    expect(container.querySelector('[data-testid="archived-chats"]')?.textContent).toBe("1");
    await rerender({ archived, currentSpaceId: "home", section: "profile" });
    expect(container.querySelector('[data-testid="space-export"]')?.textContent).toBe("home");
    await rerender({ currentSpaceId: "home", section: "profile" });
    expect(container.querySelector('[data-testid="space-export"]')).toBeNull();
    await rerender({ currentSpaceId: "home", section: "archived-chats" });
    expect(navIds(container)).not.toContain("archived-chats");
    expect(shownSection(container)).toBe("general");
  } finally {
    await cleanup();
  }
});

it("reports a section picked in the nav so the shell can keep it in the URL", async () => {
  const onSectionChange = vi.fn();
  const { container, cleanup } = await render({ onSectionChange });
  try {
    expect(container.querySelector('[data-testid="settings-nav-usage"]')).toBeNull();
    const profile = container.querySelector<HTMLButtonElement>('[data-testid="settings-nav-profile"]');
    if (!profile) throw new Error("Missing Profile nav item");
    await act(async () => profile.click());
    expect(onSectionChange).toHaveBeenCalledWith("profile");
  } finally {
    await cleanup();
  }
});

it("lists chat apps in the settings nav and opens the messaging panel from it", async () => {
  const onOpenMessaging = vi.fn();
  const onSectionChange = vi.fn();
  const hidden = await render({ onOpenMessaging });
  try {
    expect(hidden.container.querySelector('[data-testid="settings-nav-chat-apps"]')).toBeNull();
  } finally {
    await hidden.cleanup();
  }
  const { container, cleanup } = await render({ messagingEnabled: true, onOpenMessaging, onSectionChange });
  try {
    const chatApps = container.querySelector<HTMLButtonElement>('[data-testid="settings-nav-chat-apps"]');
    if (!chatApps) throw new Error("Missing Chat apps nav item");
    await act(async () => chatApps.click());
    expect(onOpenMessaging).toHaveBeenCalledTimes(1);
    expect(onSectionChange).not.toHaveBeenCalled();
  } finally {
    await cleanup();
  }
});

it("retains the active General form when resizing from two panes to one", async () => {
  const { container, cleanup } = await render({});
  try {
    const view = container.querySelector("[data-mobile-view]")!;
    expect(view.getAttribute("data-mobile-view")).toBe("list");
    const field = container.querySelector<HTMLInputElement>(".rk-general-settings input")!;
    await act(async () => field.focus());
    expect(view.getAttribute("data-mobile-view")).toBe("section");
    expect(document.activeElement).toBe(field);
  } finally { await cleanup(); }
});

it("opens phones on the section list, then shows one section with a way back", async () => {
  const view = () => document.querySelector('[data-testid="user-settings"] [data-mobile-view]');
  const front = await render({});
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  try {
    expect(view()?.getAttribute("data-mobile-view")).toBe("list");
    const models = document.querySelector<HTMLButtonElement>('[data-testid="settings-nav-models"]');
    await act(async () => models?.click());
    expect(view()?.getAttribute("data-mobile-view")).toBe("section");
    expect(document.activeElement).toBe(front.container.querySelector('[data-testid="settings-header"] h2'));
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="settings-header"] button[aria-label="Back"]')?.click());
    expect(view()?.getAttribute("data-mobile-view")).toBe("list");
    expect(document.activeElement).toBe(models);
  } finally {
    await front.cleanup();
  }
  // A link to a section opens that section directly.
  const linked = await render({ section: "models" });
  try {
    expect(view()?.getAttribute("data-mobile-view")).toBe("section");
  } finally {
    await linked.cleanup();
  }
});

it("shows usage directly inside Profile and preserves old Usage links without a disclosure",async()=>{
  const {container,rerender,cleanup}=await render({section:"profile"});
  try {
    expect(container.querySelector('[data-testid="profile-usage-panel"]')).not.toBeNull();
    expect([...container.querySelectorAll<HTMLButtonElement>('button')].some(button=>button.textContent?.includes("Usage and costs"))).toBe(false);
    expect(container.querySelector('[data-testid="profile-usage-panel"]')).not.toBeNull();
    await rerender({section:"usage"});
    expect(container.querySelector('[data-testid="settings-nav-usage"]')).toBeNull();
    expect(container.querySelector('[data-testid="settings-nav-profile"]')?.getAttribute("aria-current")).toBe("page");
    expect(container.querySelector('[data-testid="profile-usage-panel"]')).not.toBeNull();
  } finally {await cleanup();}
});

it("keeps a linked billing section visible before payments are enabled", async () => {
  const { container, rerender, cleanup } = await render({
    section: "billing",
    billingEnabled: false,
  });
  const shown = () =>
    container.querySelector("[data-settings-section]")?.getAttribute("data-settings-section");
  try {
    expect(shown()).toBe("billing");
    await rerender({ section: "billing", billingEnabled: true });
    expect(shown()).toBe("billing");
  } finally {
    await cleanup();
  }
});

it("edits the account's models, voice, and confirmations", async () => {
  scopes.length = 0;
  const { container, rerender, cleanup } = await render({ section: "models" });
  try {
    for (const section of ["models", "voice", "confirmations"] as const) {
      await rerender({ section });
      expect(shownSection(container)).toBe(section);
    }
    expect(new Set(scopes)).toEqual(
      new Set(["models:account", "voice:account", "confirmations:account"]),
    );
  } finally {
    await cleanup();
  }
});

const updatesNav = (container: HTMLElement) =>
  container.querySelector('[data-testid="settings-nav-updates"]');

it("offers client updates in web without requesting server deployment authority", async () => {
  const { container, cleanup } = await render({});
  try {
    expect(updatesNav(container)).not.toBeNull();
    expect(updaterStatus).not.toHaveBeenCalled();
  } finally {
    await cleanup();
  }
});

it("shows Updates in the desktop app", async () => {
  vi.stubGlobal("mycelliosDesktop", { update: {} });
  const { container, cleanup } = await render({});
  try {
    expect(updatesNav(container)).not.toBeNull();
  } finally {
    await cleanup();
  }
});

it("shows secondary settings directly without a More settings fold", async () => {
  const onSectionChange = vi.fn(); const view = await render({ section: "general", onSectionChange });
  try {
    expect([...view.container.querySelectorAll("button")].some(button => button.textContent?.includes("More settings"))).toBe(false);
    expect(view.container.querySelector('[data-testid="settings-nav-models"]')).not.toBeNull();
    await act(async () => view.container.querySelector<HTMLButtonElement>('[data-testid="settings-nav-models"]')!.click());
    expect(onSectionChange).toHaveBeenCalledWith("models");
  } finally { await view.cleanup(); }
});

it("opens model connections from Micos without leaving the settings flow", async () => {
  const onSectionChange = vi.fn(); const view = await render({ section: "agents", onSectionChange });
  try {
    const row = [...view.container.querySelectorAll(".rk-settings-row")].find(row => row.textContent?.includes("Models and connections"))!;
    await act(async () => row.querySelector<HTMLButtonElement>("button")!.click());
    expect(onSectionChange).toHaveBeenCalledWith("models");
  } finally { await view.cleanup(); }
});

it("starts talking before opening either advanced voice section", async () => {
  const onOpenVoice = vi.fn();
  const { container, cleanup } = await render({ section: "voice", onOpenVoice });
  try {
    const buttons = Array.from(container.querySelectorAll("button"));
    const start = buttons.find(button => button.textContent === "Start talking");
    const advanced = buttons.find(button => button.textContent === "Advanced settings");
    const services = buttons.find(button => button.textContent === "Connected voice services");
    expect(start).toBeDefined();
    for (const button of [advanced, services]) {
      expect(button?.getAttribute("aria-expanded")).toBe("false");
      expect(buttons.indexOf(start!)).toBeLessThan(buttons.indexOf(button!));
    }
    await act(async () => start!.click());
    expect(onOpenVoice).toHaveBeenCalledOnce();
  } finally {
    await cleanup();
  }
});

it("opens the profile from the signed-in account at the foot of the rail", async () => {
  const { container, cleanup } = await render({ email: "jamie@example.test" });
  try {
    const shortcut = container.querySelector<HTMLButtonElement>('[data-testid="settings-profile-shortcut"]')!;
    expect(shortcut.textContent).toContain("jamie@example.test");
    await act(async () => shortcut.click());
    expect(shownSection(container)).toBe("profile");
  } finally {
    await cleanup();
  }
});

it("opens API keys from General directly", async () => {
  const onSectionChange = vi.fn();
  const view = await render({ section: "general", onSectionChange });
  try {
    const button = [...view.container.querySelectorAll<HTMLButtonElement>(".rk-settings-shortcuts button")]
      .find((item) => item.textContent?.includes("API keys"));
    await act(async () => button!.click());
    expect(onSectionChange).toHaveBeenCalledWith("api-keys");
    expect(view.container.textContent).toContain("Account keys panel");
  } finally { await view.cleanup(); }
});

it("groups authorized destinations and navigates filtered results with the keyboard", async () => {
  const { container, cleanup } = await render({});
  const search = container.querySelector<HTMLInputElement>('[data-testid="settings-search"]')!;
  const key = async (key: string) => {
    await act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
  };
  const filter = async (value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, value);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  try {
    expect([...container.querySelectorAll("[data-settings-group] h3")].map(node => node.textContent))
      .toEqual(["Preferences", "Micos and tools", "Account", "API", "This computer"]);
    const appearance = container.querySelector('[data-testid="settings-nav-appearance"]')!;
    const general = container.querySelector('[data-testid="settings-nav-general"]')!;
    expect(general.textContent).toContain("Language · Send shortcut");
    expect(appearance.textContent).toContain("Theme · Interface size");
    expect(appearance.getAttribute("aria-label")).toBe("Appearance");
    search.focus();
    await filter("Chat background");
    expect(appearance.textContent).toContain("Chat background");
    expect(appearance.textContent).not.toContain("Interface size");
    expect(appearance.querySelector("[id]")?.id).toBe(appearance.getAttribute("aria-describedby"));
    expect(navIds(container)).toEqual(["appearance"]);
    await key("Enter");
    expect(shownSection(container)).toBe("appearance");
    expect(container.querySelector('[data-testid="appearance-panel"]')).not.toBeNull();
    expect(container.querySelector(".rk-settings-intro")?.textContent).toBeTruthy();
    await filter("Instructions for all Micos");
    expect(navIds(container)).toEqual(["agents"]);
    await filter("proactividad");
    expect(navIds(container)).toEqual(["proactivity"]);
    await filter("API");
    expect(container.querySelectorAll("[data-settings-group=api] mark")).toHaveLength(3);
    expect(navIds(container)[0]).toBe("api-keys");
    await key("ArrowDown");
    expect(document.activeElement).toBe(container.querySelector(".rk-settings-nav-item"));
    await key("ArrowUp");
    expect(document.activeElement).toBe(search);
    await key("ArrowUp");
    expect(document.activeElement).toBe([...container.querySelectorAll(".rk-settings-nav-item")].at(-1));
    await key("Escape");
    expect(document.activeElement).toBe(search);
    expect(search.value).toBe("");
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    await filter("API keys");
    const page = container.querySelector<HTMLElement>('[data-testid="settings-scroll"]')!;
    page.scrollTop = 250;
    await key("Enter");
    expect(shownSection(container)).toBe("api-keys");
    expect(page.scrollTop).toBe(0);
    const back = container.querySelector<HTMLButtonElement>('[data-testid="settings-header"] button[aria-label="Back"]')!;
    await act(async () => back.click());
    expect(document.activeElement).toBe(container.querySelector('[data-testid="settings-nav-api-keys"]'));
    expect(search.value).toBe("API keys");
  } finally {
    await cleanup();
  }
});

it("jumps to a visible settings heading without navigating or replacing a draft", async () => {
  const onSectionChange = vi.fn();
  const view = await render({ section: "general", onSectionChange });
  try {
    const page = view.container.querySelector<HTMLElement>('[data-testid="settings-scroll"]')!;
    const panel = page.querySelector<HTMLElement>(".rk-general-settings")!;
    const draft = panel.querySelector("input")!;
    draft.value = "unsaved";
    const target = panel.querySelector<HTMLElement>('[data-slot="settings-section"] h3')!;
    target.scrollIntoView = vi.fn();
    const trigger = view.container.querySelector<HTMLButtonElement>('[data-testid="settings-jump"]')!;
    trigger.focus();
    await act(async () => trigger.click());
    const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.map(item => item.textContent)).toEqual(["Preferences", "Advanced"]);
    await act(async () => items[1]!.click());
    expect(target.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    expect(document.activeElement).toBe(target);
    expect(page.contains(draft)).toBe(true);
    expect(draft.value).toBe("unsaved");
    expect(onSectionChange).not.toHaveBeenCalled();
  } finally { await view.cleanup(); }
});

it("drops a confirmed draft when Back hides the phone detail pane and the same section reopens", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const { container, cleanup } = await render({ section: "general" });
  const openMicos = () => act(async () => container.querySelector<HTMLButtonElement>('[data-testid="settings-nav-agents"]')!.click());
  const draft = () => container.querySelector<HTMLTextAreaElement>('[data-testid="mico-draft"]')!;
  try {
    await openMicos();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(draft(), "Unsaved");
      draft().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="settings-header"] button[aria-label="Back"]')!.click());
    expect(draft().value).toBe("Unsaved");
    const discard = [...container.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')]
      .find(button => button.textContent === "Discard changes")!;
    await act(async () => discard.click());
    await openMicos();
    expect(draft().value).toBe("");
  } finally { await cleanup(); }
});
