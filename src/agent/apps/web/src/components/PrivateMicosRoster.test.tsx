// @vitest-environment jsdom
import type { PrivateMico, PrivateMicoEvent, PrivateMicosBridge } from "@mycellios/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PrivateMicosRoster } from "./PrivateMicosRoster";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (parts: TemplateStringsArray, ...values: unknown[]) => parts.reduce((text, part, index) => text + part + (values[index] ?? ""), "") }),
}));

const MICO = `pmico_${"1".repeat(32)}`;
const mico = { id: MICO, name: "Diary" } as PrivateMico;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let emit: (event: PrivateMicoEvent) => void;
let bridge: PrivateMicosBridge;
const fetch = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetch);
  fetch.mockReset();
  bridge = {
    status: vi.fn(async () => ({ available: true })),
    list: vi.fn(async () => [mico]),
    onEvent: vi.fn((listener: (event: PrivateMicoEvent) => void) => { emit = listener; return () => undefined; }),
  } as unknown as PrivateMicosBridge;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const flush = () => act(async () => { for (let index = 0; index < 5; index += 1) await Promise.resolve(); });

it("lists Private Micos beside the cloud ones, marked private, and opens one by its id in memory", async () => {
  const onOpen = vi.fn();
  await act(() => root.render(<PrivateMicosRoster bridge={bridge} onOpen={onOpen} />));
  await flush();
  const row = host.querySelector<HTMLButtonElement>("[data-private-mico]")!;
  expect(row.getAttribute("aria-label")).toBe("Diary, private Mico on this PC");
  expect(host.textContent).toContain("Private on this PC");
  await act(async () => row.click());
  expect(onOpen).toHaveBeenCalledWith(MICO);
  expect(window.location.href).not.toContain(MICO);

  (bridge.list as ReturnType<typeof vi.fn>).mockResolvedValueOnce([mico, { id: `pmico_${"2".repeat(32)}`, name: "Ledger" }]);
  await act(async () => emit({ type: "changed" }));
  await flush();
  expect(host.querySelectorAll("[data-private-mico]")).toHaveLength(2);
  expect(fetch).not.toHaveBeenCalled();
});

it("shows nothing without Desktop, while Private Micos are unavailable, or when there are none", async () => {
  await act(() => root.render(<PrivateMicosRoster bridge={undefined} onOpen={() => undefined} />));
  expect(host.innerHTML).toBe("");
  (bridge.status as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ available: false, reason: "signed-out" });
  await act(() => root.render(<PrivateMicosRoster bridge={bridge} onOpen={() => undefined} />));
  await flush();
  expect(host.querySelector("[data-testid=private-micos-roster]")).toBeNull();
  expect(bridge.list).not.toHaveBeenCalled();
});
