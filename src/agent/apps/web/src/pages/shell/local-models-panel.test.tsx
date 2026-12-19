// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LocalModelInfo, LocalModelsStatus } from "@mycellios/contracts";
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: (s: TemplateStringsArray, ...v: unknown[]) => s.reduce((out, part, i) => out + part + (v[i] ?? ""), "") }) }));
vi.mock("@mycellios/ui-web", () => ({
  Button: ({ variant: _variant, size: _size, ...p }: React.ComponentProps<"button"> & { variant?: string; size?: string }) => <button {...p} />,
  Spinner: (p: { "aria-label"?: string }) => <span role="progressbar" aria-label={p["aria-label"]} />,
}));
const nativeMock = vi.hoisted(() => ({ bridge: undefined as unknown }));
vi.mock("../../lib/desktop", () => ({ desktopBridge: () => nativeMock.bridge }));
import { LocalModelsPanel } from "./local-models-panel";

const model = (id: string, name: string, bytes: number, fit: LocalModelInfo["fit"], generation: number, installed = false): LocalModelInfo => ({
  id, name, publisher: "Qwen", license: "apache-2.0", source: "https://huggingface.co/x", bytes, contextWindow: 16384,
  installed, fit, speed: { prefill: generation * 15, generation, measured: false },
});
const base = (): LocalModelsStatus => ({
  supported: true, inspected: true,
  hardware: { gpu: { name: "AMD Radeon(TM) 890M Graphics", memoryMiB: 16444, kind: "integrated" }, memoryMiB: 31866, tier: "integrated" },
  recommended: "qwen3.5-2b", smarter: "gpt-oss-20b",
  models: [model("qwen3.5-0.8b", "Qwen3.5 0.8B", 532517120, "fast", 60), model("qwen3.5-2b", "Qwen3.5 2B", 1280835840, "fast", 26),
    model("gpt-oss-20b", "gpt-oss 20B", 12109566624, "slower", 15)],
});

let cleanup: () => Promise<void> = async () => {};
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); nativeMock.bridge = undefined; });
async function mount(node: ReactNode) {
  const div = document.createElement("div"); document.body.append(div); const root = createRoot(div);
  cleanup = async () => { await act(async () => root.unmount()); div.remove(); };
  await act(async () => root.render(node));
  return div;
}
const button = (div: HTMLElement, text: string) => [...div.querySelectorAll("button")].find((b) => b.textContent === text);

it("offers the fastest model with one button, installs it and assigns it to the Mico", async () => {
  let status = base();
  const bridge = {
    status: vi.fn(async () => status), inspect: vi.fn(), cancel: vi.fn(), remove: vi.fn(), unload: vi.fn(),
    install: vi.fn(async (id: string) => { status = { ...status, models: status.models.map((m) => m.id === id ? { ...m, installed: true } : m) }; }),
  };
  nativeMock.bridge = { localModels: bridge };
  const onUse = vi.fn();
  const div = await mount(<LocalModelsPanel onUse={onUse} />);
  expect(div.textContent).toContain("Qwen3.5 2B");
  expect(div.textContent).toContain("1.3 GB");
  expect(div.textContent).toContain("about 20 words per second");
  expect(div.textContent).not.toContain("gpt-oss 20B");
  await act(async () => button(div, "Install and use")!.click());
  expect(bridge.install).toHaveBeenCalledWith("qwen3.5-2b");
  expect(onUse).toHaveBeenCalledWith("qwen3.5-2b");
  expect(bridge.inspect).not.toHaveBeenCalled();
});

function magnitudeStatus(installed = false): LocalModelsStatus {
  const id = "magnitude-lfm2.5-350m";
  const status = base();
  status.models.push({
    ...model(id, "LFM2.5 350M · Magnitude", 379217632, "fast", 30, installed),
    engine: "magnitude", speed: { generation: 30, prefill: 200, measured: installed },
  });
  return { ...status, magnitudeAuto: { modelId: id, downloadBytes: installed ? 0 : 579114608 } };
}

it("offers the concrete auto download including the engine and saves only the opt-in device id", async () => {
  let status = magnitudeStatus();
  const install = vi.fn(async () => { status = magnitudeStatus(true); });
  nativeMock.bridge = { localModels: { status: async () => status, install } };
  const onUse = vi.fn();
  const div = await mount(<LocalModelsPanel onUse={onUse} />);
  const offer = div.querySelector('section[aria-label="Magnitude · Automatic"]')!;
  expect(offer.textContent).toContain("LFM2.5 350M");
  expect(offer.textContent).toContain("Download · 579 MB");
  expect(offer.textContent).not.toContain("measured");
  expect(install).not.toHaveBeenCalled();
  expect(onUse).not.toHaveBeenCalled();
  await act(async () => offer.querySelector("button")!.click());
  expect(install).toHaveBeenCalledExactlyOnceWith("magnitude-lfm2.5-350m");
  expect(onUse).toHaveBeenCalledExactlyOnceWith("magnitude-auto");
  expect(div.textContent).toContain("measured on this PC");
});

it("allows changing between auto and the installed model offline without another inspection", async () => {
  const status = { ...magnitudeStatus(true), inspected: false };
  const bridge = { status: async () => status, inspect: vi.fn(), install: vi.fn() };
  nativeMock.bridge = { localModels: bridge };
  const onUse = vi.fn();
  const div = await mount(<LocalModelsPanel value="magnitude-auto" onUse={onUse} />);
  const auto = div.querySelector<HTMLButtonElement>('section button[aria-pressed="true"]')!;
  const manual = div.querySelector<HTMLButtonElement>('ul button[aria-pressed="false"]')!;
  await act(async () => manual.click());
  expect(onUse).toHaveBeenCalledWith("magnitude-lfm2.5-350m");
  await act(async () => auto.click());
  expect(onUse).toHaveBeenLastCalledWith("magnitude-auto");
  expect(bridge.inspect).not.toHaveBeenCalled();
  expect(bridge.install).not.toHaveBeenCalled();
});

it("refreshes a stale offer without downloading a different file or saving a choice", async () => {
  let status = magnitudeStatus();
  const bridge = { status: async () => status, install: vi.fn() };
  nativeMock.bridge = { localModels: bridge };
  const onUse = vi.fn();
  const div = await mount(<LocalModelsPanel onUse={onUse} />);
  status = { ...status, magnitudeAuto: null };
  await act(async () => div.querySelector<HTMLButtonElement>("section button")!.click());
  expect(bridge.install).not.toHaveBeenCalled();
  expect(onUse).not.toHaveBeenCalled();
  expect(div.textContent).toContain("Unavailable");
  expect(div.querySelector('[role="alert"]')?.textContent).toContain("Could not select");
  status = magnitudeStatus();
  await act(async () => button(div, "Check again")!.click());
  expect(div.textContent).toContain("Download · 579 MB");
});

it("does not assign automatic mode if the measured model does not qualify", async () => {
  let status = magnitudeStatus();
  const install = vi.fn(async () => { status = { ...magnitudeStatus(true), magnitudeAuto: null }; });
  nativeMock.bridge = { localModels: { status: async () => status, install } };
  const onUse = vi.fn();
  const div = await mount(<LocalModelsPanel onUse={onUse} />);
  await act(async () => div.querySelector<HTMLButtonElement>("section button")!.click());
  expect(install).toHaveBeenCalledOnce();
  expect(onUse).not.toHaveBeenCalled();
  expect(div.querySelector('[role="alert"]')?.textContent).toContain("Could not select");
});

it("shows manual Magnitude downloads with their size and assigns only the successful selection", async () => {
  const status = base();
  const id = "magnitude-lfm2.5-350m";
  const name = "LFM2.5 350M · Magnitude";
  status.models.push({ ...model(id, name, 379217632, "fast", 30), engine: "magnitude" },
    { ...model("magnitude-lfm2.5-1.2b-instruct", "LFM2.5 1.2B Instruct · Magnitude", 1246253888, "too-large", 12), engine: "magnitude" });
  const install = vi.fn(async (_id: string) => {}).mockRejectedValueOnce(new Error("Cancelled"));
  nativeMock.bridge = { localModels: { status: vi.fn(async () => status), inspect: vi.fn(), install, cancel: vi.fn(), remove: vi.fn(), unload: vi.fn() } };
  const onUse = vi.fn();
  const div = await mount(<LocalModelsPanel onUse={onUse} />);
  const section = div.querySelector('section[aria-label="Magnitude"]')!;
  expect(section.textContent).toContain("379 MB");
  expect(section.textContent).toContain("1.2 GB");
  expect(section.querySelectorAll("button")).toHaveLength(1);
  const installButton = section.querySelector("button")!;
  expect(installButton.getAttribute("aria-label")).toContain(name);
  expect(install).not.toHaveBeenCalled();
  await act(async () => installButton.click());
  expect(install).toHaveBeenCalledWith(id);
  expect(onUse).not.toHaveBeenCalled();
  await act(async () => installButton.click());
  expect(onUse).toHaveBeenCalledExactlyOnceWith(id);
});

it("shows the engine download separately and lets the user cancel before selection", async () => {
  const status = base();
  status.job = { modelId: "magnitude-lfm2.5-350m", phase: "engine", downloaded: 50_000_000, total: 199_896_976 };
  const cancel = vi.fn(async () => { status.job = undefined; });
  nativeMock.bridge = { localModels: { status: vi.fn(async () => status), inspect: vi.fn(), install: vi.fn(), cancel, remove: vi.fn(), unload: vi.fn() } };
  const onUse = vi.fn();
  const div = await mount(<LocalModelsPanel onUse={onUse} />);
  expect(div.textContent).toContain("50 MB / 200 MB");
  await act(async () => button(div, "Cancel")!.click());
  expect(cancel).toHaveBeenCalledOnce();
  expect(onUse).not.toHaveBeenCalled();
});

it("shows the smarter, slower model only on request", async () => {
  nativeMock.bridge = { localModels: { status: vi.fn(async () => base()), inspect: vi.fn(), install: vi.fn(), cancel: vi.fn(), remove: vi.fn(), unload: vi.fn() } };
  const div = await mount(<LocalModelsPanel onUse={vi.fn()} />);
  await act(async () => button(div, "Smarter, slower")!.click());
  expect(div.textContent).toContain("gpt-oss 20B");
  expect(div.textContent).toContain("Smarter but slower");
});

it("says the PC is too slow instead of offering a slow default", async () => {
  const status = { ...base(), recommended: undefined, smarter: undefined };
  nativeMock.bridge = { localModels: { status: vi.fn(async () => status), inspect: vi.fn(), install: vi.fn(), cancel: vi.fn(), remove: vi.fn(), unload: vi.fn() } };
  const div = await mount(<LocalModelsPanel onUse={vi.fn()} />);
  expect(div.textContent).toContain("This PC is too slow");
  expect(button(div, "Install and use")).toBeUndefined();
});

it("checks the PC's devices before recommending", async () => {
  let status = { ...base(), inspected: false };
  const inspect = vi.fn(async () => { status = base(); });
  nativeMock.bridge = { localModels: { status: vi.fn(async () => status), inspect, install: vi.fn(), cancel: vi.fn(), remove: vi.fn(), unload: vi.fn() } };
  await mount(<LocalModelsPanel onUse={vi.fn()} />);
  expect(inspect).toHaveBeenCalledOnce();
});

it("selects an installed Magnitude model offline without fetching the recommendation engine", async () => {
  const status = { ...base(), inspected: false };
  const id = "magnitude-lfm2.5-350m";
  status.models.push({ ...model(id, "LFM2.5 350M · Magnitude", 379217632, "fast", 30, true), engine: "magnitude" });
  const bridge = { status: vi.fn(async () => status), inspect: vi.fn(), install: vi.fn(), cancel: vi.fn(), remove: vi.fn(), unload: vi.fn() };
  nativeMock.bridge = { localModels: bridge };
  const onUse = vi.fn();
  const div = await mount(<LocalModelsPanel onUse={onUse} />);
  await act(async () => div.querySelector<HTMLButtonElement>("button[aria-pressed]")!.click());
  expect(onUse).toHaveBeenCalledWith(id);
  expect(bridge.install).not.toHaveBeenCalled();
  expect(bridge.inspect).not.toHaveBeenCalled();
  await act(async () => button(div, "Add another model")!.click());
  expect(bridge.inspect).toHaveBeenCalledOnce();
});

it("lists installed models and switches between them", async () => {
  const status = { ...base(), models: base().models.map((m) => ({ ...m, installed: m.id !== "gpt-oss-20b" })) };
  nativeMock.bridge = { localModels: { status: vi.fn(async () => status), inspect: vi.fn(), install: vi.fn(), cancel: vi.fn(), remove: vi.fn(), unload: vi.fn() } };
  const onUse = vi.fn();
  const div = await mount(<LocalModelsPanel value="qwen3.5-2b" onUse={onUse} />);
  const current = [...div.querySelectorAll("button[aria-pressed]")];
  expect(current.map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([["Qwen3.5 0.8BFast", "false"], ["Qwen3.5 2BFast", "true"]]);
  await act(async () => (current[0] as HTMLButtonElement).click());
  expect(onUse).toHaveBeenCalledWith("qwen3.5-0.8b");
  expect(button(div, "Add another model")).toBeDefined();
});
