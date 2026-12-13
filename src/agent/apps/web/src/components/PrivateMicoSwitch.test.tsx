// @vitest-environment jsdom
import type { Bot } from "@mycellios/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PrivateMicoSwitch } from "./PrivateMicoSwitch";

const { bridge, client } = vi.hoisted(() => ({
  bridge: { value: undefined as undefined | Record<string, unknown> },
  client: {
    export: { bot: vi.fn() },
    bots: { remove: vi.fn(), create: vi.fn() },
    memory: { create: vi.fn() },
  },
}));
vi.mock("../lib/desktop", () => ({ desktopBridge: () => (bridge.value ? { privateMicos: bridge.value } : undefined) }));
vi.mock("../lib/space-rpc", () => ({ useSpaceRpc: () => client }));
vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: unknown }) => children,
  useLingui: () => ({ t: (parts: TemplateStringsArray, ...values: unknown[]) => parts.reduce((text, part, index) => text + part + (values[index] ?? ""), "") }),
}));

const bot = { id: "cloud-bot", name: "Writer" } as Bot;
const MICO = `pmico_${"1".repeat(32)}`;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  client.export.bot.mockResolvedValue({ version: 1, exportedAt: "", bot: { name: "Writer", title: "", description: "", instructions: "" }, memory: [], routines: [], files: [], history: [] });
  client.bots.remove.mockResolvedValue({ ok: true });
  bridge.value = {
    engines: vi.fn(async () => ({ native: ["codex"], device: [{ id: "qwen3.5-2b", label: "Qwen 3.5 2B" }], keys: [] })),
    importFromCloud: vi.fn(async () => ({ id: MICO })),
    list: vi.fn(async () => [{ id: MICO }]),
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const flush = () => act(async () => { for (let index = 0; index < 5; index += 1) await Promise.resolve(); });
const button = (text: string) => [...document.querySelectorAll("button")].find((item) => item.textContent?.includes(text));

it("is absent outside Desktop", async () => {
  bridge.value = undefined;
  await act(() => root.render(<PrivateMicoSwitch bot={bot} />));
  expect(host.textContent).toBe("");
});

it("states the trade-offs and moves the Mico only after confirmation", async () => {
  const onMoved = vi.fn();
  await act(() => root.render(<PrivateMicoSwitch bot={bot} onMoved={onMoved} />));
  expect(host.textContent).toContain("Private: everything stays on this PC");
  await act(async () => { (host.querySelector("[role=switch]") as HTMLElement).click(); });
  await flush();
  expect(document.body.textContent).toContain("no connected apps, sharing, notifications or cloud routines");
  expect(document.body.textContent).toContain("Signing out of this PC deletes it");
  expect(document.querySelector("select")?.textContent).toContain("Codex on this PC");
  expect(client.export.bot).not.toHaveBeenCalled();

  await act(async () => { button("Make private")!.click(); });
  await flush();
  expect(client.export.bot).toHaveBeenCalledWith({ botId: "cloud-bot" });
  expect(bridge.value!.importFromCloud).toHaveBeenCalledWith(expect.objectContaining({ name: "Writer", engine: { kind: "native", engine: "codex", modelId: null } }));
  expect(client.bots.remove).toHaveBeenCalledWith({ botId: "cloud-bot", deleteMemories: true });
  expect(onMoved).toHaveBeenCalledWith(MICO, true);
});

it("says what to set up when this PC has nothing to answer with", async () => {
  bridge.value!.engines = vi.fn(async () => ({ native: [], device: [], keys: [] }));
  await act(() => root.render(<PrivateMicoSwitch bot={bot} />));
  await act(async () => { (host.querySelector("[role=switch]") as HTMLElement).click(); });
  await flush();
  expect(document.body.textContent).toContain("Sign in to Codex or Claude Code on this PC, or install a local model, first.");
  expect((button("Make private") as HTMLButtonElement).disabled).toBe(true);
});

it("never claims the cloud copy is gone when it could not be deleted", async () => {
  client.bots.remove.mockRejectedValue(new Error("offline"));
  const onMoved = vi.fn();
  await act(() => root.render(<PrivateMicoSwitch bot={bot} onMoved={onMoved} />));
  await act(async () => { (host.querySelector("[role=switch]") as HTMLElement).click(); });
  await flush();
  await act(async () => { button("Make private")!.click(); });
  await flush();
  expect(document.body.textContent).toContain("its cloud copy could not be deleted");
  expect(onMoved).not.toHaveBeenCalled();
});
