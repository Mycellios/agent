// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";

interface SessionState {
  isPending: boolean;
  data: { user: { id: string } } | null;
  error: null;
}

const signedIn: SessionState = { isPending: false, data: { user: { id: "user-1" } }, error: null };
const capability = vi.hoisted(() => ({
  enabled: false,
  boardLoaded: vi.fn(),
  screen: vi.fn(async () => ({ ok: true })),
  session: null as SessionState | null,
  authMounts: 0,
}));
vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
}));
vi.mock("./lib/bootstrap", () => ({
  getTicketBoardEnabled: () => capability.enabled,
  subscribeTicketBoardEnabled: () => () => {},
}));
vi.mock("./lib/auth", () => ({
  authClient: {
    useSession: () => ({ ...(capability.session ?? signedIn), refetch: vi.fn() }),
  },
}));
vi.mock("./pages/Auth", async () => {
  const { useEffect } = await import("react");
  return {
    AuthPage: ({ mode }: { mode: string }) => {
      useEffect(() => {
        capability.authMounts += 1;
      }, []);
      return <div>Auth {mode}</div>;
    },
  };
});
vi.mock("./lib/remote-images-preference", () => ({
  getRemoteImagesEnabled: () => false,
  subscribeRemoteImages: () => () => {},
}));
vi.mock("./lib/performance", () => ({ markOnce: () => {}, markAfterPaint: () => {} }));
vi.mock("./lib/rpc", () => ({ rpc: { analytics: { screen: capability.screen } } }));
vi.mock("./components/SubscriptionGate", () => ({
  SubscriptionGate: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./pages/Shell", () => ({ ShellPage: () => <div>Shell</div> }));
vi.mock("./pages/Board", () => {
  capability.boardLoaded();
  return { BoardPage: () => <div>Board page</div> };
});
vi.mock("./pages/guest/GuestEntry", () => ({
  GuestEntry: () => <div>Guest entry</div>,
  guestShellPath: (pathname: string) => /^\/app(\/[^/]+)?\/?$/.test(pathname) && !/^\/app\/(artifacts|board|g)\/?$/.test(pathname),
}));
vi.mock("./pages/IntegrationSetup", () => ({ IntegrationSetupPage: () => null }));
vi.mock("./pages/McpOAuthCallback", () => ({ McpOAuthCallbackPage: () => null }));

import { App } from "./App";
import { GENERAL_PREFERENCES_KEY, setGeneralPreferences } from "./lib/general-preferences";
beforeEach(() => { localStorage.removeItem(GENERAL_PREFERENCES_KEY); capability.screen.mockClear(); });

it.each([
  signedIn,
  { isPending: true, data: null, error: null },
  { isPending: false, data: null, error: null },
])(
  "closes the integration callback without loading the app or requiring a web session (%j)",
  async (session) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const close = vi.spyOn(window, "close").mockImplementation(() => {});
    window.history.replaceState(null, "", "/integrations/callback?status=success");
    capability.session = session;
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <MemoryRouter>
            <App />
          </MemoryRouter>,
        ),
      );
      expect(close).toHaveBeenCalledOnce();
      expect(container.textContent).toBe("You can close this window.");
      expect(container.querySelector("[data-rakazo-app-state]")).toBeNull();
    } finally {
      await act(async () => root.unmount());
      close.mockRestore();
      capability.session = null;
      window.history.replaceState(null, "", "/");
      vi.unstubAllGlobals();
    }
  },
);

it("takes the deletion link through sign-in to the profile alone", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  function LocationProbe() {
    const { pathname, search } = useLocation();
    return <output>{pathname + search}</output>;
  }
  const render = async (entry: string) => {
    await act(async () => root.render(
      <MemoryRouter key={entry} basename="/agent" initialEntries={[entry]}>
        <App />
        <LocationProbe />
      </MemoryRouter>,
    ));
    return container.querySelector("output")?.textContent;
  };
  try {
    capability.session = { isPending: false, data: null, error: null };
    const entry = "/agent/?delete-account=1&next=dev-pair&settings=models&token=ignored";
    expect(await render(entry)).toBe("/sign-in?next=profile");
    expect(container.textContent).toContain("Auth in");
    capability.session = signedIn;
    expect(await render(entry)).toBe("/app?settings=profile");
    expect(container.textContent).toContain("Shell");
    expect(await render("/agent/?delete-account=1")).toBe("/app?settings=profile");
    expect(await render("/agent/app?delete-account=1")).toBe("/app?settings=profile");
    expect(await render("/agent/?delete-account=0")).toBe("/app");
  } finally {
    capability.session = null;
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("loads the board chunk only after bootstrap enables the route", async () => {
  localStorage.setItem(GENERAL_PREFERENCES_KEY, JSON.stringify({ productAnalytics: true }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = () => (
    <MemoryRouter initialEntries={["/app/board"]}>
      <App />
    </MemoryRouter>
  );
  try {
    await act(async () => root.render(render()));
    expect(container.textContent).toBe("Shell");
    expect(capability.screen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ screen: "board", surface: "web", linkAccount:false, installationId:expect.any(String) }));
    expect(capability.boardLoaded).not.toHaveBeenCalled();
    capability.enabled = true;
    await act(async () => {
      root.render(render());
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(capability.boardLoaded).toHaveBeenCalledOnce();
    expect(container.textContent).toBe("Board page");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("offers guest entry on the bare /app a hosted /agent redirects to, never on deeper routes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  capability.session = { isPending: false, data: null, error: null };
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = async (path: string) => {
    await act(async () => {
      root.render(<MemoryRouter key={path} initialEntries={[path]}><App /></MemoryRouter>);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  try {
    await render("/app");
    expect(container.textContent).toBe("Guest entry");
    await render("/");
    expect(container.textContent).toBe("Guest entry");
    // The guest shell covers its one Mico; other Agent pages keep sign-in.
    await render("/app/bot-1");
    expect(container.textContent).toBe("Guest entry");
    await render("/app/artifacts");
    expect(container.textContent).toBe("Auth in");
    capability.session = signedIn;
    await render("/app");
    expect(container.textContent).toBe("Shell");
  } finally {
    capability.session = null;
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps the sign-in page mounted while a signed-out session refetches", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const render = async (session: SessionState) => {
    capability.session = session;
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/sign-in"]}>
          <App />
        </MemoryRouter>,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  try {
    capability.authMounts = 0;
    await render({ isPending: false, data: null, error: null });
    expect(container.textContent).toBe("Auth in");
    // Better Auth refetches a null session when the tab regains focus.
    await render({ isPending: true, data: null, error: null });
    expect(container.textContent).toBe("Auth in");
    await render({ isPending: false, data: null, error: null });
    expect(container.textContent).toBe("Auth in");
    expect(capability.authMounts).toBe(1);
  } finally {
    capability.session = null;
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each(["throw", "reject"])(
  "keeps screen reporting failures out of the app error boundary (%s)",
  async (mode) => {
    localStorage.setItem(GENERAL_PREFERENCES_KEY, JSON.stringify({ productAnalytics: true }));
    if (mode === "throw")
      capability.screen.mockImplementationOnce(() => {
        throw new Error("analytics unavailable");
      });
    else capability.screen.mockRejectedValueOnce(new Error("analytics unavailable"));
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      await act(async () =>
        root.render(
          <MemoryRouter initialEntries={["/app"]}>
            <App />
          </MemoryRouter>,
        ),
      );
      expect(container.textContent).toBe("Shell");
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  },
);

it("reports screen usage only after the device explicitly opts in", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const div = document.createElement("div"), root = createRoot(div);
  try {
    await act(async () => root.render(<MemoryRouter initialEntries={["/app"]}><App /></MemoryRouter>));
    expect(capability.screen).not.toHaveBeenCalled();
    await act(async () => setGeneralPreferences({ productAnalytics: true }));
    expect(capability.screen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ screen: "home", surface: "web", linkAccount:false, installationId:expect.any(String) }));
    await act(async () => setGeneralPreferences({ productAnalytics: false }));
    expect(capability.screen).toHaveBeenCalledTimes(1);
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals(); }
});

it("does not transfer account analytics consent to a different signed-in account",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  localStorage.setItem(GENERAL_PREFERENCES_KEY,JSON.stringify({productAnalytics:true,analyticsAccountId:"user-1"}));
  const div=document.createElement("div"),root=createRoot(div);
  const view=()=> <MemoryRouter initialEntries={["/app"]}><App/></MemoryRouter>;
  try {
    capability.session=signedIn;await act(async()=>root.render(view()));
    expect(capability.screen).toHaveBeenLastCalledWith(expect.objectContaining({linkAccount:true}));
    capability.session={...signedIn,data:{user:{id:"user-2"}}};await act(async()=>root.render(view()));
    expect(capability.screen).toHaveBeenLastCalledWith(expect.objectContaining({linkAccount:false}));
    expect(capability.screen).toHaveBeenLastCalledWith(expect.not.objectContaining({email:expect.anything()}));
  } finally {await act(async()=>root.unmount());capability.session=null;vi.unstubAllGlobals();}
});
