// @vitest-environment jsdom
import type { DesktopHomes, Me, ModelCatalogEntry } from "@mycellios/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const { tag, homes, models } = vi.hoisted(() => ({
  tag: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((text, part, index) => text + part + (index < values.length ? String(values[index]) : ""), ""),
  homes: vi.fn(),
  models: vi.fn(),
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: tag }),
  Trans: ({ children }: { children: unknown }) => children,
}));
vi.mock("../lib/query", () => ({
  useSpaceQueries: () => ({
    computer: {
      homes: {
        queryOptions: ({ input }: { input: { botId: string } }) => ({ queryKey: ["homes", input.botId], queryFn: () => homes(input.botId) }),
      },
    },
    models: { list: { queryOptions: () => ({ queryKey: ["models"], queryFn: () => models() }) } },
  }),
}));
import { awayPc, PcAwayNotice, pcAwayBackupLabel, waitsForAwayPc } from "./PcAwayNotice";

const mac = "a".repeat(64);
const windows = "b".repeat(64);
const device = (deviceKey: string, name: string | null, online: boolean) =>
  ({ deviceKey, name, platform: "macos" as const, online, lastSeenAt: null });
const catalog = [
  { provider: "openai", id: "gpt-5", label: "GPT-5", billing: "byok" },
  { provider: "anthropic", id: "claude-sonnet", label: "Claude Sonnet", billing: "byok" },
] as ModelCatalogEntry[];
const me = { defaultProvider: "anthropic", defaultModel: "claude-sonnet", needsModel: false } as Me;
const codex = { id: "bot-1", name: "Ops", computerMode: "dedicated" as const, agentEngine: "codex" as const, modelProvider: null, modelId: null };

afterEach(() => { document.body.innerHTML = ""; vi.clearAllMocks(); });

describe("pc-away helpers", () => {
  it("waits only for This PC Micos on a CLI or a model on the PC", () => {
    expect(waitsForAwayPc(codex)).toBe(true);
    expect(waitsForAwayPc({ ...codex, agentEngine: "pi", modelProvider: "device" })).toBe(true);
    // A Pi Mico the server serves answers at once; other computers never wait.
    expect(waitsForAwayPc({ ...codex, agentEngine: "pi", modelProvider: "openai" })).toBe(false);
    expect(waitsForAwayPc({ ...codex, agentEngine: undefined })).toBe(false);
    expect(waitsForAwayPc({ ...codex, computerMode: "team" })).toBe(false);
  });

  it("judges the PC away as the server does for a person's turn", () => {
    const homesOf = (home: string | null, devices: DesktopHomes["devices"], bound: string | null = null): DesktopHomes =>
      ({ home, bound, devices });
    expect(awayPc(homesOf(mac, [device(mac, "MAC", false), device(windows, "PC", true)]))).toEqual({ name: "MAC" });
    expect(awayPc(homesOf(mac, [device(mac, "MAC", true)]))).toBeNull();
    expect(awayPc(homesOf(mac, []))).toEqual({ name: null });
    expect(awayPc(homesOf(mac, [device(mac, "MAC", false)], mac))).toBeNull();
    // Without a saved PC: away only when none is online; several online PCs ask for a choice.
    expect(awayPc(homesOf(null, [device(mac, "MAC", false)]))).toEqual({ name: null });
    expect(awayPc(homesOf(null, [device(mac, "MAC", false), device(windows, "PC", true)]))).toBeNull();
    expect(awayPc(homesOf(null, []))).toBeNull();
    expect(awayPc(undefined)).toBeNull();
  });

  it("offers the Mico's own model, else the main model, and never a model on the PC", () => {
    expect(pcAwayBackupLabel({ ...codex, modelProvider: "openai", modelId: "gpt-5" }, me, catalog)).toBe("GPT-5");
    expect(pcAwayBackupLabel({ ...codex, modelProvider: "openai", modelId: "gpt-x" }, me, catalog)).toBe("gpt-x");
    expect(pcAwayBackupLabel(codex, me, catalog)).toBe("Claude Sonnet");
    expect(pcAwayBackupLabel(codex, { ...me, needsModel: true }, catalog)).toBeNull();
    expect(pcAwayBackupLabel({ ...codex, modelProvider: "device", modelId: "qwen" }, me, catalog)).toBeNull();
    expect(pcAwayBackupLabel({ ...codex, agentEngine: "pi", modelProvider: "device", modelId: "qwen" }, me, catalog)).toBeNull();
  });
});

describe("PcAwayNotice", () => {
  async function render(bot: Parameters<typeof PcAwayNotice>[0]["bot"], backup = false) {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const onBackupChange = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const el = document.createElement("div"); document.body.append(el); const root = createRoot(el);
    await act(async () => root.render(
      <QueryClientProvider client={client}>
        <PcAwayNotice bot={bot} me={me} backup={backup} onBackupChange={onBackupChange} />
      </QueryClientProvider>,
    ));
    return { el, root, onBackupChange };
  }

  it("says the PC is away and offers this one message to the backup model", async () => {
    homes.mockResolvedValue({ home: mac, bound: null, devices: [device(mac, "MAC", false)] });
    models.mockResolvedValue(catalog);
    const { el, root, onBackupChange } = await render({ ...codex, modelProvider: "openai", modelId: "gpt-5" });
    try {
      await vi.waitFor(() => expect(el.textContent).toContain("Answer with GPT-5 this time"));
      expect(el.querySelector("p")?.textContent).toBe("MAC is away. Ops will answer when it is back.");
      await act(async () => el.querySelector<HTMLElement>("[role=switch]")!.click());
      expect(onBackupChange).toHaveBeenCalledWith(true);
    } finally { await act(async () => root.unmount()); }
  });

  it("names no PC for any of the owner's PCs, and offers no backup for a model on the PC", async () => {
    homes.mockResolvedValue({ home: null, bound: null, devices: [device(mac, "MAC", false)] });
    const { el, root } = await render({ ...codex, agentEngine: "pi", modelProvider: "device", modelId: "qwen" });
    try {
      await vi.waitFor(() => expect(el.textContent).toBe("Its PC is away. Ops will answer when it is back."));
      expect(el.querySelector("[role=switch]")).toBeNull();
      expect(models).not.toHaveBeenCalled();
    } finally { await act(async () => root.unmount()); }
  });

  it("shows nothing while the PC is here and drops a choice made while it was away", async () => {
    homes.mockResolvedValue({ home: mac, bound: mac, devices: [device(mac, "MAC", true)] });
    const { el, root, onBackupChange } = await render(codex, true);
    try {
      await vi.waitFor(() => expect(homes).toHaveBeenCalled());
      expect(el.textContent).toBe("");
      expect(onBackupChange).toHaveBeenCalledWith(false);
    } finally { await act(async () => root.unmount()); }
  });

  it("never asks about the PC of a Pi Mico the server serves", async () => {
    const { el, root } = await render({ ...codex, agentEngine: "pi", modelProvider: "openai", modelId: "gpt-5" });
    try {
      expect(el.textContent).toBe("");
      expect(homes).not.toHaveBeenCalled();
    } finally { await act(async () => root.unmount()); }
  });
});
