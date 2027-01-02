import { startEventAgentPresence } from "./lib/event-agent-presence";
import { demoApi } from "./lib/event-demo";
import { eventAgentContext, leaveEventAgent } from "./lib/event-demo-agent";
import { getGeneralPreferences, useGeneralPreferences } from "./lib/general-preferences";
import { analyticsInstallationId } from "./lib/analytics-installation";
import { StartupScreen } from "./components/StartupScreen";
import { Trans, useLingui } from "@lingui/react/macro";
import type { LinkFavicons } from "@mycellios/chat-ui/web";
import { LinkFaviconsContext, RemoteImagesContext } from "@mycellios/chat-ui/web";
import { analyticsScreen } from "@mycellios/core";
import { Button } from "@mycellios/ui-web";
import {
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Navigate, Outlet, Route, Routes, useLocation, useSearchParams } from "react-router-dom";
import { LoadingState } from "./components/ai/primitives";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { PageLoading } from "./components/PageLoading";
import { SubscriptionGate } from "./components/SubscriptionGate";
import { isStoreApp } from "./lib/store-app";
import { appPath, appRoute } from "./lib/app-path";
import { signInDestination, signInNextFor } from "./lib/sign-in-next";
import { authClient } from "./lib/auth";
import { getTicketBoardEnabled, subscribeTicketBoardEnabled } from "./lib/bootstrap";
import { desktopBridge } from "./lib/desktop";
import { identifyMonitoringUser } from "./lib/monitoring";
import { markAfterPaint, markOnce } from "./lib/performance";
import { lazyComponent } from "./lib/preload-recovery";
import { QueryUserProvider, setQueryUser } from "./lib/query";
import { getRemoteImagesEnabled, subscribeRemoteImages } from "./lib/remote-images-preference";
import { rpc } from "./lib/rpc";
import {
  holdAnonymousGate,
  holdUnreachableGate,
  sessionGate,
  sessionRetryDelayMs,
  showSessionUnavailable,
} from "./lib/session-gate";
import { completeSsoCallback, SSO_CALLBACK_PATH } from "./lib/sso-flow";
import { IntegrationCallbackPage } from "./pages/IntegrationCallback";
import { IntegrationSetupPage } from "./pages/IntegrationSetup";
import { McpOAuthCallbackPage } from "./pages/McpOAuthCallback";
import { QuickAskPage } from "./pages/QuickAsk";
import { ShellPage } from "./pages/Shell";
import { GuestEntry, guestShellPath } from "./pages/guest/GuestEntry";
import { leaveGuestMode } from "./lib/guest-mode";
import { eventDemoRoute } from "./lib/event-demo";

const EventDemoPage = lazyComponent(() => import("./pages/demo/EventDemo").then(module => module.EventDemoPage));

const DevPairPage = lazyComponent(() => import("./pages/DevPair").then((module) => module.DevPairPage));
const AuthPage = lazyComponent(() => import("./pages/Auth").then((module) => module.AuthPage));
const QaSignInPage = lazyComponent(() =>
  import("./pages/QaSignIn").then((module) => module.QaSignInPage),
);
const PasswordResetPage = lazyComponent(() =>
  import("./pages/Auth").then((module) => module.PasswordResetPage),
);
const OnboardingPage = lazyComponent(() =>
  import("./pages/Onboarding").then((module) => module.OnboardingPage),
);
const ArtifactsPage = lazyComponent(() =>
  import("./pages/Artifacts").then((module) => module.ArtifactsPage),
);
const BoardPage = lazyComponent(() => import("./pages/Board").then((module) => module.BoardPage));
const HostedAppRunPage = lazyComponent(() =>
  import("./pages/marketplace/HostedAppRun").then((module) => module.HostedAppRunPage),
);

function SsoCallbackPage() {
  useEffect(() => {
    completeSsoCallback();
  }, []);
  return null;
}

// Link icons come from our API, which fetches and caches them; the browser never asks the site.
const linkFavicons: LinkFavicons = {
  load: (origin) => rpc.links.favicon({ origin }),
};

export function App() {
  const demo = eventDemoRoute(appRoute(window.location.pathname));
  const loadRemoteImages = useSyncExternalStore(
    subscribeRemoteImages,
    getRemoteImagesEnabled,
    () => false,
  );
  return (
    <RemoteImagesContext.Provider value={loadRemoteImages}>
      <LinkFaviconsContext.Provider value={linkFavicons}>
        <ErrorBoundary fallback={<AppFailed />}>
          {demo ? <Suspense fallback={<PageLoading />}><EventDemoPage id={demo.id} presenter={demo.presenter} /></Suspense> : appRoute(window.location.pathname) === SSO_CALLBACK_PATH ? (
            <SsoCallbackPage />
          ) : appRoute(window.location.pathname) === "/integrations/callback" ? (
            <IntegrationCallbackPage />
          ) : (
            <SessionApp />
          )}
        </ErrorBoundary>
      </LinkFaviconsContext.Provider>
    </RemoteImagesContext.Provider>
  );
}

function EventAccessEnded() {
  const { t } = useLingui();
  return <main className="grid h-dvh place-items-center bg-background p-6 text-center"><div className="max-w-sm space-y-4">
    <h1 className="text-xl font-medium">{t`Your temporary access has ended`}</h1>
    <p className="text-sm text-muted-foreground">{t`Sign in with your own account to keep using Mycellios.`}</p>
    <Button onClick={() => { leaveEventAgent(); window.location.assign(appPath("/sign-in")); }}>{t`Sign in`}</Button>
  </div></main>;
}

function SessionApp() {
  const [searchParams] = useSearchParams();
  const signInTarget = signInDestination(searchParams.get("next"));
  const ticketBoardEnabled = useSyncExternalStore(
    subscribeTicketBoardEnabled,
    getTicketBoardEnabled,
    () => false,
  );
  const session = authClient.useSession();
  const demo = eventAgentContext();
  const [demoExpired, setDemoExpired] = useState(false);
  useEffect(() => {
    if (!demo) return;
    return startEventAgentPresence(() => demoApi(demo.id).session(), () => setDemoExpired(true));
  }, [demo?.id]);
  useEffect(() => {
    if (!demo) return;
    const timer = window.setTimeout(() => setDemoExpired(true), Math.max(0, demo.endsAt - Date.now()));
    return () => clearTimeout(timer);
  }, [demo?.endsAt]);
  const location = useLocation();
  const pathname = location.pathname;
  const signInNext = signInNextFor(pathname, location.search);
  const screen = analyticsScreen(pathname);
  const analyticsUserId = session.data?.user.id;
  const { productAnalytics, analyticsAccountId } = useGeneralPreferences();
  const lastScreen = useRef<string | undefined>(undefined);
  useEffect(() => {
    // A pending session is not a sign-out; startup already tagged the signed-in user.
    if (session.isPending) return;
    void identifyMonitoringUser(Boolean(analyticsUserId));
  }, [analyticsUserId, session.isPending]);
  useEffect(() => {
    if (isStoreApp() || !analyticsUserId || !productAnalytics) {
      lastScreen.current = undefined;
      return;
    }
    if (!screen) return;
    const linkAccount=analyticsAccountId===analyticsUserId;
    const key = `${analyticsUserId}:${linkAccount}:${screen}`;
    if (lastScreen.current === key) return;
    lastScreen.current = key;
    let current = true;
    void Promise.resolve()
      .then(() => current && getGeneralPreferences().productAnalytics ? rpc.analytics.screen({ screen, surface: desktopBridge() ? "desktop" : "web", installationId:analyticsInstallationId(), linkAccount:getGeneralPreferences().analyticsAccountId===analyticsUserId }) : undefined)
      .catch(() => undefined);
    return () => { current = false; };
  }, [analyticsUserId, screen, productAnalytics, analyticsAccountId]);
  // Guest mode lasts only inside the guest shell (and the entry that leads to it).
  const signedInUser = session.data?.user;
  useLayoutEffect(() => {
    if (signedInUser || (pathname !== "/" && !guestShellPath(pathname))) leaveGuestMode();
  }, [signedInUser, pathname]);
  const gate = sessionGate(session);
  useEffect(() => {
    if (gate === "authenticated" || gate === "anonymous") setQueryUser(analyticsUserId ?? null);
  }, [gate, analyticsUserId]);
  const [holdingUnreachable, setHoldingUnreachable] = useState(false);
  const nextHolding = holdUnreachableGate(gate, holdingUnreachable);
  if (nextHolding !== holdingUnreachable) setHoldingUnreachable(nextHolding);
  const [holdingAnonymous, setHoldingAnonymous] = useState(false);
  const nextHoldingAnonymous = holdAnonymousGate(gate, holdingAnonymous);
  if (nextHoldingAnonymous !== holdingAnonymous) setHoldingAnonymous(nextHoldingAnonymous);

  useLayoutEffect(() => {
    if (session.isPending) return;
    markOnce("rk:renderer:session-committed");
    markAfterPaint("rk:renderer:session-painted");
  }, [session.isPending]);

  if (demo && (demoExpired || (!session.isPending && !session.error && !session.data?.user))) return <EventAccessEnded />;
  if (showSessionUnavailable(gate, nextHolding)) {
    return <SessionUnavailable refetch={session.refetch} />;
  }
  if (gate === "loading" && !nextHoldingAnonymous) {
    return appRoute(window.location.pathname).startsWith("/app") ? (
      <StartupScreen state="session-pending" />
    ) : (
      <StartupScreen state="session-pending" />
    );
  }

  const user = session.data?.user;
  // The public link only navigates. Never forward arbitrary query parameters or enter guest mode.
  if ((pathname === "/" || pathname === "/app") && searchParams.get("delete-account") === "1") {
    return <Navigate to={user ? signInDestination("profile") : "/sign-in?next=profile"} replace />;
  }
  return (
    <QueryUserProvider value={user?.id ?? null}>
      <div className="h-full" data-rakazo-app-state="ready">
        <Suspense fallback={<PageLoading />}>
          <Routes>
            <Route path="/" element={user ? <Navigate to="/app" replace /> : <GuestEntry fallback={<Navigate to="/sign-in" replace />}><Navigate to="/app" replace /></GuestEntry>} />
            <Route
              path="/sign-in"
              element={
                user ? <Navigate to={signInTarget} replace /> : <AuthPage key="in" mode="in" />
              }
            />
            <Route
              path="/sign-up"
              element={
                user ? <Navigate to="/onboarding" replace /> : <AuthPage key="up" mode="up" />
              }
            />
            <Route
              path="/forgot-password"
              element={
                user ? <Navigate to="/app" replace /> : <AuthPage key="forgot" mode="forgot" />
              }
            />
            {/* Release QA account only; the API refuses every other account and answers 404 when unset. */}
            <Route
              path="/qa-sign-in"
              element={user ? <Navigate to="/app" replace /> : <QaSignInPage />}
            />
            <Route path="/reset-password" element={<PasswordResetPage />} />
            <Route path="/quick-ask" element={<QuickAskPage />} />
            {/* Project invitations sent by earlier versions. */}
            <Route path="/join" element={<Navigate to="/app" replace />} />
            <Route
              path="/mcp/oauth/callback"
              element={user ? <McpOAuthCallbackPage /> : <Navigate to="/sign-in" replace />}
            />
            <Route
              path="/integrations/setup"
              element={
                user ? (
                  <IntegrationSetupPage />
                ) : (
                  <Navigate to="/sign-in?next=/integrations/setup" replace />
                )
              }
            />
            <Route
              element={
                signInNext === "dev-pair" && !demo ? (
                  user ? (
                    <DevPairPage key={user.id} account={user} />
                  ) : (
                    <Navigate to="/sign-in?next=dev-pair" replace />
                  )
                ) : user ? (
                  <SubscriptionGate fallback={<PageLoading />}>
                    <Outlet />
                  </SubscriptionGate>
                ) : guestShellPath(pathname) ? (
                  // Hosted Agent sends its bare entry (/agent) to /app: a signed-out visitor there
                  // sees the shell in guest mode; GuestEntry falls back to sign-in otherwise.
                  <GuestEntry fallback={<Navigate to={signInNext ? `/sign-in?next=${signInNext}` : "/sign-in"} replace />}>
                    <Outlet />
                  </GuestEntry>
                ) : (
                  <Navigate to={signInNext ? `/sign-in?next=${signInNext}` : "/sign-in"} replace />
                )
              }
            >
              <Route path="/onboarding/:step?" element={<OnboardingPage />} />
              <Route path="/app" element={<ShellPage />} />
              <Route path="/app/g/:groupId" element={<ShellPage />} />
              <Route path="/app/artifacts" element={<ArtifactsPage />} />
              <Route path="/app/artifacts/:artifactId" element={<ArtifactsPage />} />
              {ticketBoardEnabled ? <Route path="/app/board" element={<BoardPage />} /> : null}
              <Route path="/app/run/:siteId" element={<HostedAppRunPage />} />
              <Route path="/app/:botId" element={<ShellPage />} />
            </Route>
          </Routes>
        </Suspense>
      </div>
    </QueryUserProvider>
  );
}

/**
 * A session lookup that never reached the server is not a sign-out, so the app
 * waits and retries here instead of routing to sign-in and stranding a signed-in
 * user. Better Auth only polls once a session exists, so the retry lives here.
 */
function SessionUnavailable({ refetch }: { refetch: () => Promise<void> }) {
  const { t } = useLingui();
  const [attempt, setAttempt] = useState(0);
  const [retryKey, setRetryKey] = useState(0);
  const retryImmediately = useRef(false);
  const refetchRef = useRef(refetch);
  refetchRef.current = refetch;

  useEffect(() => {
    let cancelled = false;
    const delay = retryImmediately.current ? 0 : sessionRetryDelayMs(attempt);
    retryImmediately.current = false;
    const timer = setTimeout(() => {
      void refetchRef.current().finally(() => {
        if (!cancelled) setAttempt((value) => value + 1);
      });
    }, delay);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [attempt, retryKey]);

  return (
    <div className="grid h-full place-items-center bg-background px-6 text-center">
      <div className="flex flex-col items-center">
        <LoadingState label={t`Reconnecting`} />
        <p className="mt-3 text-[13.5px] text-muted-foreground/80">
          <Trans>Can&apos;t reach the server.</Trans>
        </p>
        <div className="mt-4">
          <Button
            variant="secondary"
            onClick={() => {
              retryImmediately.current = true;
              setAttempt(0);
              setRetryKey((key) => key + 1);
            }}
          >
            <Trans>Retry now</Trans>
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Last resort for a render failure no inner boundary caught: offer a reload instead of a blank page. */
function AppFailed() {
  return (
    <div
      className="grid h-full place-items-center bg-background px-6 text-center"
      data-rakazo-app-state="failed"
    >
      <div className="flex flex-col items-center">
        <p className="text-[13.5px] text-muted-foreground/80">
          <Trans>Something went wrong. Try again.</Trans>
        </p>
        <div className="mt-4">
          <Button variant="secondary" onClick={() => window.location.reload()}>
            <Trans>Refresh</Trans>
          </Button>
        </div>
      </div>
    </div>
  );
}
