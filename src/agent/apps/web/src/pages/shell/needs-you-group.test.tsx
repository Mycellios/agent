// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
const { tag } = vi.hoisted(() => ({
  tag: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((text, part, index) => text + part + (index < values.length ? String(values[index]) : ""), ""),
}));
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: tag, i18n: { locale: "en" } }) }));
vi.mock("@lingui/core/macro", () => ({ t: tag }));
vi.mock("../../lib/sidebar-sections", () => ({ useSidebarSectionCollapsed: () => [false, () => undefined] }));
import { NeedsYouGroup } from "./needs-you-group";

afterEach(() => { document.body.innerHTML = ""; vi.useRealTimers(); });

it("shows the question a Mico waits on and how long it has waited", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: new Date("2026-11-27T10:00:00.000Z") });
  const openSpaceChat = vi.fn();
  const chat = (id: string, extra: Record<string, unknown>) => ({ kind: "bot" as const, chat: { id, spaceId: "space", name: id, ...extra } });
  const el = document.createElement("div"); document.body.append(el); const root = createRoot(el);
  try {
    await act(async () => root.render(<NeedsYouGroup openSpaceChat={openSpaceChat} groups={[{ bots: [
      chat("Nico", { status: "waiting_input", waitingQuestion: "Which photo for the spring cover?", waitingSince: "2026-11-27T09:43:00.000Z" }),
      chat("Clara", { status: "waiting_input", waitingSince: "2026-11-27T07:00:00.000Z" }),
    ] }]} />));
    const [nico, clara] = [...el.querySelectorAll("button[data-needs-you]")];
    expect(nico?.textContent).toContain("Which photo for the spring cover?");
    expect(nico?.textContent).toContain("17m ago");
    expect(nico?.getAttribute("aria-label")).toBe("Answer: Nico. Which photo for the spring cover?");
    expect(clara?.textContent).toContain("Waiting for your answer");
    expect(clara?.textContent).toContain("3h ago");
    await act(async () => (nico as HTMLButtonElement).click());
    expect(openSpaceChat).toHaveBeenCalledWith("space", "/app/Nico?respond=1");
  } finally { await act(async () => root.unmount()); }
});

it("shows one row per PC away for a day and opens its first Mico's PC choice, never moving it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: new Date("2026-12-05T10:00:00.000Z") });
  const openSpaceChat = vi.fn();
  const openMicoPc = vi.fn();
  const chat = (id: string) => ({ kind: "bot" as const, chat: { id, spaceId: "space", name: id, status: "idle" } });
  const away = "2026-12-03T10:00:00.000Z";
  const el = document.createElement("div"); document.body.append(el); const root = createRoot(el);
  try {
    await act(async () => root.render(<NeedsYouGroup openSpaceChat={openSpaceChat} openMicoPc={openMicoPc}
      homeAlerts={[
        { botId: "Ops", home: "mac", name: "MacBook", lastSeenAt: away },
        { botId: "Writer", home: "mac", name: "MacBook", lastSeenAt: away },
        { botId: "Old", home: "gone", name: null, lastSeenAt: null },
        { botId: "Night", home: "desk", name: "Desk", lastSeenAt: "2026-12-05T01:00:00.000Z" },
      ]}
      groups={[{ bots: [chat("Ops"), chat("Writer"), chat("Old"), chat("Night"), chat("Fine")] }]} />));
    const rows = [...el.querySelectorAll("button[data-needs-you=move]")];
    expect(rows).toHaveLength(2);
    const [mac, gone] = rows;
    expect(mac?.getAttribute("aria-label")).toBe("Move: MacBook. 2 Micos depend on it. Turn it on or move them.");
    expect(mac?.textContent).toContain("2d ago");
    expect(gone?.getAttribute("aria-label")).toBe("Move: A PC that has not connected recently. One Mico depends on it. Turn it on or move it.");
    // A PC switched off for the night and a Mico on a PC that is fine are not listed.
    expect(el.querySelector("[data-needs-you-bot=Night]")).toBeNull();
    expect(el.querySelector("[data-needs-you-bot=Fine]")).toBeNull();
    await act(async () => (mac as HTMLButtonElement).click());
    expect(openMicoPc).toHaveBeenCalledWith("space", "Ops");
    expect(openSpaceChat).not.toHaveBeenCalled();
    // Without a way to open the PC choice (an older shell), nothing is listed for it.
    await act(async () => root.render(<NeedsYouGroup openSpaceChat={openSpaceChat}
      homeAlerts={[{ botId: "Ops", home: "mac", name: "MacBook", lastSeenAt: away }]} groups={[{ bots: [chat("Ops")] }]} />));
    expect(el.querySelector("[data-testid=sidebar-needs-you]")).toBeNull();
  } finally { await act(async () => root.unmount()); }
});

it("expands affected Micos and hides alerts only on explicit dismissal", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const openSpaceChat = vi.fn();
  const dismissRunErrors = vi.fn();
  const chat = (id: string, runErrorId: string) => ({ kind: "bot" as const, chat: { id, spaceId: "space", name: id, status: "idle", runErrorId } });
  const el = document.createElement("div"); document.body.append(el); const root = createRoot(el);
  try {
    await act(async () => root.render(<NeedsYouGroup openSpaceChat={openSpaceChat} dismissRunErrors={dismissRunErrors}
      groups={[{ bots: [chat("Jarvis", "run-1"), chat("Bruno", "run-2"), chat("Elena", "run-3")] }]} />));
    const rows = [...el.querySelectorAll("button[data-needs-you]")];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("3 Micos with errors");
    expect(el.querySelector("[data-testid=sidebar-needs-you-toggle]")).toBeNull();
    expect(el.querySelector("[data-needs-you-clear]")).toBeNull();
    await act(async () => (rows[0] as HTMLButtonElement).click());
    expect(dismissRunErrors).not.toHaveBeenCalled();
    expect(openSpaceChat).not.toHaveBeenCalled();
    expect(el.querySelectorAll("li button")).toHaveLength(3);
    await act(async () => el.querySelector<HTMLButtonElement>("[data-needs-you-bot=Bruno]")!.click());
    expect(openSpaceChat).toHaveBeenCalledWith("space", "/app/Bruno");
    expect(dismissRunErrors).not.toHaveBeenCalled();
    const clear = el.querySelector("button[data-needs-you-clear]") as HTMLButtonElement;
    expect(clear.textContent).toContain("Hide these alerts");
    await act(async () => clear.click());
    expect(dismissRunErrors).toHaveBeenCalledWith(["run-1", "run-2", "run-3"]);
    expect(openSpaceChat).toHaveBeenCalledTimes(1);
  } finally { await act(async () => root.unmount()); }
});
