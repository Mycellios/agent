// @vitest-environment jsdom
import { act, useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SPACE_ID_HEADER, DEFAULT_FOLLOW_UP_SETTINGS } from "@mycellios/contracts";
import Proactivity from "../app/(settings)/proactivity";

const { rpc, copy, push } = vi.hoisted(() => ({
  rpc: vi.fn(),
  push: vi.fn(),
  copy: vi.fn(async () => true),
}));
vi.mock("./session", () => ({ currentSessionGeneration: () => 1 }));
vi.mock("./follow-up-sync", () => ({ syncFollowUpProfile: vi.fn(async () => undefined) }));
vi.mock("./api", () => ({ rpc, captureApiRequestContext: vi.fn() }));
import { captureApiRequestContext } from "./api";
vi.mock("./side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("./native", () => ({
  useMobileTokens: () => ({}),
  useResolvedAppearance: () => "light",
}));
vi.mock("./i18n", () => ({ useI18n: () => ({ t: (s: string) => s }) }));
vi.mock("expo-clipboard", () => ({ setStringAsync: copy }));
vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ push }),
  useFocusEffect: (f: () => () => void) => useEffect(f, [f]),
}));
vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({remove: () => {}}) },
  ActivityIndicator: () => null,
  View: "div",
  ScrollView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  TextInput: ({ value }: { value: string }) => <textarea readOnly value={value} />,
}));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@expo/ui/community/menu", () => ({
  MenuView: ({ children, title, onPressAction }: {
    children: ReactNode;
    title: string;
    onPressAction: (event: { nativeEvent: { event: string } }) => void;
  }) => <div>{children}{title === "Time zone" && (
    <button type="button" onClick={() => onPressAction({ nativeEvent: { event: "Asia/Tokyo" } })}>Asia/Tokyo</button>
  )}</div>,
}));
vi.mock("../components/settings-group", () => ({
  SettingsGroup: ({ children }: { children: ReactNode }) => <section>{children}</section>,
  SettingsFooter: "p",
  SettingsRow: ({
    title,
    onPress,
    disabled,
    value,
  }: {
    title: string;
    onPress: () => void;
    disabled?: boolean;
    value?: string;
  }) => (
    <button type="button" disabled={disabled} data-value={value} onClick={onPress}>
      {title}
    </button>
  ),
  SettingsSwitch: ({
    label,
    value,
    onChange,
  }: {
    label: string;
    value: boolean;
    onChange: (v: boolean) => void;
  }) => (
    <button type="button" aria-pressed={value} onClick={() => onChange(!value)}>
      {label}
    </button>
  ),
}));
it("shows private drafts on mobile and enables contact only through an explicit owner change", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.mocked(captureApiRequestContext).mockRejectedValue(Error("offline"));
  const state = {
    revision: 2,
    githubId:"git",watches:[{id:"org/repo#7",stopped:true,until:0,next:0}],
    canCheck: true,
    alertsEnabled: true,
    settings: DEFAULT_FOLLOW_UP_SETTINGS,
    zone: "UTC",
    available: true,
    primaryId: "one",
    bots: [
      { id: "one", name: "Mico", model: "Model" },
      { id: "two", name: "Second", model: "Model" },
    ],
    mailboxes: [{ id: "mail", personal: true, name: "Work", version: "v" }],
    canUseActiveAccount: true,
    includeOtherMicos: false,
    controls: {
      contact: false,
      limit: null,
      reserve: 0,
      pace: "normal",
      mailboxId: null,
    },
    offers: [
      { id: "offer", draft: "Private draft", title: "Schedule", sources: [] },
      {
        id: "next",
        draft: "Later",
        title: "Waiting",
        sources: [],
        laterUntil: Date.now() + 7200000,
      },
    ],
    history: [],
  };
  rpc.mockImplementation(async (method, payload) => {
    if (method === "proactive/status")
      return {
        enabled: false,
        available: true,
        sourceOptions: ["calendar"],
        eventSources: [],
      };
    if (method === "proactive/update")
      return {
        enabled: true,
        available: true,
        sourceOptions: ["calendar"],
        eventSources: ["calendar"],
        eventsOnly: true,
      };
    if (payload?.change?.kind === "alerts") state.alertsEnabled = payload.change.enabled;
    return { ...state };
  });
  const el = document.createElement("div");
  const root = createRoot(el);
  const click = async (label: string) =>
    act(async () => [...el.querySelectorAll("button")].find((b) => b.textContent === label)!.click());
  try {
    await act(async () => root.render(<Proactivity />));
    await click("Pending items");
    expect(el.textContent).not.toContain("Copy draft");
    expect(el.textContent).not.toContain("Waiting");
    await click("Snoozed");
    expect(el.textContent).toContain("Waiting");
    await click("Schedule");
    await click("Copy draft");
    expect(copy).toHaveBeenCalledWith("Private draft");
    expect(rpc).toHaveBeenCalledTimes(1);
    await click("Watched pull requests");
    await click("Watch again for seven days");
    expect(rpc).toHaveBeenLastCalledWith("preferences/updateAssistance",{revision:2,change:{kind:"watch",id:"org/repo#7",enabled:true}});
    state.watches.push(...[1,2,3,4,5].map(n=>({id:"org/repo#"+n,next:0,until:Date.now()+86400000,stopped:false})));
    await click("Refresh");
    expect(el.querySelector('[data-value="5/5"]')).toBeTruthy();
    expect([...el.querySelectorAll("button")].find(b=>b.textContent==="Watch again for seven days")?.disabled).toBe(true);
    expect(el.textContent).not.toMatch(/Topics|Spending|Timing|Primary Mico|Connected account ID|Check now/);
    await click("Connections");
    expect(rpc).toHaveBeenLastCalledWith("proactive/status", { botId: "one", includeAccounts: true });
    await click("Integrations");
    expect(push).toHaveBeenCalledWith("/integrations");
    await click("Google Calendar");
    expect(rpc).toHaveBeenCalledWith("proactive/update", {
      botId: "one",
      watch: { source: "calendar", enabled: true },
    });
    await click("Replies, drafts and GitHub");
    await click("Use Gmail");
    expect(rpc).toHaveBeenLastCalledWith("preferences/updateAssistance", {
      revision: 2,
      change: { kind: "activeAccount", id: "mail", version: "v" },
    });
    await click("Private AI drafts");
    expect(rpc).toHaveBeenLastCalledWith("preferences/updateAssistance",{revision:2,change:{kind:"drafts",enabled:true}});
    await click("Alerts");
    await click("Asia/Tokyo");
    expect(rpc).toHaveBeenLastCalledWith("preferences/updateAssistance", {
      revision: 2,
      change: { kind: "topics", settings: DEFAULT_FOLLOW_UP_SETTINGS, zone: "Asia/Tokyo" },
    });
    await click("Send me suggestions");
    expect(rpc).toHaveBeenLastCalledWith("preferences/updateAssistance", {
      revision: 2,
      change: { kind: "alerts", enabled: false },
    });
    expect(el.textContent).not.toContain("Alerts from");
    await click("Automatic follow-ups");
    expect(rpc).toHaveBeenLastCalledWith("preferences/updateAssistance", {
      revision: 2,
      change: { kind: "topics", settings: { ...DEFAULT_FOLLOW_UP_SETTINGS, enabled: false } },
    });
    vi.mocked(captureApiRequestContext).mockResolvedValue({
      apiBase: "https://active.example.org", sessionGeneration: 2,
      headers: { [SPACE_ID_HEADER]: "mine" },
    });
    rpc.mockImplementation(async (method, _, options) => {
      if (method === "spaces/list")
        return { current: { id: "mine" }, spaces: [{ id: "mine" }, { id: "other", name: "Office" }] };
      if (options?.requestContext.headers[SPACE_ID_HEADER] === "other")
        return {
          ...state,
          revision: 7,
          offers: [{ ...state.offers[0], title: "Brief" }],
          planHistory: [{
            id: "plan", version: "v5", title: "Send brief", kind: "completed",
            at: Date.now(), before: "Send brief", after: "Brief sent",
          }],
        };
      return { ...state };
    });
    await click("Pending items");
    await click("Refresh");
    await click("History · 14 days");
    await click("Office · Send brief");
    expect(rpc).toHaveBeenCalledWith("preferences/updateAssistance",
      { revision: 7, change: { kind: "restore", id: "plan", version: "v5" } },
      { requestContext: { apiBase: "https://active.example.org", sessionGeneration: 2,
        headers: { [SPACE_ID_HEADER]: "other" } }, skipSpaceAuthRecovery: true });
    await click("Office · Mico · Brief");
    await click("Dismiss");
    expect(rpc).toHaveBeenCalledWith("preferences/updateAssistance",
      { revision: 7, change: { kind: "rate", id: "offer", action: "dismiss" } },
      { requestContext: { apiBase: "https://active.example.org", sessionGeneration: 2,
        headers: { [SPACE_ID_HEADER]: "other" } }, skipSpaceAuthRecovery: true });
  } finally {
    await act(async () => root.unmount());
  }
});
