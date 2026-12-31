// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  card: vi.fn(),
  data: { get: vi.fn(), set: vi.fn(), delete: vi.fn(), list: vi.fn() },
  files: { status: vi.fn() },
  spaces: [] as (string | null)[],
}));
const store = vi.hoisted(() => ({ enabled: true }));
vi.mock("../../lib/rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/rpc")>()),
  selectedSpaceId: () => "space",
  createSpaceRpc: (space: string | null) => { api.spaces.push(space); return { webs: api }; },
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../lib/hifa-store", () => ({ hifaStoreEnabled: () => store.enabled }));
import { HostedAppRunPage } from "./HostedAppRun";

const SITE = "6f9b2a1c-0d3e-4f5a-8b7c-9d0e1f2a3b4c";
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  api.card.mockReset();
  api.spaces.length = 0;
  store.enabled = true;
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function open(path: string) {
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/app/run/:siteId" element={<HostedAppRunPage />} />
        </Routes>
      </MemoryRouter>,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

it("renders only the published revision in the opaque sandbox, without the Store chrome", async () => {
  api.card.mockResolvedValue({
    id: SITE,
    slug: "radar",
    title: "Radar",
    capabilities: ["downloads", "storage"],
  });
  await open(`/app/run/${SITE}`);
  expect(api.card).toHaveBeenCalledWith({ id: SITE });
  const frame = host.querySelector("iframe")!;
  expect(frame.getAttribute("src")).toMatch(/\/api\/published-webs\/radar\/$/);
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts allow-downloads");
  expect(frame.getAttribute("sandbox")).not.toContain("allow-same-origin");
  expect(host.querySelectorAll("button")).toHaveLength(0);
});

it("shows nothing for unpublished, inaccessible, malformed or paused apps", async () => {
  api.card.mockResolvedValue(null);
  await open(`/app/run/${SITE}`);
  expect(host.querySelector("iframe")).toBeNull();
  expect(host.querySelector('[role="alert"]')).toBeTruthy();

  api.card.mockClear();
  await open("/app/run/not-an-id");
  expect(api.card).not.toHaveBeenCalled();
  expect(host.querySelector("iframe")).toBeNull();

  store.enabled = false;
  await open(`/app/run/${SITE.replace("6f", "7f")}`);
  expect(api.card).not.toHaveBeenCalled();
});

it("keeps a failed read retryable instead of reporting the app as missing", async () => {
  api.card.mockRejectedValueOnce(new Error("FORBIDDEN"));
  await open(`/app/run/${SITE}`);
  expect(host.querySelector("iframe")).toBeNull();
  const retry = host.querySelector("button")!;
  api.card.mockResolvedValue({ id: SITE, slug: "radar", title: "Radar", capabilities: [] });
  await act(async () => {
    retry.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(host.querySelector("iframe")?.getAttribute("sandbox")).toBe("allow-scripts");
});

it("pins a Desktop app window to the Space it names and ignores an invalid one", async () => {
  api.card.mockResolvedValue(null);
  await open(`/app/run/${SITE}?space=space-b`);
  expect(api.spaces).toEqual(["space-b"]);
  await act(async () => root.unmount());
  root = createRoot(host);
  api.spaces.length = 0;
  await open(`/app/run/${SITE}?space=..%2Fother`);
  expect(api.spaces).toEqual(["space"]);
});

it("names the window after the app and gives the account title back on leaving", async () => {
  document.title = "Mycellios";
  api.card.mockResolvedValue({ id: SITE, slug: "radar", title: "Radar", capabilities: [] });
  await open(`/app/run/${SITE}`);
  expect(document.title).toBe("Radar");
  await act(async () => root.render(null));
  expect(document.title).toBe("Mycellios");
});
