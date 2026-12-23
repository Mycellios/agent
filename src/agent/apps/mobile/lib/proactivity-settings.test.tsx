// @vitest-environment jsdom
import { act, useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DEFAULT_FOLLOW_UP_SETTINGS } from "@mycellios/contracts";
import Proactivity from "../app/(settings)/proactivity";

const { rpc, copy } = vi.hoisted(() => ({
  rpc: vi.fn(),
  copy: vi.fn(async () => true),
}));
vi.mock("./api", () => ({ rpc }));
vi.mock("./side-insets", () => ({ useSideInsets: () => ({}) }));
vi.mock("./native", () => ({
  useMobileTokens: () => ({}),
  useResolvedAppearance: () => "light",
}));
vi.mock("./i18n", () => ({ useI18n: () => ({ t: (s: string) => s }) }));
vi.mock("expo-clipboard", () => ({ setStringAsync: copy }));
vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({}),
  useFocusEffect: (f: () => () => void) => useEffect(f, [f]),
}));
vi.mock("react-native", () => ({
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
    <button onClick={() => onPressAction({ nativeEvent: { event: "Asia/Tokyo" } })}>Asia/Tokyo</button>
  )}</div>,
}));
vi.mock("../components/settings-group", () => ({
  SettingsGroup: ({ children }: { children: ReactNode }) => <section>{children}</section>,
  SettingsFooter: "p",
  SettingsRow: ({ title, onPress, disabled, value }: { title: string; onPress: () => void; disabled?:boolean; value?:string }) => (
    <button disabled={disabled} data-value={value} onClick={onPress}>{title}</button>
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
    <button aria-pressed={value} onClick={() => onChange(!value)}>
      {label}
    </button>
  ),
}));
vi.mock("../components/native-segmented-control", () => ({
  NativeSegmentedControl: ({
    options,
    onChange,
  }: {
    options: { label: string; value: string }[];
    onChange: (v: string) => void;
  }) => (
    <nav>
      {options.map((o) => (
        <button key={o.value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </nav>
  ),
}));
it("shows private drafts on mobile and enables contact only through an explicit owner change", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const state = {
    revision: 2,
    githubId:"git",watches:[{id:"org/repo#7",stopped:true,until:0,next:0}],
    canCheck: true,
    settings: DEFAULT_FOLLOW_UP_SETTINGS,
    zone: "UTC",
    available: true,
    primaryId: "one",
    bots: [{ id: "one", name: "Mico", model: "Model" }],
    mailboxes: [],
    controls: {
      contact: false,
      limit: null,
      reserve: 0,
      pace: "normal",
      mailboxId: null,
    },
    offers: [{ id: "offer", draft: "Private draft", title: "Schedule", sources: [] }],
    history: [],
  };
  rpc.mockResolvedValue(state);
  const el = document.createElement("div");
  const root = createRoot(el);
  const click = async (label: string) =>
    act(async () => [...el.querySelectorAll("button")].find((b) => b.textContent === label)!.click());
  try {
    await act(async () => root.render(<Proactivity />));
    await click("Follow-ups");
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
    await click("Sources");
    await click("Private AI drafts");
    expect(rpc).toHaveBeenLastCalledWith("preferences/updateAssistance",{revision:2,change:{kind:"drafts",enabled:true}});
    await click("Follow-ups");
    await click("Check now");
    expect(rpc).toHaveBeenLastCalledWith("preferences/updateAssistance", { revision: 2, change: {kind: "check"} });
    await click("Alerts");
    await click("Asia/Tokyo");
    expect(rpc).toHaveBeenLastCalledWith("preferences/updateAssistance", {
      revision: 2,
      change: { kind: "topics", settings: DEFAULT_FOLLOW_UP_SETTINGS, zone: "Asia/Tokyo" },
    });
    await click("Send me suggestions");
    expect(rpc).toHaveBeenLastCalledWith("preferences/updateAssistance", {
      revision: 2,
      change: {
        kind: "controls",
        controls: { ...state.controls, contact: true },
        mailboxVersion: null,
      },
    });
  } finally {
    await act(async () => root.unmount());
  }
});
