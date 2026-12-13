// @vitest-environment jsdom
import type { DesktopInstalledHostedApp, HostedWebCard, MycelliosDesktop } from "@mycellios/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((text, part, index) => text + part + (index < values.length ? String(values[index]) : ""), ""),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
import { DesktopHostedAppsError, HostedAppDesktopActions, InstalledHostedApps, useDesktopHostedApps } from "./DesktopHostedApps";

const SITE = "6f9b2a1c-0d3e-4f5a-8b7c-9d0e1f2a3b4c";
const site = {
  id: SITE, slug: "radar", title: "Radar", published: true,
  coverPath: "mycellios-cover.png", coverRevisionId: "00000000-0000-4000-8000-000000000002",
} as HostedWebCard;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let installed: DesktopInstalledHostedApp[];
const bridge = {
  list: vi.fn(async () => ({ apps: installed, shortcuts: true })),
  install: vi.fn(async () => {
    installed = [{ account: "owner", space: "space-a", siteId: SITE, title: "Radar", iconDigest: null }];
    return installed[0]!;
  }),
  uninstall: vi.fn(async () => { installed = []; }),
  open: vi.fn(async () => undefined),
};

function Harness() {
  const desktop = useDesktopHostedApps("space-a");
  return <>
    <HostedAppDesktopActions desktop={desktop} site={site} spaceId="space-a" />
    <InstalledHostedApps desktop={desktop} />
    <DesktopHostedAppsError desktop={desktop} />
  </>;
}

async function render() {
  await act(async () => {
    root.render(<Harness />);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}
const button = (name: string) =>
  [...host.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent)?.trim() === name);
async function click(name: string) {
  await act(async () => {
    button(name)!.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  installed = [];
  for (const fn of Object.values(bridge)) fn.mockClear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete window.mycelliosDesktop;
  vi.unstubAllGlobals();
});

it("shows nothing outside Desktop", async () => {
  await render();
  expect(host.textContent).toBe("");
});

it("opens, installs with the published cover and removes an app inside Desktop", async () => {
  window.mycelliosDesktop = { hostedApps: bridge } as unknown as MycelliosDesktop;
  await render();
  expect(host.querySelector(".hw-installed")).toBeNull();
  await click("Open as app");
  expect(bridge.open).toHaveBeenCalledWith({ space: "space-a", siteId: SITE });
  await click("Install");
  expect(bridge.install).toHaveBeenCalledWith({
    space: "space-a", siteId: SITE, title: "Radar",
    cover: { slug: "radar", revisionId: "00000000-0000-4000-8000-000000000002", path: "mycellios-cover.png" },
  });
  expect(host.querySelector(".hw-installed")?.textContent).toContain("Radar");
  expect(button("Install")).toBeUndefined();
  await click("Remove Radar");
  expect(bridge.uninstall).toHaveBeenCalledWith({ space: "space-a", siteId: SITE });
  expect(host.querySelector(".hw-installed")).toBeNull();
});

it("explains a failed open without claiming success", async () => {
  window.mycelliosDesktop = { hostedApps: { ...bridge, open: vi.fn(async () => { throw new Error("x"); }) } } as unknown as MycelliosDesktop;
  await render();
  await click("Open as app");
  expect(host.querySelector("[role=alert]")?.textContent).toBe("The app window could not be opened. Try again.");
  expect(button("Open as app")!.disabled).toBe(false);
});
