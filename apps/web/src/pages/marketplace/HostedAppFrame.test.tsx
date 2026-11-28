// @vitest-environment jsdom
import { act, type ReactNode, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
}));
import { HOSTED_WEB_VIEW_EXPIRED_MESSAGE, relativeAppPage, useFrameSource } from "./HostedAppFrame";

const SITE = { id: "site", slug: "shared", role: "view" as const, visibility: undefined };
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let open: ReturnType<typeof vi.fn>;
let issued = 0;
const address = (minutes = 30) => {
  issued += 1;
  return {
    path: `/api/web-view/token-${issued}/`,
    expiresAt: new Date(Date.now() + minutes * 60_000).toISOString(),
  };
};

function Harness() {
  const frame = useRef<HTMLIFrameElement>(null);
  const source = useFrameSource(SITE, { open } as never, frame);
  return (
    <>
      <iframe ref={frame} title="app" src={typeof source === "object" ? source.path : undefined} />
      <output>{typeof source === "object" ? source.path : source}</output>
    </>
  );
}
const shown = () => host.querySelector("output")!.textContent;
const flush = () => act(async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
});
async function report(path: unknown) {
  const frame = host.querySelector("iframe")!;
  await act(async () => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: HOSTED_WEB_VIEW_EXPIRED_MESSAGE, path },
        source: frame.contentWindow,
      }),
    );
  });
  await flush();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  issued = 0;
  open = vi.fn(async () => address());
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("viewer address renewal", () => {
  it("renews shortly before expiry without touching the frame, then reopens the same page", async () => {
    await act(async () => root.render(<Harness />));
    await flush();
    expect(shown()).toMatch(/token-1\/$/);
    expect(open).toHaveBeenCalledTimes(1);
    // 28 minutes in, a fresh address is fetched in the background; the frame keeps its page.
    await act(async () => vi.advanceTimersByTime(28 * 60_000 + 1));
    await flush();
    expect(open).toHaveBeenCalledTimes(2);
    expect(shown()).toMatch(/token-1\/$/);
    // After expiry, a link inside the app reports the expired address and the page it wanted.
    await act(async () => vi.advanceTimersByTime(3 * 60_000));
    await report("notes/list.html?tab=2");
    expect(open).toHaveBeenCalledTimes(2);
    expect(shown()).toMatch(/token-2\/notes\/list\.html\?tab=2$/);
  });

  it("retries an address refused before its expiry once, then reports the failure", async () => {
    await act(async () => root.render(<Harness />));
    await flush();
    await report("index.html");
    expect(open).toHaveBeenCalledTimes(2);
    expect(shown()).toMatch(/token-2\/index\.html$/);
    await report("index.html");
    expect(open).toHaveBeenCalledTimes(2);
    expect(shown()).toBe("failed");
  });

  it("ignores reports from other windows and unsafe page paths", async () => {
    await act(async () => root.render(<Harness />));
    await flush();
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", { data: { type: HOSTED_WEB_VIEW_EXPIRED_MESSAGE }, source: window }),
      );
    });
    await flush();
    expect(open).toHaveBeenCalledTimes(1);
    await report("../../api/rpc");
    expect(shown()).toMatch(/token-2\/$/);
  });
});

describe("relativeAppPage", () => {
  it("keeps relative app pages and their query, and drops everything else", () => {
    expect(relativeAppPage("notes/list.html?tab=2")).toBe("notes/list.html?tab=2");
    expect(relativeAppPage("dir/")).toBe("dir/");
    expect(relativeAppPage("")).toBe("");
    for (const bad of ["/api/rpc", "../x.html", "a/./b", "a//b", "https://x.test/", "a\\b", "a.html?x#y", 3, null])
      expect(relativeAppPage(bad)).toBe("");
  });
});
