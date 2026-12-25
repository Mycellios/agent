// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { spaceSettings, rpcForSpace, panels } = vi.hoisted(() => {
  const spaceSettings = { overrides: vi.fn(), setOverride: vi.fn() };
  return {
    spaceSettings,
    // The other namespaces are only refreshed after a change.
    rpcForSpace: vi.fn((_spaceId: string) => ({
      spaceSettings,
      models: {},
      me: vi.fn(),
      voice: {},
      approvalRules: {},
      autoReview: {},
    })),
    panels: [] as string[],
  };
});

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`),
  }),
}));
vi.mock("@mycellios/ui-web", () => ({
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button type="button" {...props} />
  ),
}));
vi.mock("../lib/rpc", () => ({
  rpc: { spaceSettings },
  rpcForSpace,
  createSpaceRpc: () => ({ spaceSettings }),
  selectedSpaceId: () => "selected",
}));
vi.mock("./ModelSettingsOverlay", () => ({
  ModelSettingsOverlay: ({ scope }: { scope: string }) => {
    panels.push(`models:${scope}`);
    return <div data-testid="models-panel" />;
  },
}));
vi.mock("./VoiceSettingsOverlay", () => ({
  VoiceSettingsOverlay: ({ scope }: { scope: string }) => {
    panels.push(`voice:${scope}`);
    return <div data-testid="voice-panel" />;
  },
}));
vi.mock("../components/ApprovalRulesSettings", () => ({
  ApprovalRulesSettings: ({ scope }: { scope: string }) => {
    panels.push(`confirmations:${scope}`);
    return <div data-testid="confirmations-panel" />;
  },
}));

import { QueryUserProvider } from "../lib/query";
import { SpaceRpcProvider } from "../lib/space-rpc";
import type { SpaceSetting } from "@mycellios/contracts";
import { SpaceSettingOverrides } from "./SpaceSettingOverrides";

let container: HTMLDivElement;
let root: Root;

async function render(setting: SpaceSetting = "models") {
  const children = <SpaceSettingOverrides setting={setting} onClose={() => undefined} onRequestLeave={(next) => next()}>
    <div data-testid="account-panel" />
  </SpaceSettingOverrides>;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <QueryUserProvider value="user">
          <SpaceRpcProvider spaceId="space-a">{children}</SpaceRpcProvider>
        </QueryUserProvider>
      </QueryClientProvider>,
    );
  });
}

const panel = (name: string) => container.querySelector(`[data-testid="${name}-panel"]`);
const restore = () => [...container.querySelectorAll("button")].find((item) => item.textContent === "Use account defaults");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  panels.length = 0;
  spaceSettings.overrides.mockReset();
  spaceSettings.setOverride.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("shows the account's own panel when the personal Space customizes nothing", async () => {
  spaceSettings.overrides.mockResolvedValue(["voice"]);
  await render("models");
  await vi.waitFor(() => expect(panel("account")).not.toBeNull());
  expect(restore()).toBeUndefined();
  expect(panels).toEqual([]);
});

it("edits the copy in effect and returns to the account defaults", async () => {
  spaceSettings.overrides.mockResolvedValue(["voice"]);
  spaceSettings.setOverride.mockResolvedValue([]);
  await render("voice");
  await vi.waitFor(() => expect(panel("voice")).not.toBeNull());
  expect(panel("account")).toBeNull();
  expect(new Set(panels)).toEqual(new Set(["voice:space"]));
  // The calls go to the space these settings are bound to.
  expect(rpcForSpace).toHaveBeenCalledWith("space-a");
  await act(async () => restore()!.click());
  expect(spaceSettings.setOverride).toHaveBeenCalledExactlyOnceWith({ setting: "voice", enabled: false });
  await vi.waitFor(() => expect(panel("account")).not.toBeNull());
  expect(panel("voice")).toBeNull();
});

it("keeps the customized settings when returning to the defaults fails", async () => {
  spaceSettings.overrides.mockResolvedValue(["models"]);
  spaceSettings.setOverride.mockRejectedValue(new Error("Could not save this"));
  await render();
  await vi.waitFor(() => expect(restore()).toBeDefined());
  await act(async () => restore()!.click());
  await vi.waitFor(() => expect(container.querySelector('[role="alert"]')?.textContent).toBe("Could not save this"));
  expect(panel("models")).not.toBeNull();
});

it("offers neither copy until it knows which one is in effect", async () => {
  spaceSettings.overrides.mockReturnValue(new Promise(() => undefined));
  await render("models");
  expect(panel("account")).toBeNull();
  expect(panel("models")).toBeNull();
});

it("retries instead of showing the account panel when the check fails", async () => {
  spaceSettings.overrides.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(["models"]);
  await render("models");
  await vi.waitFor(() => expect(container.querySelector('[role="alert"]')).not.toBeNull());
  expect(panel("account")).toBeNull();
  await act(async () => [...container.querySelectorAll("button")].find((item) => item.textContent === "Retry")?.click());
  await vi.waitFor(() => expect(panel("models")).not.toBeNull());
});
