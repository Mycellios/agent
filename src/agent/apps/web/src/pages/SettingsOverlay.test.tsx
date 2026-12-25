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
  Label: (props: React.ComponentProps<"label">) => <label {...props} />,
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
  OptionSelect: ({
    options,
    value,
    onValueChange,
    "data-testid": testId,
  }: {
    options: readonly { value: string; label: string }[];
    value: string;
    onValueChange: (value: string) => void;
    "data-testid"?: string;
  }) => (
    <div>
      <button type="button" data-testid={testId}>
        {options.find((option) => option.value === value)?.label}
      </button>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="option"
          aria-selected={option.value === value}
          onClick={() => onValueChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  ),
}));

vi.mock("./AccountSettingsOverlay", () => ({
  ComputerSettingsPanel: () => null,
  GeneralSettingsPanels: () => null,
  UpdatesSettingsPanel: () => null,
  UsageSettingsPanel: () => <div data-testid="profile-usage-panel" />,
}));
// The PC list has its own component test.
vi.mock("../components/PcDevices", () => ({ PcDevices: () => null }));
// The Mico policy RPC has its own scoped component tests; this suite tests navigation.
vi.mock("./settings/MicoBehaviorSettings", () => ({ MicoBehaviorSettings: () => null }));
vi.mock("./RunLogsSettingsPanel", () => ({
  RunLogsSettingsPanel: () => <p>Execution log panel</p>,
}));
const { memoryConfigs, memoryConfigChange, providerConfig, updaterStatus } = vi.hoisted(() => ({
  memoryConfigs: [] as unknown[],
  memoryConfigChange: { current: (_config: unknown) => {} },
  providerConfig: vi.fn(async (_spaceId: string): Promise<unknown> => null),
  updaterStatus: vi.fn(async (): Promise<unknown> => ({ installKind: "compose" })),
}));
const spaceBots = vi.hoisted(() => vi.fn(async (_spaceId: string): Promise<unknown[]> => []));
vi.mock("../lib/rpc", () => ({
  rpc: { updater: { status: updaterStatus } },
  createSpaceRpc: () => ({
    mcp: { servers: { list: async () => [] } },
    memory: { providerConfig: () => providerConfig("") },
    bots: { list: () => spaceBots("") },
  }),
  selectedSpaceId: () => null,
  rpcForSpace: (spaceId: string) => ({
    mcp: { servers: { list: async () => [] } },
    memory: { providerConfig: () => providerConfig(spaceId) },
    bots: { list: () => spaceBots(spaceId) },
  }),
}));
vi.mock("./settings/ApiKeysSettings", () => ({ ApiKeysSettingsPanel: () => <p>Account keys panel</p> }));
vi.mock("./BillingSettingsPanel", () => ({ BillingSettingsPanel: () => null }));
vi.mock("./SkillLibrarySettings", () => ({ SkillLibrarySettings: () => null }));
vi.mock("./MemorySettingsOverlay", () => ({
  MemorySettingsOverlay: ({
    config,
    onConfigChange,
  }: {
    config: unknown;
    onConfigChange: (config: unknown) => void;
  }) => {
    memoryConfigs.push(config);
    memoryConfigChange.current = onConfigChange;
    return null;
  },
}));
vi.mock("./SharedChannelsPanel", () => ({ SharedChannelsPanel: () => <div data-testid="shared-channels-panel" /> }));
vi.mock("./SpaceMembersPanel", () => ({
  SpaceMembersPanel: ({ spaceName, onLeft }: { spaceName: string; onLeft?: () => void }) => (
    <button type="button" data-testid="space-members-panel" onClick={() => onLeft?.()}>
      {spaceName}
    </button>
  ),
}));
vi.mock("./SpaceSettingsPanel", () => ({
  SpaceSettingsPanel: ({
    space,
    onDelete,
  }: {
    space: { name: string };
    onDelete: () => Promise<void>;
  }) => (
    <button type="button" data-testid="space-settings" onClick={() => void onDelete()}>
      {space.name}
    </button>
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

it("opens execution logs from settings with the current space visible", async () => {
  const view = await render({ section: "logs", space: acme, spaces });
  try {
    expect(view.container.textContent).toContain("Execution log panel");
    expect(
      view.container
        .querySelector('[data-testid="settings-nav-logs"]')
        ?.getAttribute("aria-current"),
    ).toBe("page");
    expect(view.container.querySelector('[data-testid="settings-space"]')?.textContent).toContain(
      "Acme",
    );
  } finally {
    await view.cleanup();
  }
});

const acme = { id: "space-a", name: "Acme" };
const spaces = [acme, { id: "space-b", name: "Beta" }];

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

it("names the space a space-scoped section acts on and switches it in place", async () => {
  const onSpaceChange = vi.fn();
  const { container, cleanup } = await render({
    space: acme,
    spaces,
    onSpaceChange,
    section: "memory",
  });
  try {
    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="settings-space"]');
    if (!trigger) throw new Error("Missing space switcher");
    expect(trigger.textContent).toBe("Acme");

    await act(async () => trigger.click());
    const options = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(options.map((option) => option.textContent)).toEqual(["Acme", "Beta"]);

    await act(async () => options[1]?.click());

    await vi.waitFor(() => expect(onSpaceChange).toHaveBeenCalledWith("space-b"));
  } finally {
    await cleanup();
  }
});

it("opens the Space section for the space it acts on, with the space picker", async () => {
  const onDeleteSpace = vi.fn(async () => undefined);
  const { container, cleanup } = await render({
    space: { ...acme, canDelete: true },
    spaces,
    onSpaceChange: vi.fn(),
    onDeleteSpace,
    section: "space",
  });
  try {
    const nav = [...container.querySelectorAll('[data-testid^="settings-nav-"]')].map((item) =>
      item.getAttribute("data-testid"),
    );
    expect(nav).toEqual([
      "settings-nav-space",
      "settings-nav-memory",
      "settings-nav-space-mcp",
      "settings-nav-space-providers",
      "settings-nav-space-voice",
      "settings-nav-space-approvals",
    ]);
    expect(container.querySelector('[data-testid="settings-space"]')?.textContent).toBe("Acme");
    const panel = container.querySelector<HTMLButtonElement>('[data-testid="space-settings"]');
    expect(panel?.textContent).toBe("Acme");
    await act(async () => panel?.click());
    expect(onDeleteSpace).toHaveBeenCalledWith("space-a");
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
    vi.unstubAllGlobals();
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

it("shows the space name without a switcher when there is only one space", async () => {
  const { container, cleanup } = await render({
    space: acme,
    spaces: [acme],
    onSpaceChange: vi.fn(),
    section: "space",
  });
  try {
    expect(container.querySelector('p[data-testid="settings-space"]')?.textContent).toBe("Acme");
  } finally {
    await cleanup();
  }
});

it("shows no space picker on sections that are not per space", async () => {
  const { container, cleanup } = await render({
    space: acme,
    spaces,
    onSpaceChange: vi.fn(),
    section: "general",
  });
  try {
    expect(container.querySelector('[data-testid="settings-space"]')).toBeNull();
  } finally {
    await cleanup();
  }
});

it("edits the account's models, voice, and confirmations with no space picker", async () => {
  scopes.length = 0;
  const props = { space: acme, spaces, onSpaceChange: vi.fn() };
  const { container, rerender, cleanup } = await render({ ...props, section: "models" });
  try {
    for (const section of ["models", "voice", "confirmations"] as const) {
      await rerender({ ...props, section });
      expect(container.querySelector('[data-testid="settings-space"]')).toBeNull();
    }
    expect(new Set(scopes)).toEqual(
      new Set(["models:account", "voice:account", "confirmations:account"]),
    );
  } finally {
    await cleanup();
  }
});

it("never hands one space's memory config to another space's panel", async () => {
  const shared = { provider: "mem0", defaultMemoryScope: "shared" };
  providerConfig.mockImplementation(async (spaceId) => (spaceId === "space-b" ? shared : null));
  const gamma = { id: "space-c", name: "Gamma" };
  const props = {
    space: spaces[1],
    spaces: [...spaces, gamma],
    currentSpaceId: "space-a",
    onSpaceChange: vi.fn(),
    section: "memory" as const,
  };
  const { rerender, cleanup } = await render(props);
  try {
    await vi.waitFor(() => expect(memoryConfigs.at(-1)).toBe(shared));
    memoryConfigs.length = 0;
    // The parent answers onSpaceChange by passing the new space back in.
    await rerender({ ...props, space: gamma });
    await vi.waitFor(() => expect(memoryConfigs.at(-1)).toBeNull());
    expect(memoryConfigs).not.toContain(shared);
  } finally {
    await cleanup();
  }
});

it("withholds memory connection controls after a failed load and retries the edited space", async () => {
  memoryConfigs.length = 0;
  providerConfig.mockReset();
  providerConfig.mockRejectedValueOnce(new Error("Memory service unavailable"));
  let resolveRetry: (config: unknown) => void = () => undefined;
  providerConfig.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveRetry = resolve;
      }),
  );
  const onMemoryConfigChange = vi.fn();
  const { container, cleanup } = await render({
    space: spaces[1],
    currentSpaceId: "space-a",
    section: "memory",
    onMemoryConfigChange,
  });
  try {
    await vi.waitFor(() => expect(container.textContent).toContain("Memory service unavailable"));
    expect(memoryConfigs).not.toContain(null);
    const rendersBeforeRetry = memoryConfigs.length;
    const retry = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Retry",
    );
    expect(retry).toBeDefined();
    await act(async () => retry?.click());
    await vi.waitFor(() =>
      expect(container.textContent).not.toContain("Memory service unavailable"),
    );
    expect(memoryConfigs.length).toBeGreaterThan(rendersBeforeRetry);
    expect(memoryConfigs.at(-1)).toBeUndefined();
    expect(providerConfig.mock.calls.map(([spaceId]) => spaceId)).toEqual(["space-b", "space-b"]);
    const config = { provider: "mem0", defaultMemoryScope: "shared" };
    await act(async () => resolveRetry(config));
    await vi.waitFor(() => expect(memoryConfigs.at(-1)).toBe(config));
    expect(container.textContent).not.toContain("Retry");
    expect(onMemoryConfigChange).not.toHaveBeenCalled();
  } finally {
    await cleanup();
  }
});

it("keeps another space's saved memory config when an older read lands after it", async () => {
  memoryConfigs.length = 0;
  let resolveRead: (config: unknown) => void = () => undefined;
  providerConfig.mockReset().mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveRead = resolve;
      }),
  );
  const { cleanup } = await render({
    space: spaces[1],
    currentSpaceId: "space-a",
    section: "memory",
  });
  try {
    await vi.waitFor(() => expect(providerConfig).toHaveBeenCalledTimes(1));
    const saved = { provider: "mem0", defaultMemoryScope: "shared" };
    await act(async () => memoryConfigChange.current(saved));
    await vi.waitFor(() => expect(memoryConfigs.at(-1)).toBe(saved));
    await act(async () => resolveRead(null));
    // Query updates reach components on a timer; let any late write land.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(memoryConfigs.at(-1)).toBe(saved);
  } finally {
    await cleanup();
  }
});

const updatesNav = (container: HTMLElement) =>
  container.querySelector('[data-testid="settings-nav-updates"]');

it("loads the edited Space's Micos rather than showing an empty current-Space roster", async () => {
  spaceBots
    .mockReset()
    .mockResolvedValue([
      { id: "foreign-mico", spaceId: "space-b", name: "Other Space Mico", notifyOnFinish: true },
    ]);
  const view = await render({ space: spaces[1], currentSpaceId: "space-a", section: "agents" });
  try {
    await vi.waitFor(() => expect(view.container.textContent).toContain("Other Space Mico"));
    expect(spaceBots).toHaveBeenCalledWith("space-b");
    expect(view.container.textContent).not.toContain("No Micos here yet.");
  } finally {
    await view.cleanup();
  }
});

it("does not report an empty roster when another Space's Mico read fails, and retries that Space", async () => {
  spaceBots
    .mockReset()
    .mockRejectedValueOnce(new Error("Mico list unavailable"))
    .mockResolvedValue([
      { id: "retried-mico", spaceId: "space-b", name: "Recovered Mico", notifyOnFinish: true },
    ]);
  const view = await render({ space: spaces[1], currentSpaceId: "space-a", section: "agents" });
  try {
    await vi.waitFor(() => expect(view.container.querySelector('[role="alert"]')).not.toBeNull());
    expect(view.container.textContent).not.toContain("No Micos here yet.");
    const retry = [...view.container.querySelectorAll("button")].find(
      (button) => button.textContent === "Retry",
    );
    await act(async () => retry!.click());
    await vi.waitFor(() => expect(view.container.textContent).toContain("Recovered Mico"));
    expect(spaceBots.mock.calls.map(([id]) => id)).toEqual(["space-b", "space-b"]);
  } finally {
    await view.cleanup();
  }
});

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

const navIds = (container: HTMLElement) =>
  [...container.querySelectorAll("[data-testid^=\"settings-nav-\"]")].map((item) =>
    item.getAttribute("data-testid"),
  );

it("adds Channels and Members to a Space other than Personal only while the deployment enables them", async () => {
  const view = await render({ space: acme, spaces, section: "space", spaceMembersEnabled: true });
  try {
    expect(navIds(view.container).slice(0, 3)).toEqual([
      "settings-nav-space",
      "settings-nav-space-channels",
      "settings-nav-space-members",
    ]);
    await view.rerender({ space: { ...acme, isDefault: true }, spaces, section: "space-members", spaceMembersEnabled: true });
    expect(navIds(view.container)).not.toContain("settings-nav-space-members");
    expect(navIds(view.container)).not.toContain("settings-nav-space-channels");
    expect(view.container.querySelector("[data-testid=\"space-members-panel\"]")).toBeNull();
    await view.rerender({ space: acme, spaces, section: "space-members" });
    expect(navIds(view.container)).not.toContain("settings-nav-space-members");
    expect(navIds(view.container)).not.toContain("settings-nav-space-channels");
    expect(
      view.container.querySelector("[data-testid=\"user-settings\"]")?.getAttribute("data-settings-section"),
    ).toBe("space");
  } finally {
    await view.cleanup();
  }
});

it("opens channels and members of a Space someone else owns, without the Space picker", async () => {
  const onLeaveSpace = vi.fn();
  const view = await render({
    space: { id: "space-shared", name: "Launch", role: "member" },
    spaces,
    onSpaceChange: vi.fn(),
    section: "memory",
    spaceMembersEnabled: true,
    onLeaveSpace,
  });
  try {
    expect(navIds(view.container)).toEqual(["settings-nav-space-channels", "settings-nav-space-members", "settings-nav-api-keys"]);
    expect(view.container.querySelector('[data-testid="user-settings"]')?.getAttribute("data-settings-section"))
      .toBe("space-channels");
    await view.rerender({ space: { id: "space-shared", name: "Launch", role: "member" }, spaces,
      section: "space-members", spaceMembersEnabled: true, onLeaveSpace });
    const panel = view.container.querySelector<HTMLButtonElement>("[data-testid=\"space-members-panel\"]");
    expect(panel?.textContent).toBe("Launch");
    expect(view.container.querySelector("[data-testid=\"settings-space\"]")?.tagName).toBe("P");
    await act(async () => panel?.click());
    expect(onLeaveSpace).toHaveBeenCalledWith("space-shared");
    await view.rerender({ space: { id: "space-shared", name: "Launch", role: "member" }, spaces,
      section: "api-keys", spaceMembersEnabled: true });
    expect(view.container.textContent).toContain("Account keys panel");
  } finally {
    await view.cleanup();
  }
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

it("opens API keys from General without selecting a Space or loading Micos", async () => {
  const onSectionChange = vi.fn();
  const view = await render({ section: "general", onSectionChange });
  try {
    const button = [...view.container.querySelectorAll<HTMLButtonElement>(".rk-settings-shortcuts button")]
      .find((item) => item.textContent?.includes("API keys"));
    await act(async () => button!.click());
    expect(onSectionChange).toHaveBeenCalledWith("api-keys");
    expect(view.container.textContent).toContain("Account keys panel");
    expect(view.container.querySelector('[data-testid="settings-space"]')).toBeNull();
  } finally { await view.cleanup(); }
});
