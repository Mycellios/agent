// Before any schema module: keeps Zod from probing eval, which the CSP reports.
import "./lib/zod-config";
// Before other modules read storage: copies storage saved under the legacy key names before any module reads it.
import "./lib/legacy-storage";
// Before monitoring: removes an identity provider's return (and any session it carries) from the address.
import "./lib/identity-link-return";
import { installFocusInput } from "./lib/focus-input";
import { syncNativeLogo } from "./lib/logo-preference";
import { installActionSounds } from "./lib/reply-sound";
import "./lib/i18n";
import { applyGeneralPreferences, subscribeGeneralPreferences } from "./lib/general-preferences";
import { installAndroidHost, isAndroidHost } from "./lib/android-host";
import { isStoreApp } from "./lib/store-app";
import "./monitoring-bootstrap";
import "./lib/native-pc-bootstrap";
import { Toaster, TooltipProvider } from "@mycellios/ui-web";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, useEffect, useLayoutEffect, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BrowserRouter, useLocation } from "react-router-dom";
import { App } from "./App";
import { DesktopUpdatesProvider } from "./components/DesktopUpdates";
import { I18nBootstrap } from "./components/I18nBootstrap";
import { WebUpdates } from "./components/WebUpdates";
import { applyUiDirection } from "./lib/apply-ui-direction";
import { appBasePath } from "./lib/app-path";
import { clientUpdates } from "./lib/client-update";
import { reportCaughtReactError } from "./lib/monitoring";
import { markAfterPaint, markOnce } from "./lib/performance";
import { installPreloadRecovery } from "./lib/preload-recovery";
import { queryClient } from "./lib/query";
import { applyInterfaceSize } from "./lib/interface-size";
import { applyUiAppearance, watchSystemAppearance } from "./lib/ui-appearance";
import { installBrowserPanelAppearance } from "./lib/browser-panel-appearance";
import { resolveUiLocale } from "./lib/ui-locale";
import { registerServiceWorker } from "./pwa/register";
import "./styles.css";
import "./browser-panel-appearance.css";

const iosDevice = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const iosStandalone = iosDevice && (
  (navigator as Navigator & { standalone?: boolean }).standalone === true ||
  window.matchMedia("(display-mode: standalone)").matches
);
document.documentElement.toggleAttribute("data-ios-standalone", iosStandalone);

markOnce("rk:renderer:module-evaluated");
const removePreloadRecovery = installPreloadRecovery();
import.meta.hot?.dispose(removePreloadRecovery);
const removeFocusInput = installFocusInput();
import.meta.hot?.dispose(removeFocusInput);
installAndroidHost();
if (isStoreApp()) document.documentElement.dataset.storePurchases = "hidden";
const packagedStore = import.meta.env.VITE_STORE_PACKAGE === "android";
if (!packagedStore && !isAndroidHost()) { clientUpdates().install(); registerServiceWorker(); }
applyUiDirection(resolveUiLocale());
applyUiAppearance();
const removeBrowserPanelAppearance = installBrowserPanelAppearance();
import.meta.hot?.dispose(removeBrowserPanelAppearance);
applyInterfaceSize();
applyGeneralPreferences();
const removeActionSounds = installActionSounds();
import.meta.hot?.dispose(removeActionSounds);
void syncNativeLogo().catch(() => undefined);
const removeLogoPreference = subscribeGeneralPreferences(() => { void syncNativeLogo().catch(() => undefined); });
import.meta.hot?.dispose(removeLogoPreference);

function PerformanceProbe() {
  useLayoutEffect(() => {
    markOnce("rk:renderer:first-react-commit");
    markAfterPaint("rk:renderer:first-react-painted");
  }, []);
  return null;
}

/** A route change is a safe moment to move onto a newer deployment. */
function ClientUpdateOnNavigate() {
  const { pathname } = useLocation();
  const previous = useRef(pathname);
  useEffect(() => {
    if (pathname === previous.current) return;
    previous.current = pathname;
    clientUpdates().navigated();
  }, [pathname]);
  return null;
}

function AppearanceSync() {
  useEffect(() => watchSystemAppearance(), []);
  return null;
}

// HMR can re-evaluate the entry module. A second React root on the same DOM
// container corrupts updates and can strand the page on its loading screen.
const root: Root = import.meta.hot?.data.mycelliosRoot ??
  createRoot(document.getElementById("root")!, { onCaughtError: reportCaughtReactError });
if (import.meta.hot) import.meta.hot.data.mycelliosRoot = root;
root.render(
  <StrictMode>
    <PerformanceProbe />
    <AppearanceSync />
    <I18nBootstrap>
      {/* Router state updates must not be transitions: under sustained urgent
          updates (SSE churn while a run streams) a pending navigation is
          preempted indefinitely — useSearchParams/useParams then keep serving
          the stale location, so deep links (?m=) and thread switches never
          land while the URL already moved. */}
      <BrowserRouter basename={appBasePath()} useTransitions={false}>
        {!packagedStore && <ClientUpdateOnNavigate />}
        <QueryClientProvider client={queryClient}>
          <DesktopUpdatesProvider>
            <TooltipProvider>
              <App />
            </TooltipProvider>
            <Toaster />
            {!packagedStore && <WebUpdates />}
          </DesktopUpdatesProvider>
        </QueryClientProvider>
      </BrowserRouter>
    </I18nBootstrap>
  </StrictMode>,
);

