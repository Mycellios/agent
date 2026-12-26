// @vitest-environment jsdom
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@mycellios/ui-web", () => ({
  Button: ({ variant: _variant, ...props }: ComponentProps<"button"> & { variant?: string }) => (
    <button type="button" {...props} />
  ),
}));
const { spaces, download } = vi.hoisted(() => ({ spaces: { export: vi.fn() }, download: vi.fn() }));
vi.mock("../lib/rpc", () => {
  const client = { spaces };
  return { rpc: client, rpcForSpace: () => client, createSpaceRpc: () => client, selectedSpaceId: () => null };
});
vi.mock("../lib/artifact-open", () => ({ downloadArtifactBytes: download }));

import { SpaceExportSection } from "./SpaceExportSection";

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<SpaceExportSection spaceId="home" />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const exportMicos = () => act(async () => container.querySelector("button")!.click());

it("downloads the account's Micos and says when the export is incomplete", async () => {
  spaces.export.mockResolvedValueOnce({ exportedAt: "2026-11-28T10:00:00.000Z", complete: false });
  expect(container.querySelector("button")!.textContent).toBe("Export account Micos");
  await exportMicos();
  expect(spaces.export).toHaveBeenCalledWith({ spaceId: "home" });
  expect(download).toHaveBeenCalledOnce();
  const [name, type, bytes] = download.mock.calls[0]!;
  expect([name, type]).toEqual(["mycellios-account-2026-11-28.json", "application/json"]);
  expect(JSON.parse(new TextDecoder().decode(bytes))).toMatchObject({ complete: false });
  expect(container.querySelector('[role="status"]')?.textContent).toContain("some older messages");
});

it("shows the server's refusal instead of downloading", async () => {
  spaces.export.mockRejectedValueOnce(new Error("Only the Space's owner can export it."));
  await exportMicos();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Only the owner can export this data.");
  expect(download).not.toHaveBeenCalled();
});
