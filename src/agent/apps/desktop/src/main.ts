import { devUiPath, loadDevAsset } from "./dev-ui-request.js";
import {registerMeeting} from "./meeting.js";
import { ServerDirectory } from "./server-directory.js";
import { registerServerDirectoryIpc } from "./server-directory-ipc.js";
import { desktopAnimationRenderer } from "./animation-renderer.js";
import { LocalVoice, requireDictationOptions, requireVoiceModelKind } from "./local-voice.js";
import { LocalModels } from "./local-models.js";
import { AppBehavior } from "./app-behavior.js";
import { userDataFolder } from "./user-data-folder.js";
import { controlDigest, installationPublisher, verifyStagedPublisher, windowsUpdatePolicy, type WindowsUpdatePolicy } from "./windows-update-policy.js";
import { UpdatePreferences } from "./update-preferences.js";
import { installedFonts, validDesktopIcon } from "./appearance-settings.js";
import { installDesktopCompanions } from "./desktop-companions.js";
import { installVoiceOverlay } from "./voice-overlay.js";
import { installSystemDictation } from "./system-dictation-window.js";
import { keepCompanionAbove } from "./floating-window.js";
import { windowIcon } from "./window-icon.js";
import { RendererInterception } from "./renderer-interception.js";
import { FloatingChats } from "./floating-chats.js";
import { QUICK_ASK_ACCELERATOR, QuickAsk, registerQuickAskShortcut } from "./quick-ask.js";
import { HostedAppWindows, parseOpenHostedAppArgument, type HostedAppTarget } from "./app-windows.js";
import { HostedAppsStore, iconFileStem } from "./hosted-app-installs.js";
import { installHostedAppsIpc, readCover } from "./hosted-apps-ipc.js";
import { createCloudApps } from "./cloud-app-controller.js";
import { localCloudAppsUI } from "./cloud-app-consent.js";
import { startAppOpener } from "./start-apps.js";
import { installAccountComputerBackground } from "./account-computer-background.js";
import { installWhatsApp } from "./whatsapp/whatsapp-ipc.js";
import { installAppsStudio } from "./apps-studio-ipc.js";
import { DESKTOP_CATALOG_ALL_URL, ManualUpdateController, requireManualUpdateSpace, type ManualPackageKind } from "./manual-update.js";
import { publishedDesktopRelease } from "./published-desktop-release.js";
import { acknowledgeManualUpdate, launchManualUpdate, openManualUpdateLauncher } from "./manual-update-handoff.js";
import { manualUpdateBlocksStartup } from "./manual-update-lock.js";
import { launchMacosUpdate, macosSelfUpdateBundle } from "./manual-update-macos.js";
import { pruneManualUpdates } from "./manual-update-retention.js";
import { attachContextMenu } from "./context-menu.js";
import { linuxPackageKind } from "./linux-package.js";
import { macosPackageKind } from "./macos-package.js";
import { saveUpdateResume, restoreUpdateBinding } from "./update-resume.js";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { LocalScriptsHost, type ScriptSession } from "./local-scripts.js";
import { mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { localResourcePaths } from "./local-resource-paths.js";
import { nativeEnvironment } from "@mycellios/adapters/native-agent-process";
import type { DesktopMicoFolder, DesktopReachability, DesktopSetup } from "@mycellios/contracts";
import { videoStudioEnabled } from "@mycellios/contracts";
import { readEnv } from "@mycellios/core/legacy-env";
import type { Session } from "electron";
import { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu,nativeImage, net, Notification, powerMonitor, powerSaveBlocker, safeStorage, screen, session, shell, Tray, utilityProcess } from "electron";
import { startDesktopDiagnostics, recordDesktopDiagnostic, desktopDiagnosticsText, desktopExceptionFields, type DesktopDiagnostics } from "./diagnostics.js";
import { createDesktopQuitGuard } from "./quit-with-active-work.js";
import { quitRoutinesPrompt, routinesDueSoon } from "./quit-routines.js";
import { RoutineWake } from "./routine-wake.js";
import { windowsWakeTimer } from "./windows-wake-timer.js";
import { macRoutineWake } from "./macos-wake-timer.js";
import type { AppDocumentState } from "./app-document-state.js";
import { APP_DOCUMENT_STATE_SCRIPT, AppDocumentReadyTimeout, loadWithCloudRendererRecovery } from "./app-document-state.js";
import { createAppOpener } from "./app-opener.js";
import {
  DesktopUpdateController,
  type ElectronAutoUpdater,
  LAUNCH_CHECK_DELAY_MS,
  updaterSupport,
} from "./auto-update.js";
import { createBadgeHandler } from "./badge.js";
import { createSystemNotifications } from "./system-notifications.js";
import { openBrowserAuth } from "./browser-auth.js";
import { DOCKER_INSTALL_LINKS, isDesktopSetupLink, runDocker } from "./docker-cli.js";
import { computerConsentScope, prepareHostComputer } from "./host-computer.js";
import { installWindowsNativeScreen } from "./windows-native-screen.js";
import { installMicoFolderIpc } from "./mico-folder-ipc.js";
import { installGroupFolderIpc } from "./group-folder-ipc.js";
import { createDesktopAgentEngine } from "@mycellios/adapters/desktop-agent-engine";
import { appControlBinary } from "@mycellios/adapters/host-computer-server";
import { approvePasswordUse } from "./password-approval.js";
import { createBitwardenUnlockPrompt } from "./password-unlock-window.js";
import { ONEPASSWORD_APP_URL } from "@mycellios/adapters/password-manager-host";
import { findT3Cli, localT3CliRunner, T3CodeService } from "@mycellios/adapters/t3-code";
import { startDesktopExecutor } from "./executor-startup.js";
import { TurboGpu } from "./turbo-gpu.js";
import { ContributionRuntime, developmentContributionOrigin, developmentContributionResources, mayManageContribution } from "./contribution-runtime.js";
import { DesktopRelayClient, desktopDeviceDescription } from "./desktop-relay.js";
import { createPairedAntseedSecrets } from "./paired-antseed-secrets.js";
import { PAIRED_ANTSEED_BASE_URL } from "./paired-antseed-catalog.js";
import { directChannelEnabled, installDirectChannel } from "./direct-channel-install.js";
import { desktopProjectPolicy } from "./project-preview-policy.js";
import { loadLocalDataKey, localIdentityIsProtected, osSecretStoreUsable } from "./local-data-key.js";
import { installPrivateMicos } from "./private-micos/ipc.js";
import { CREDITS_SIGN_IN, createPrivateCredits } from "./private-micos/credits.js";
import { loadSqlite } from "./private-micos/store.js";
import { openPrivateMicoTools } from "@mycellios/adapters/private-mico-tools";
import { LocalNativeStackController } from "./local-native-stack.js";
import { saveLocalComputerHost } from "./local-settings.js";
import {
  LocalStackController,
  readStackToken,
  readStackWebUrl,
  resolveImageTag,
  stackDir,
  stackResourceDir,
} from "./local-stack.js";
import {
  configureDesktopMonitoring,
  disableDesktopMonitoring,
  installDesktopEarlyErrorReporting,
  refreshDesktopMonitoringUser,
  reportDesktopError,
} from "./monitoring.js";
import { oauthCallbackFrom } from "./oauth-callback.js";
import { associatedPasskeyRpIds } from "./passkeys.js";
import {
  bundledRendererCandidates,
  bundledRendererHeaders,
  forwardedRendererRequestInit,
  isRendererAssetMiss,
  resolveDesktopRenderer,
} from "./renderer-assets.js";
import { forwardDocument, isDocumentRequest } from "./renderer-navigation.js";
import { revealSecondInstanceWindow, secondInstanceWindow } from "./second-instance.js";
import { stopWindowsNodeService } from "./windows-node-service.js";
import { installSessionPermissions } from "./session-permissions.js";
import {
  DEFAULT_LOCAL_WEB_URL,
  desktopStackImageTag,
  desktopServerEndpoint,
  desktopEntryUrl,
  isRakazoHealth,
  managedLocalOpenUrl,
  maySendDesktopStackToken,
  normalizeServerUrl,
  parseSetupInput,
  probeFailureMessage,
  RAKAZO_CLOUD_URL,
  readProbeJson,
  resolveStartupTarget,
  safeExternalUrl,
  sessionPartitionForServerUrl,
} from "./setup-config.js";
import { clearSetup, readPrivateFile, readSetup, writePrivateFile, writeSetup } from "./setup-store.js";
import { oauthPopupSessionPreferences, shouldOpenInAppPopup } from "./window-open.js";
import { installWindowChrome } from "./window-chrome.js";
import { installProjectBrowser } from "./project-browser.js";
import { installProjectRunner } from "./project-runner-ipc.js";
import { nativePreviewContext, nativeProjectSpace } from "./project-session.js";
import { createConversationHistoryStore, parseConversationScope } from "./conversation-history-store.js";
import { installProjectConversations } from "./project-conversations-ipc.js";
import { assertProjectGrant, attachedRepositoryId } from "./project-grant.js";
import { isGitProjectRoot, projectBranches } from "./project-workspaces.js";
import {DevelopmentLauncher, developmentChat} from "./development-launcher.js";
import { developmentCheckout } from "./development-checkout.js";
import {developmentSourceCandidates} from "./development-environment.js";
import {
  browserWindowOptions,
  setupWindowOptions,
  warmWindowTtlMs,
} from "./window-options.js";

process.setSourceMapsEnabled(true);
installDesktopEarlyErrorReporting();

const PERFORMANCE_USER_DATA = readEnv("PERFORMANCE_USER_DATA");
const DISABLE_AUTO_UPDATE = readEnv("DISABLE_AUTO_UPDATE") === "1";
const ISOLATED_DEV = Boolean(PERFORMANCE_USER_DATA && process.env.MYCELLIOS_DEV_STACK);
app.setName(ISOLATED_DEV ? "Mycellios Dev" : "Mycellios");
// An isolated development profile must be recognisable at a glance, so a dev
// window can never be mistaken for the production app.
if (PERFORMANCE_USER_DATA) {
  app.on("browser-window-created", (_event, window) => {
    window.on("page-title-updated", (titleEvent, title) => {
      titleEvent.preventDefault();
      window.setTitle(ISOLATED_DEV ? `Mycellios Dev · ${process.env.MYCELLIOS_DEV_BRANCH ?? "local"}` : `${title} · dev`);
    });
  });
}
/** Test hook: where the app-managed stack answers. Mode `new` still requires loopback. */
const LOCAL_WEB_URL = process.env.RAKAZO_LOCAL_WEB_URL?.trim() || DEFAULT_LOCAL_WEB_URL;
const PROBE_TIMEOUT_MS = 8_000;
const APP_DOCUMENT_READY_TIMEOUT_MS = ISOLATED_DEV ? 90_000 : 20_000;
const DESKTOP_STACK_PROBE_PATH = "/.well-known/rakazo-desktop-stack";
const DESKTOP_STACK_TOKEN_HEADER = "x-rakazo-desktop-stack-token";
let mainWindow: BrowserWindow | null = null;
/** The native Bitwarden unlock prompt, created on first use. */
let bitwardenUnlock: ReturnType<typeof createBitwardenUnlockPrompt> | undefined;
const appWindowTargets = new WeakMap<BrowserWindow, string>();
let setupWindow: BrowserWindow | null = null;
const configuredRendererPartitions = new Set<string>();
/** Scheme interception of each session's packaged renderer, suspended outside it. */
const rendererInterceptions = new WeakMap<Session, RendererInterception>();
let currentSetup: DesktopSetup | null = null;
let currentTargetUrl: string | null = null;
let monitoringSession: Session | undefined;
let monitoringTargetUrl: string | undefined;
let stopMonitoringSession: (() => void) | undefined;
let setupError: string | null = null;
// Native-owned failed target. The recovery renderer cannot choose a retry URL.
let setupRetryTarget: string | null = null;
let setupSaveInProgress = false;
/** An in-app server switch: a failure keeps the current window instead of opening setup. */
let quietServerSwitch = false;
const appOpener = createAppOpener(openAppOnce);
/** Prior app window kept until setup is persisted (or the switch is abandoned). */
let pendingPreviousWindow: BrowserWindow | null = null;
let quitting = false;
let warmWindowTimer: NodeJS.Timeout | undefined;
// Number of short-lived hidden probe windows currently alive. On Windows/Linux,
// destroying the last window fires "window-all-closed" -> app.quit(); a probe
// that runs before the first real window exists must not count as "all closed".
let liveProbeWindows = 0;
const WARM_WINDOW_TTL_MS = warmWindowTtlMs(process.env.RAKAZO_WARM_WINDOW_TTL_MS);

/** A verified package or disk image installs outside the app, so it only hands it over. */
async function openSystemInstaller(file: string): Promise<void> {
  // A mounted disk image needs no install space beyond the download already taken.
  if (process.platform !== "darwin") await requireManualUpdateSpace(app.getPath("userData"), process.execPath);
  const failure = await shell.openPath(file);
  if (failure) throw Error(failure);
}

// Electron sets this only for an MSIX/appx install. The Store owns updates there, and the
// package (not the app) owns the taskbar identity and Windows startup.
const storeBuild = process.windowsStore === true;
const updaterEnvironment = {
  store: storeBuild,
  packaged: app.isPackaged,
  version: app.getVersion(),
  disabled: process.env.MYCELLIOS_AGENT_UPDATES_ENABLED !== "1" || DISABLE_AUTO_UPDATE,
};
const automaticDesktopUpdater = new DesktopUpdateController(
  updaterEnvironment,
  async () => {
    const module = await import("electron-updater");
    return (module.default ?? module).autoUpdater as unknown as ElectronAutoUpdater;
  },
  undefined,
  () => {
    quitting = false;
  },
);
// Fedora RPM, Debian DEB and macOS disk images update from the same catalog as
// Windows; AppImages and unpackaged builds own no package and get no offer.
const catalogPackage: ManualPackageKind | null =
  storeBuild ? null
    : process.platform === "win32" && process.arch === "x64" ? "windows-x64"
    : process.platform === "linux" && process.arch === "x64" ? linuxPackageKind(process.execPath)
      : process.platform === "darwin" ? macosPackageKind(process.arch)
        : null;
// Without a Developer ID certificate, a writable ad-hoc app replaces itself from the
// verified disk image and reopens, as Windows does; otherwise the disk image opens.
const macosSelfUpdate = process.platform === "darwin" && app.isPackaged ? macosSelfUpdateBundle(process.execPath) : null;
const desktopUpdateBusy = () => Boolean(hostComputer?.hasActiveWork() || cloudComputer?.busy() || accountComputer?.busy() || privateMicos?.isBusy());
const controlsWindowsNode = process.platform === "win32" && app.isPackaged && !ISOLATED_DEV &&
  !PERFORMANCE_USER_DATA;
let tray: Tray | undefined;
let hiddenInTray: BrowserWindow | undefined;
let interactiveShutdown: Promise<void> | undefined;

function destroyDesktopTray() {
  const icon = tray;
  tray = undefined;
  if (icon && !icon.isDestroyed()) icon.destroy();
}

function canKeepRunningInBackground() {
  return process.platform !== "win32" || (tray !== undefined && !tray.isDestroyed());
}

function retainRemoteConnection() {
  return !ISOLATED_DEV && appBehavior?.state().keepRemoteSessions &&
    accountComputer?.hasConsent() && accountComputer.online();
}

function syncWindowsTray() {
  if (process.platform !== "win32" || ISOLATED_DEV || quitting) return;
  if (!keepRunningInBackground && !hiddenInTray) { destroyDesktopTray(); return; }
  if (tray && !tray.isDestroyed()) return;
  try {
    const icon = developmentIcon();
    if (!icon) throw new Error("Mycellios tray icon is missing.");
    tray = new Tray(icon);
    const open = () => {
      if (quitting) return;
      const win = secondInstanceWindow(setupWindow, mainWindow);
      if (win) revealSecondInstanceWindow(win);
      else reopenRetainedConnection?.();
    };
    tray.setToolTip("Mycellios");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: app.getLocale().toLowerCase().startsWith("es") ? "Abrir Mycellios" : "Open Mycellios", click: open },
      { label: quitDesktopLabel(), click: () => requestDesktopQuit() },
    ]));
    tray.on("click", open);
  } catch (error) {
    destroyDesktopTray();
    reportDesktopError(error, "desktop.startup");
  }
}

function hideInWindowsTray(win: BrowserWindow) {
  if (quitting || win.isDestroyed()) return false;
  if (hiddenInTray === win && canKeepRunningInBackground()) return true;
  hiddenInTray = win;
  syncWindowsTray();
  if (!canKeepRunningInBackground()) { hiddenInTray = undefined; return false; }
  const clear = () => {
    win.removeListener("show", clear);
    win.removeListener("closed", clear);
    if (hiddenInTray !== win) return;
    hiddenInTray = undefined;
    syncWindowsTray();
  };
  win.once("show", clear);
  win.once("closed", clear);
  win.hide();
  return true;
}

function quitDesktopLabel() {
  return app.getLocale().toLowerCase().startsWith("es") ? "Salir de Mycellios" : "Quit Mycellios";
}

function quitAfterConfirmation() {
  if (!controlsWindowsNode) { app.quit(); return; }
  if (interactiveShutdown) return;
  interactiveShutdown = (async () => {
    let stoppingNode = true;
    try {
      await stopWindowsNodeService();
      stoppingNode = false;
      // Native stacks already stop in before-quit. Handle a Desktop-managed legacy stack too.
      if (currentSetup?.mode === "new" && localStack instanceof LocalStackController) {
        const result = await localStack.stop();
        if (result.phase === "failed") throw new Error("Could not stop the local stack.");
      }
      app.quit();
    } catch (error) {
      reportDesktopError(error, "desktop.child");
      const spanish = app.getLocale().toLowerCase().startsWith("es");
      await dialog.showMessageBox({
        type: "warning", title: "Mycellios", noLink: true,
        message: stoppingNode
          ? (spanish ? "No se pudo confirmar que el nodo de contribución se haya detenido." : "Could not confirm that the contribution node stopped.")
          : (spanish ? "No se pudo detener el servidor local." : "Could not stop the local server."),
        detail: stoppingNode
          ? (spanish ? "Mycellios sigue abierto. Vuelve a elegir Salir y acepta el permiso de Windows si se solicita." : "Mycellios is still open. Choose Quit again and approve the Windows prompt if requested.")
          : (spanish ? "Mycellios sigue abierto. Comprueba que Docker esté disponible y vuelve a elegir Salir." : "Mycellios is still open. Check that Docker is available and choose Quit again."),
      });
    }
  })().catch(error => reportDesktopError(error, "desktop.child")).finally(() => { interactiveShutdown = undefined; });
}

const deferQuitIfBusy = createDesktopQuitGuard({
  busy: desktopUpdateBusy,
  confirm: async (offerBackground) => {
    const spanish = app.getLocale().toLowerCase().startsWith("es");
    const options: Electron.MessageBoxOptions = {
      type: "warning",
      title: "Mycellios",
      message: spanish ? "Hay trabajo en curso en este equipo." : "This computer is still working.",
      detail: spanish
        ? "Si sales ahora, las ejecuciones activas se interrumpirán. Algunos cambios ya podrían haberse aplicado."
        : "Quitting now interrupts active runs. Some changes may already have been made.",
      buttons: offerBackground
        ? (spanish ? ["Seguir en segundo plano", "Salir", "Cancelar"] : ["Keep Running in Background", "Quit", "Cancel"])
        : (spanish ? ["Seguir trabajando", "Salir de todos modos"] : ["Keep working", "Quit anyway"]),
      defaultId: 0,
      cancelId: offerBackground ? 2 : 0,
      noLink: true,
    };
    const win = mainWindow;
    const { response } = win && !win.isDestroyed() && win.isVisible()
      ? await dialog.showMessageBox(win, options)
      : await dialog.showMessageBox(options);
    return offerBackground && response === 0 ? "background" : response === 1;
  },
  quit: quitAfterConfirmation,
});

// specs/pc-away-work/spec.md §7: routines of the Micos homed here wait while Desktop is closed.
const deferQuitForRoutines = createDesktopQuitGuard({
  busy: () => routinesDueSoon(accountComputer?.upcomingRoutines() ?? [], Date.now()) > 0,
  confirm: async (offerBackground) => {
    const count = routinesDueSoon(accountComputer?.upcomingRoutines() ?? [], Date.now());
    const prompt = quitRoutinesPrompt(count, desktopDeviceDescription().deviceName,
      app.getLocale().toLowerCase().startsWith("es"), offerBackground);
    const options: Electron.MessageBoxOptions = { type: "question", title: "Mycellios", noLink: true, ...prompt };
    const win = mainWindow;
    const { response } = win && !win.isDestroyed() && win.isVisible()
      ? await dialog.showMessageBox(win, options)
      : await dialog.showMessageBox(options);
    return offerBackground && response === 0 ? "background" : response === 1;
  },
  quit: quitAfterConfirmation,
});

function requestDesktopQuit(window?: BrowserWindow) {
  if (interactiveShutdown) return;
  const background = window ? () => hideInWindowsTray(window) : undefined;
  // Work in progress asks first; its answer covers the routines too.
  if (deferQuitIfBusy(background) || deferQuitForRoutines(background)) return;
  quitAfterConfirmation();
}
let windowsPolicy: WindowsUpdatePolicy = { mode: "blocked" };
const manualDesktopUpdater = catalogPackage !== null && app.isPackaged
  ? new ManualUpdateController({
    version: app.getVersion(), directory: () => path.join(app.getPath("userData"), "updates", "manual"),
    backgroundDownloads: !DISABLE_AUTO_UPDATE,
    autoDownload: () => updatePreferences?.preferences().autoDownload ?? true,
    packageKind: catalogPackage,
    verifyPublisher: catalogPackage === "windows-x64" ? file => verifyStagedPublisher(windowsPolicy, file) : undefined,
    catalogUrl: DESKTOP_CATALOG_ALL_URL,
    publishedRelease: () => publishedDesktopRelease(app.getVersion(), catalogPackage),
    ...(catalogPackage !== "windows-x64" && !macosSelfUpdate ? { installAction: "system-installer" as const } : {}),
    busy: desktopUpdateBusy,
    prepare: prepareRendererUpdate,
    handoff: catalogPackage !== "windows-x64" && !macosSelfUpdate ? (file, _release, _force, attempt) => {
      attempt.commit();
      return openSystemInstaller(file);
    } : async (file, release, _force, attempt) => {
      const profile = app.getPath("userData");
      await requireManualUpdateSpace(profile, process.execPath);
      const win = mainWindow;
      if (!win || win.isDestroyed()) throw Error("The app window changed");
      const reopenUrl = () => {
        const url = new URL(win.webContents.getURL());
        url.search = "";
        url.hash = "";
        return url.href;
      };
      const expectedUrl = reopenUrl();
      let preparingToQuit = false;
      const prepareToQuit = async () => {
        preparingToQuit = true;
        await accountComputer?.freezeForUpdate();
        await win.webContents.session.cookies.flushStore();
        await win.webContents.session.flushStorageData();
        if (!await prepareRendererUpdate() || mainWindow !== win || win.isDestroyed() ||
            reopenUrl() !== expectedUrl) {
          throw Error("The app changed during the installer check. Save or finish your work and retry.");
        }
        const bindings = [...(accountComputer?.resumeBindings() ?? []), ...(cloudComputer?.resumeBindings() ?? [])];
        // The commit checks for late work. Close admission on every execution path
        // in the same turn before any more asynchronous shutdown work.
        attempt.commit();
        win.setEnabled(false);
        await Promise.all([accountComputer?.beginUpdate(), cloudComputer?.beginUpdate(), hostComputer?.prepareUpdate()]);
        await saveUpdateResume(profile, app.getVersion(), release.version, bindings);
        accountComputer?.stop("update");
        // Tell the server now that this PC is going away, so new messages are not
        // handed to it during the install; the restored generation reconnects after.
        // An update never counts as the PC being away (specs/pc-away-work/spec.md §5).
        await Promise.allSettled([accountComputer?.released(), cloudComputer?.release("update")]);
        hostComputer?.activate(false);
      };
      const releaseAwake = holdAwakeWhileWorking();
      try {
        if (macosSelfUpdate) {
          await launchMacosUpdate({ profile, executable: process.execPath, bundle: macosSelfUpdate,
            dmg: file, release, oldPid: process.pid, attempt, prepareToQuit });
        } else {
          if (win.isMinimized()) win.restore();
          win.show();
          win.focus();
          await launchManualUpdate({ profile, executable: process.execPath,
            publisher: installationPublisher(windowsPolicy),
            oldPid: process.pid, ownerWindow: win.getNativeWindowHandle().readBigUInt64LE().toString(),
            installer: file, release, reopenUrl: expectedUrl,
            attempt, prepareToQuit,
            openLauncherWithShell: (directory, executable, args) => openManualUpdateLauncher(shell, directory, executable, args),
          });
        }
        quitting = true;
        app.quit();
      } catch (error) {
        if (preparingToQuit) {
          if (!win.isDestroyed()) win.setEnabled(true);
          hostComputer?.cancelUpdate();
          cloudComputer?.cancelUpdate();
          accountComputer?.cancelUpdate();
          accountComputer?.start();
        }
        throw error;
      } finally {
        releaseAwake();
      }
    },
  }) : null;
const desktopUpdater = manualDesktopUpdater ?? automaticDesktopUpdater;
app.on("web-contents-created", (_event, contents) => attachContextMenu(contents, () => app.getLocale()));
let manualUpdatePruneScheduled = false;
/** After the helper of a just-finished update has released its lock, drop older jobs and installers. */
function scheduleManualUpdatePrune() {
  const kind = catalogPackage;
  if (manualUpdatePruneScheduled || (kind !== "windows-x64" && kind !== "macos-arm64" && kind !== "macos-x64")) return;
  manualUpdatePruneScheduled = true;
  setTimeout(() => {
    void pruneManualUpdates(app.getPath("userData"), app.getVersion(), kind)
      .catch(() => console.warn("Could not remove older Desktop update files"));
  }, 2 * 60_000).unref();
}
let updatePreferences: UpdatePreferences | undefined;
let serverDirectory: ServerDirectory;
let preferredServer: string | null = null;
let launchUpdateCheckScheduled = false;
let localStack: Pick<LocalStackController, "webUrl" | "state" | "matchesDesiredStack" | "start" | "stop" | "abort">;
let hostComputer: Awaited<ReturnType<typeof prepareHostComputer>> | undefined;
let cloudComputer: DesktopRelayClient | undefined;
let cloudComputerBase: string | undefined;
let cloudComputerOwner: string | undefined;
let accountComputer: ReturnType<typeof installAccountComputerBackground> | undefined;
let accountComputerSession: {base:string;session:Session}|undefined;
/** Private Micos kept only on this PC (specs/private-mico/spec.md). */
let privateMicos: ReturnType<typeof installPrivateMicos> | undefined;
let projectRunner: ReturnType<typeof installProjectRunner> | undefined;
let contributionRuntime: ContributionRuntime;
let requestingComputerAccess = false;
/**
 * The reference app's model: closing the window quits, unless the user explicitly chose to
 * keep the app running in the background. The preference is native and local.
 */
let keepRunningInBackground = false;
let appBehavior: AppBehavior | undefined;
let desktopCompanions: Awaited<ReturnType<typeof installDesktopCompanions>> | undefined;
let voiceOverlay: ReturnType<typeof installVoiceOverlay> | undefined;
let systemDictation: Awaited<ReturnType<typeof installSystemDictation>> | undefined;
let floatingChats: FloatingChats | undefined;
let hostedAppWindows: HostedAppWindows | undefined;
// A shortcut launch, or a second launch that arrived before the app windows were ready.
let launchHostedApp: HostedAppTarget | null = parseOpenHostedAppArgument(process.argv);
let mainScopeSpace: string | null = null;
/** The main window's published `[userId, spaceId]` chat scope, or "" before it is known. */
let mainChatScope = "";
let quickAsk: QuickAsk | undefined;
let reopenRetainedConnection: (() => void) | undefined;

async function loadBackgroundPreference(profile: string) {
  // macOS wakes through pmset, allowed once by an administrator (macos-wake-timer.ts).
  const macWake = process.platform === "darwin" && !ISOLATED_DEV && !PERFORMANCE_USER_DATA ? macRoutineWake({
    profile,
    ask: async () => {
      const options = { type: "question" as const, buttons: ["Remove permission", "Keep it"], defaultId: 0, cancelId: 1,
        message: "Also remove the wake permission?",
        detail: "Mycellios will no longer wake this Mac for routines. You can also remove the administrator permission it installed; turning the setting on again asks for the password." };
      const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
      return (await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options))).response === 0;
    },
    failed: () => routineWake?.forget(),
  }) : undefined;
  appBehavior = new AppBehavior({
    ...(macWake ? { wake: (enabled: boolean) => macWake.prepare(enabled) } : {}),
    packaged: app.isPackaged && !storeBuild, platform: process.platform,
    read: () => readPrivateFile(path.join(profile, "app-behavior.json"), 4096).catch(() => null),
    write: raw => writePrivateFile(path.join(profile, "app-behavior.json"), raw),
    login: { get: () => app.getLoginItemSettings().openAtLogin,
      set: openAtLogin => app.setLoginItemSettings({ openAtLogin }) },
    power: { onBattery: () => powerMonitor.isOnBatteryPower(),
      start: () => powerSaveBlocker.start("prevent-app-suspension"), stop: id => powerSaveBlocker.stop(id) },
    changed: value => { keepRunningInBackground = value.keepRunningInBackground; syncWindowsTray(); installApplicationMenu(); routineWake?.sync(); },
  });
  await appBehavior.load();
  powerMonitor.on("on-ac", () => appBehavior?.syncPower());
  powerMonitor.on("on-battery", () => appBehavior?.syncPower());
  // specs/pc-away-work/spec.md §7: a wake timer before the next routine of the Micos homed here,
  // only while the owner allows it; isolated development profiles never set one.
  routineWake = new RoutineWake({
    timer: process.platform === "win32" && !ISOLATED_DEV && !PERFORMANCE_USER_DATA ? windowsWakeTimer() : macWake?.timer,
    enabled: () => appBehavior?.state().wakeForRoutines === true,
    routines: () => accountComputer?.upcomingRoutines() ?? [],
    holdAwake: holdAwakeWhileWorking,
  });
  routineWake.sync();
  if (macWake) void macWake.start().then(() => routineWake?.sync(), error => reportDesktopError(error, "desktop.settings"));
  const wakeSync = setInterval(() => routineWake?.sync(), 60_000);
  wakeSync.unref();
  powerMonitor.on("resume", () => routineWake?.resumed());
  app.once("before-quit", () => { clearInterval(wakeSync); routineWake?.dispose(); });
}
let routineWake: RoutineWake | undefined;

// macOS App Nap throttles a hidden app's timers and network; a Mico run on this
// computer would then miss relay polls and the server would end it as disconnected.
let awakeHolds = 0, awakeBlocker: number | undefined;
function holdAwakeWhileWorking() {
  if (awakeHolds++ === 0) awakeBlocker = powerSaveBlocker.start("prevent-app-suspension");
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--awakeHolds === 0 && awakeBlocker !== undefined) { powerSaveBlocker.stop(awakeBlocker); awakeBlocker = undefined; }
  };
}

function setKeepRunningInBackground(checked: boolean) {
  void appBehavior?.update({ keepRunningInBackground: checked }).catch(error => reportDesktopError(error, "desktop.settings"));
}

markOnce("rk:main:module-evaluated");
if (PERFORMANCE_USER_DATA) {
  app.setPath("userData", PERFORMANCE_USER_DATA);
  app.setPath("sessionData", path.join(PERFORMANCE_USER_DATA, "session"));
} else {
  // Keep sessions, permissions and local projects across the customer-facing rename.
  app.setPath("userData", path.join(app.getPath("appData"), userDataFolder(storeBuild)));
}
app.once("will-finish-launching", () => markOnce("rk:main:will-finish-launching"));
app.once("ready", () => markOnce("rk:main:ready"));
// Includes fresh partitions and popup-created sessions, before they load remote content.
app.on("session-created", (value) => installSessionPermissions(value, permissionTarget));

const passkeyRpIds = associatedPasskeyRpIds({
  platform: process.platform,
  packaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  exists: existsSync,
});
// Routes WebAuthn to the system passkey sheet (iCloud Keychain and other providers).
if (passkeyRpIds.length > 0) app.configureWebAuthn({ platformPasskeys: true });

function permissionTarget() {
  if (mainWindow === null || mainWindow.isDestroyed()) return null;
  const url = appWindowTargets.get(mainWindow);
  return url === undefined ? null : { webContents: mainWindow.webContents, url };
}

function markOnce(name: string) {
  if (performance.getEntriesByName(name).length === 0) performance.mark(name);
}

function windowFrom(event: Electron.IpcMainInvokeEvent) {
  return BrowserWindow.fromWebContents(event.sender);
}

function fromMainWindow(event: Electron.IpcMainInvokeEvent) {
  return mainWindow !== null && windowFrom(event) === mainWindow;
}

function fromUpdateWindow(event: Electron.IpcMainInvokeEvent) {
  return fromMainWindow(event) && event.senderFrame === event.sender.mainFrame;
}

function openExternalLink(url: string) {
  if (appBehavior?.state().externalLinkTarget !== "app" || !/^https?:/.test(url)) {
    void shell.openExternal(url).catch(error => reportDesktopError(error, "desktop.externalLink"));
    return;
  }
  // An external page never inherits our preload, native bridge or server cookies.
  const browser = new BrowserWindow({ width: 1100, height: 780, title: url, icon: developmentIcon(),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: "external-links" } });
  browser.webContents.setWindowOpenHandler(({ url: target }) => {
    const safe = safeExternalUrl(target);
    if (safe) openExternalLink(safe);
    return { action: "deny" };
  });
  browser.webContents.on("will-navigate", (event, target) => {
    if (!/^https?:/.test(target)) { event.preventDefault(); const safe = safeExternalUrl(target); if (safe) void shell.openExternal(safe); }
  });
  void browser.loadURL(url).catch(error => reportDesktopError(error, "desktop.externalLink"));
}

/** Set window icons too: Windows may otherwise use Electron for secondary windows. */
function developmentIcon() {
  return windowIcon(import.meta.dirname, app.getAppPath(), process.platform);
}

function sessionPartitionKey(targetUrl: string) {
  return sessionPartitionForServerUrl(targetUrl);
}

function legacyDefaultSessionFlag(partition: string) {
  return path.join(
    app.getPath("userData"),
    `legacy-default-${partition.replace(/[^a-zA-Z0-9_-]/g, "_")}.flag`,
  );
}

/**
 * Prefer the default session when that origin already has cookies or site
 * storage there, so upgrades keep localStorage/IndexedDB. Fresh origins get
 * an isolated partition.
 */
async function resolveSessionForTarget(targetUrl: string) {
  if(ISOLATED_DEV) {
    const partition="persist:mycellios-development";
    return {partition,value:session.fromPartition(partition)};
  }
  const partition = sessionPartitionKey(targetUrl);
  if (partition === null) {
    return { partition: null, value: session.defaultSession };
  }
  if (existsSync(legacyDefaultSessionFlag(partition))) {
    return { partition: null, value: session.defaultSession };
  }
  const origin = safeOrigin(targetUrl);
  if (origin !== null) {
    try {
      const defaultCookies = await session.defaultSession.cookies.get({ url: origin });
      if (defaultCookies.length > 0) {
        await writeFile(legacyDefaultSessionFlag(partition), new Date().toISOString(), "utf8");
        return { partition: null, value: session.defaultSession };
      }
    } catch {
      // Continue with a storage probe when the profile looks pre-partition.
    }
    if (defaultSessionProfileExists() && (await defaultSessionHasOriginData(origin))) {
      try {
        await writeFile(legacyDefaultSessionFlag(partition), new Date().toISOString(), "utf8");
      } catch {
        // Flag is best-effort; still stay on the default session this launch.
      }
      return { partition: null, value: session.defaultSession };
    }
  }
  return { partition, value: session.fromPartition(partition) };
}

function defaultSessionProfileExists() {
  const root = app.getPath("userData");
  return (
    existsSync(path.join(root, "Local Storage")) ||
    existsSync(path.join(root, "IndexedDB")) ||
    existsSync(path.join(root, "Cookies")) ||
    existsSync(path.join(root, "Network", "Cookies")) ||
    existsSync(path.join(root, "Cache Storage"))
  );
}

/** Page storage in the default session means a pre-partition install for this origin. */
async function defaultSessionHasOriginData(origin: string): Promise<boolean> {
  const probe = new BrowserWindow({
    show: false,
    width: 1,
    height: 1,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  // Increment only after construction succeeds so a throw cannot leave the
  // counter stuck > 0 and permanently block quit on Windows/Linux.
  liveProbeWindows++;
  try {
    await probe.loadURL(origin);
    return (await probe.webContents.executeJavaScript(`(async () => {
      if (localStorage.length > 0 || sessionStorage.length > 0) return true;
      if (typeof indexedDB !== "undefined" && indexedDB.databases) {
        try {
          const databases = await indexedDB.databases();
          if (databases.length > 0) return true;
        } catch {}
      }
      if (typeof caches !== "undefined") {
        try {
          const keys = await caches.keys();
          if (keys.length > 0) return true;
        } catch {}
      }
      return false;
    })()`)) as boolean;
  } catch {
    return false;
  } finally {
    if (!probe.isDestroyed()) probe.destroy();
    liveProbeWindows--;
  }
}

function createWindow(url: string, partition: string | null, restoreCloudRenderer?: () => void) {
  markOnce("rk:main:window-create-start");
  const icon = developmentIcon();
  const win = new BrowserWindow({
    ...browserWindowOptions(process.platform),
    ...(icon ? { icon } : {}),
    webPreferences: {
      preload: path.join(import.meta.dirname, "preload.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      ...(partition === null ? {} : { partition }),
      additionalArguments:[...(storeBuild ? ["--mycellios-store"] : []), ...(process.env.MYCELLIOS_MEET === "1" ? ["--mycellios-meet"] : []), ...(ISOLATED_DEV ? [`--mycellios-development=${encodeURIComponent(JSON.stringify({branch:(process.env.MYCELLIOS_DEV_BRANCH??"local").slice(0,100),hue:Number(process.env.MYCELLIOS_DEV_HUE) || 0}))}`] : [])],
    },
  });
  win.on("unresponsive", () =>
    reportDesktopError(new Error("Renderer unresponsive"), "desktop.unresponsive"),
  );
  mainWindow = win;
  trackRendererInterception(win);
  accountComputer?.start();
  appWindowTargets.set(win, url);
  installWindowChrome(win, process.platform);
  const targetOrigin = safeOrigin(url);
  // Intentional OAuth flows open the provider's authorize page via a named
  // window; give those and same-origin popups a normal frame. Everything else
  // opens in the system browser so a connected server cannot navigate us away.
  // Hoisted for loopback OAuth capture so MCP/in-app localhost callbacks are skipped.
  const appOrigin = targetOrigin ?? safeOrigin(url);
  win.webContents.setWindowOpenHandler(({ url: childUrl, frameName }) => {
    if (appOrigin === "https://www.mycellios.com" && childUrl === appOrigin + "/oauth/consent?request_code=1") {
      void shell.openExternal(childUrl).catch(error => reportDesktopError(error, "desktop.externalLink"));
      return { action: "deny" };
    }
    if (shouldOpenInAppPopup(appOrigin, childUrl, frameName)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: oauthPopupWindowOptions(partition),
      };
    }
    const external = safeExternalUrl(childUrl);
    if (external !== null) openExternalLink(external);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, navigationUrl) => {
    if (targetOrigin !== null && safeOrigin(navigationUrl) === targetOrigin) return;
    event.preventDefault();
    const external = safeExternalUrl(navigationUrl);
    if (external !== null) openExternalLink(external);
  });
  // The popup has no address bar, so a loopback redirect would otherwise strand
  // the user on a blank window holding the authorization code in a URL they
  // cannot read. Capture it here and hand it to the app instead.
  win.webContents.on("did-create-window", (popup, { frameName }) => {
    const capture = (details: {
      preventDefault: () => void;
      url: string;
      isMainFrame?: boolean;
    }) => {
      // will-redirect can fire for iframes; only the top-level callback counts.
      if (details.isMainFrame === false) return;
      const callback = oauthCallbackFrom(details.url, {
        frameName,
        excludeOrigins: appOrigin !== null ? [appOrigin] : [],
      });
      if (!callback) return;
      details.preventDefault();
      if (!win.isDestroyed()) win.webContents.send("desktop.oauth.callback", callback);
      if (!popup.isDestroyed()) popup.close();
    };
    popup.webContents.on("will-redirect", (details) => capture(details));
    popup.webContents.on("will-navigate", (details) => capture(details));
  });
  win.on("close", (event) => {
    if (!ISOLATED_DEV && !quitting && process.platform === "win32" &&
        (keepRunningInBackground || retainRemoteConnection()) && hideInWindowsTray(win)) {
      event.preventDefault(); return;
    }
    if (!ISOLATED_DEV && !quitting && ((process.platform !== "win32" && keepRunningInBackground) || (floatingChats?.liveWindows().length ?? 0) > 0 ||
        (hostedAppWindows?.liveWindows().length ?? 0) > 0)) {
      event.preventDefault(); win.hide(); return;
    }
    if (process.platform === "win32" && !ISOLATED_DEV && !quitting) {
      event.preventDefault();
      requestDesktopQuit(win);
      return;
    }
    const keepMacWindowWarm = process.platform === "darwin" && process.env.RAKAZO_DISABLE_WARM_WINDOW !== "1";
    if (!ISOLATED_DEV && !quitting && !keepMacWindowWarm && deferQuitIfBusy()) {
      event.preventDefault();
      return;
    }
    desktopCompanions?.clear();
    if (!ISOLATED_DEV && !quitting && keepMacWindowWarm) {
      event.preventDefault();
      win.hide();
      clearTimeout(warmWindowTimer);
      const retireHiddenWindow = () => {
        if (mainWindow !== win || win.isDestroyed() || win.isVisible()) return;
        if (desktopUpdateBusy()) {
          warmWindowTimer = setTimeout(retireHiddenWindow, WARM_WINDOW_TTL_MS);
          return;
        }
        win.destroy();
      };
      warmWindowTimer = setTimeout(retireHiddenWindow, WARM_WINDOW_TTL_MS);
    }
  });
  win.once("closed", () => {
    clearTimeout(warmWindowTimer);
    if (mainWindow === win) mainWindow = null;
  });
  markOnce("rk:main:window-created");
  if (win.isVisible()) markOnce("rk:main:window-shown");
  win.once("show", () => markOnce("rk:main:window-shown"));
  win.once("ready-to-show", () => markOnce("rk:main:ready-to-show"));
  win.webContents.once("dom-ready", () => markOnce("rk:main:dom-ready"));
  win.webContents.once("did-finish-load", () => markOnce("rk:main:did-finish-load"));
  win.webContents.once("did-stop-loading", () => markOnce("rk:main:did-stop-loading"));
  markOnce("rk:main:load-url-start");
  const loaded = loadWithCloudRendererRecovery(() => loadAppUrl(win, url), restoreCloudRenderer).then(
    (state) => {
      markOnce("rk:main:load-url-resolved");
      return state;
    },
    (error: unknown) => {
      markOnce("rk:main:load-url-rejected");
      throw error;
    },
  );
  if (!launchUpdateCheckScheduled) {
    launchUpdateCheckScheduled = true;
    const check = () => { if (!quitting) void desktopUpdater.check(false); };
    setTimeout(check, LAUNCH_CHECK_DELAY_MS).unref();
    setInterval(check, 4 * 60 * 1_000).unref();
  }
  return { loaded, win };
}

async function probeDocument(url: string): Promise<string | null> {
  // Test/dev harnesses may load data: or file: documents; only probe real servers.
  if (!url.startsWith("http://") && !url.startsWith("https://")) return null;
  try {
    const response = await net.fetch(url, {
      method: "GET",
      redirect: "manual",
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    // Allow 3xx (e.g. / → /login); reject hard HTTP errors before opening a window.
    if (response.status >= 400) {
      return `The server answered with HTTP ${response.status}.`;
    }
    return null;
  } catch (error) {
    return probeFailureMessage(error);
  }
}

/**
 * loadURL alone treats many HTTP error documents as success. Reject main-frame
 * failures, renderer crashes during load, HTTP 4xx/5xx main-frame responses, and
 * shells that never mount application content.
 */
function loadAppUrl(win: BrowserWindow, url: string): Promise<AppDocumentState> {
  const contents = win.webContents;
  let mainStatus: number | undefined;
  // Session webRequest listeners are singletons. Floating chats share the
  // session, so observe this window's navigation without replacing another load.
  const onNavigate = (_event: Electron.Event, _url: string, status: number) => { mainStatus = status; };
  contents.on("did-navigate", onNavigate);

  return new Promise<AppDocumentState>((resolve, reject) => {
    let settled = false;
    const settle = (error?: Error) => {
      if (settled) return;
      settled = true;
      contents.removeListener("did-fail-load", onFail);
      // Keep render-process-gone until document readiness finishes so a crash
      // during mount still fails the switch.
      contents.removeListener("did-navigate", onNavigate);
      if (error) {
        contents.removeListener("render-process-gone", onGone);
        reject(error);
        return;
      }
      if (mainStatus !== undefined && mainStatus >= 400) {
        contents.removeListener("render-process-gone", onGone);
        reject(new Error(`The server answered with HTTP ${mainStatus}.`));
        return;
      }
      void waitForMountedAppDocument(contents)
        .then((state) => {
          contents.removeListener("render-process-gone", onGone);
          if (contents.isCrashed()) {
            reject(new Error("Renderer stopped after load."));
            return;
          }
          resolve(state);
        })
        .catch((inspectError: unknown) => {
          contents.removeListener("render-process-gone", onGone);
          reject(inspectError instanceof Error ? inspectError : new Error(String(inspectError)));
        });
    };

    const onFail = (
      _event: Electron.Event,
      _errorCode: number,
      errorDescription: string,
      _validatedURL: string,
      isMainFrame: boolean,
    ) => {
      if (isMainFrame) settle(new Error(errorDescription || "Page failed to load."));
    };
    const onGone = (_event: Electron.Event, details: Electron.RenderProcessGoneDetails) => {
      settle(new Error(`Renderer stopped (${details.reason}).`));
    };

    contents.on("did-fail-load", onFail);
    contents.on("render-process-gone", onGone);
    void contents.loadURL(url).then(
      () => settle(),
      (error: unknown) => {
        settle(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

async function waitForMountedAppDocument(
  contents: Electron.WebContents,
): Promise<AppDocumentState> {
  const deadline = Date.now() + APP_DOCUMENT_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (contents.isCrashed()) throw new Error("Renderer stopped after load.");
    const state = (await contents.executeJavaScript(APP_DOCUMENT_STATE_SCRIPT)) as
      | AppDocumentState
      | "pending";
    if (state !== "pending") return state;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new AppDocumentReadyTimeout("The server page did not become ready.");
}

/**
 * Sign-in and OAuth pages leave the packaged renderer: let their requests reach the
 * network directly so Cloudflare Turnstile can verify a real browser (see
 * renderer-interception.ts). Main-frame navigation decides before subresources load.
 */
function trackRendererInterception(win: BrowserWindow) {
  const contents = win.webContents;
  const id = contents.id;
  const contentsSession = contents.session;
  const interception = () => rendererInterceptions.get(contentsSession);
  contents.on("did-start-navigation", (details) => {
    if (details.isMainFrame) interception()?.observe(id, details.url);
  });
  contents.on("did-redirect-navigation", (details) => {
    if (details.isMainFrame) interception()?.observe(id, details.url);
  });
  contents.on("did-navigate", (_event, url) => interception()?.observe(id, url));
  contents.once("destroyed", () => interception()?.forget(id));
}

async function installBundledRenderer(
  targetUrl: string,
  targetSession: Session,
  partition: string | null,
  managedLocalStack: boolean,
) {
  const viteKey = !app.isPackaged && ISOLATED_DEV && process.env.MYCELLIOS_DEV_LOCAL_RENDERER === "1" &&
    readEnv("DISABLE_BUNDLED_RENDERER") !== "1" && targetUrl === desktopEntryUrl(RAKAZO_CLOUD_URL)
    ? process.env.MYCELLIOS_DEV_VITE_KEY : undefined;
  const renderer = viteKey ? {root:"",firstParty:true,local:true,basePath:"/agent"} : await resolveDesktopRenderer({userData:app.getPath("userData"),resources:process.resourcesPath,
    targetUrl,nativeVersion:app.getVersion(),managedLocalStack,packaged:app.isPackaged,env:process.env});
  if (!renderer) return;
  const {root,firstParty} = renderer;
  const localRoot = renderer.local ? root : null;
  const webUrl = new URL(targetUrl);
  const installationKey = `${partition ?? "default"}:${webUrl.protocol}`;
  if (configuredRendererPartitions.has(installationKey)) return;

  const protocol = webUrl.protocol.slice(0, -1);
  const handler = async (request: GlobalRequest): Promise<GlobalResponse> => {
    const forward = () => {
      const init = forwardedRendererRequestInit(request, webUrl.origin);
      // Page loads must reach the window as real redirects (see renderer-navigation.ts).
      if (isDocumentRequest(request))
        return forwardDocument(request, targetSession, new Headers(init.headers ?? request.headers), net.request);
      return targetSession.fetch(request, init);
    };
    if (viteKey) {
      const route = devUiPath(request);
      if (!route) return forward();
      // Only a fresh asset request crosses to loopback. Never send the user's headers or cookies.
      return loadDevAsset(route, request.method, viteKey);
    }
    // Self-hosted servers keep their own UI; official API/auth traffic stays on the network.
    if (!localRoot && !firstParty && currentSetup?.mode !== "new") {
      return forward();
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return forward();
    }
    const acceptsHtml = request.headers.get("accept")?.includes("text/html") ?? false;
    const candidates = bundledRendererCandidates(root, request.url, webUrl.origin, acceptsHtml, renderer.basePath);
    if (!candidates) return forward();
    for (const file of candidates) {
      let body: Buffer | null = null;
      try {
        if (localRoot && !(await realpath(file)).startsWith(root + path.sep)) throw new Error("Local frontend asset escaped its profile");
        if (request.method === "HEAD") {
          if (!(await stat(file)).isFile()) continue;
        } else {
          body = await readFile(file);
        }
      } catch (error) {
        if (isRendererAssetMiss(error)) continue;
        throw error;
      }
      return new Response(body ? new Uint8Array(body) : null, { headers: bundledRendererHeaders(file, request.url, managedLocalStack) });
    }
    return forward();
  };
  targetSession.protocol.handle(protocol, handler);
  const interception = new RendererInterception({
    handle: () => targetSession.protocol.handle(protocol, handler),
    unhandle: () => targetSession.protocol.unhandle(protocol),
  }, webUrl.origin, renderer.basePath);
  rendererInterceptions.set(targetSession, interception);
  configuredRendererPartitions.add(installationKey);
  markOnce("rk:main:bundled-renderer-ready");
  if (!firstParty || localRoot || viteKey) return;

  return () => {
    // Keep this partition configured for the rest of the process. Its original
    // Electron protocol will now load official pages and API calls directly.
    interception.disable();
  };
}

function oauthPopupWindowOptions(partition: string | null) {
  return {
    width: 560,
    height: 720,
    frame: true,
    titleBarStyle: "default" as const,
    autoHideMenuBar: true,
    backgroundColor: "#161616",
    webPreferences: oauthPopupSessionPreferences(partition),
  };
}

function createSetupWindow() {
  const icon = developmentIcon();
  const win = new BrowserWindow({
    ...setupWindowOptions(process.platform),
    ...(icon ? { icon } : {}),
    webPreferences: {
      preload: path.join(import.meta.dirname, "setup-preload.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      // A long pull runs while this window sits behind others; throttled timers would freeze it.
      backgroundThrottling: false,
    },
  });
  setupWindow = win;
  installWindowChrome(win, process.platform);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.on("close", event => {
    if (process.platform === "win32" && !ISOLATED_DEV && !quitting && (!mainWindow || mainWindow.isDestroyed())) {
      event.preventDefault();
      if (!(keepRunningInBackground && hideInWindowsTray(win))) requestDesktopQuit(win);
    }
  });
  win.once("closed", () => {
    if (setupWindow === win) setupWindow = null;
    // Closing setup without saving restores a connected session (Change Server cancel).
    restoreAppWindowAfterSetup();
  });
  void win.loadFile(path.join(import.meta.dirname, "setup.html"));
  markOnce("rk:main:setup-window-created");
  return win;
}

/** Hide the app while setup is open; do not clear the saved target until a new one opens. */
function showSetupWindow(error: string | null = null, retryTarget?: string) {
  setupError = error;
  setupRetryTarget = retryTarget ?? null;

  let win: BrowserWindow;
  if (setupWindow !== null && !setupWindow.isDestroyed()) {
    if (error !== null) setupWindow.reload();
    win = setupWindow;
  } else {
    win = createSetupWindow();
  }
  if (mainWindow !== null && !mainWindow.isDestroyed()) mainWindow.hide();
  win.show();
  win.focus();
  return win;
}

function restoreAppWindowAfterSetup() {
  if (quitting) return;
  if (setupWindow !== null && !setupWindow.isDestroyed()) return;
  if (mainWindow === null || mainWindow.isDestroyed() || currentTargetUrl === null) return;
  clearTimeout(warmWindowTimer);
  mainWindow.show();
  mainWindow.focus();
}

let menuUpdateCheck: Promise<void> | null = null;

/** Works before sign-in, unlike the settings section, and answers with native alerts. */
function checkForUpdatesFromMenu() {
  // One request at a time, so repeated clicks cannot stack alerts.
  menuUpdateCheck ??= runMenuUpdateCheck().finally(() => {
    menuUpdateCheck = null;
  });
  return menuUpdateCheck;
}

async function runMenuUpdateCheck() {
  let state = await desktopUpdater.check(true);
  const alert = (options: Electron.MessageBoxOptions) =>
    mainWindow && !mainWindow.isDestroyed()
      ? dialog.showMessageBox(mainWindow, options)
      : dialog.showMessageBox(options);
  if (state.phase === "available") {
    const { response } = await alert({
      message: `Mycellios ${state.availableVersion} is available.`, buttons: ["Download", "Later"],
      defaultId: 0, cancelId: 1, noLink: true,
    });
    if (response !== 0) return;
    state = await desktopUpdater.download();
  } else if (state.phase === "downloading") {
    state = await desktopUpdater.download();
  }
  if (state.phase === "ready") {
    const { response } = await alert({
      message: `Mycellios ${state.availableVersion} is ready to install.`,
      buttons: ["Restart", "Later"],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (response !== 0) return;
    const result = await installUpdate();
    if (result.message && !result.installPending) {
      await alert({
        type: "warning",
        message: "Could not install the update.",
        detail: result.message,
      });
    }
  } else if (state.message) {
    // Offline and other failed checks settle back to idle with a message.
    await alert({
      type: "warning",
      message: "Could not check for updates.",
      detail: state.message,
    });
  } else if (state.phase === "idle") {
    await alert({ message: "Mycellios is up to date.", detail: `Version ${state.currentVersion}` });
  }
}

async function installUpdate(force = false) {
  if (manualDesktopUpdater) return manualDesktopUpdater.install(force);
  if (desktopUpdater.state().phase !== "ready") return desktopUpdater.state();
  if (desktopUpdateBusy()) return {
    ...desktopUpdater.state(), message: "A local task is still running. Install the update when it finishes.",
  };
  if (!await prepareRendererUpdate()) return { ...desktopUpdater.state(), message: "Save changes or finish the call to restart." };
  quitting = true;
  const state = await desktopUpdater.install();
  // A failed install stays ready for retry but reports a message. Restore normal
  // window behavior while the user keeps working after that failure.
  if (state.phase !== "ready" || state.message !== null) quitting = false;
  return state;
}

/** Exact current main-frame acknowledgement; a missing/old renderer never permits a quit. */
async function prepareRendererUpdate(): Promise<boolean> {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return false;
  const windows = [win, ...(floatingChats?.liveWindows() ?? [])];
  const prepared = await Promise.all(windows.map(window => prepareWindowUpdate(window)));
  return mainWindow === win && prepared.every(Boolean);
}

async function prepareWindowUpdate(win: BrowserWindow): Promise<boolean> {
  const contents = win.webContents, url = contents.getURL(), nonce = randomBytes(16).toString("hex");
  return new Promise(resolve => {
    const finish = (ready: boolean) => {
      clearTimeout(timer);
      ipcMain.off("desktop.update.prepared", received);
      resolve(ready && !win.isDestroyed() && contents.getURL() === url);
    };
    const received = (event: Electron.IpcMainEvent, value: unknown) => {
      if (event.sender !== contents || event.senderFrame !== contents.mainFrame ||
          !value || typeof value !== "object" || !("nonce" in value) || value.nonce !== nonce) return;
      finish("ready" in value && value.ready === true);
    };
    const timer = setTimeout(() => finish(false), 2_000);
    ipcMain.on("desktop.update.prepared", received);
    contents.send("desktop.update.prepare", nonce);
  });
}

function installApplicationMenu() {
  const computerAccess: Electron.MenuItemConstructorOptions = {
    label: "Computer Access…",
    visible: currentSetup?.mode === "new",
    click: () => mainWindow?.webContents.send("desktop.computer.configure"),
  };
  const revokeComputerAccess: Electron.MenuItemConstructorOptions = {
    label: "Revoke Local Computer Access",
    visible: hostComputer?.isEnabled() === true,
    click: () => {
      const revoked = hostComputer?.revoke();
      // Stops running Private turns; their data stays on this PC (see desktop.computer.revokeAccess).
      void privateMicos?.close().catch(() => undefined);
      void accountComputer?.revoke();
      void cloudComputer?.revoke(); cloudComputerOwner = undefined;
      void revoked?.finally(() => installApplicationMenu()).catch(() => undefined);
    },
  };
  const checkForUpdates: Electron.MenuItemConstructorOptions = {
    label: "Check for Updates…",
    visible: manualDesktopUpdater !== null || updaterSupport(updaterEnvironment).supported,
    click: () => void checkForUpdatesFromMenu(),
  };
  const keepRunningBackground: Electron.MenuItemConstructorOptions = {
    type: "checkbox",
    checked: keepRunningInBackground,
    label: "Keep Running in the Background",
    click: (item) => setKeepRunningInBackground(item.checked),
  };
  // No accelerator here: the global shortcut already toggles it from any app.
  const askMico: Electron.MenuItemConstructorOptions = {
    label: "Quick Ask",
    toolTip: process.platform === "darwin" ? "Command+Shift+Space" : "Ctrl+Shift+Space",
    click: () => quickAsk?.toggle(),
  };
  const changeServer: Electron.MenuItemConstructorOptions = {
    id: "change-rakazo-server",
    label: "Advanced: change server…",
    accelerator: "CmdOrCtrl+Shift+K",
    click: () => showSetupWindow(),
  };
  const stopStack: Electron.MenuItemConstructorOptions = {
    id: "stop-local-stack",
    label: "Stop Local Stack",
    // Stop the local server without closing Desktop.
    click: () => {
      if (currentSetup?.mode === "new") {
        hostComputer?.activate(false);
        installApplicationMenu();
        void localStack.stop();
      }
    },
  };
  const viewMenu: Electron.MenuItemConstructorOptions = {
    label: "View",
    submenu: [
      { role: "resetZoom" },
      { role: "zoomIn" },
      // zoomIn's default accelerator is Cmd/Ctrl+Plus, which needs Shift on US layouts.
      { role: "zoomIn", accelerator: "CommandOrControl+=", visible: false },
      { role: "zoomOut" },
      // macOS adds its own Enter Full Screen item to a menu named View.
      ...(process.platform === "darwin"
        ? []
        : ([{ type: "separator" }, { role: "togglefullscreen" }] as const)),
    ],
  };
  const contribute: Electron.MenuItemConstructorOptions = {
    label: "Contribute compute…",
    visible: !storeBuild,
    click: () => { if (mainWindow && !mainWindow.isDestroyed()) void mainWindow.loadURL("https://www.mycellios.com/dashboard?view=contribute"); },
  };
  const quitDesktop: Electron.MenuItemConstructorOptions = {
    label: quitDesktopLabel(),
    accelerator: "CommandOrControl+Q",
    click: () => requestDesktopQuit(),
  };
  const template: Electron.MenuItemConstructorOptions[] =
    process.platform === "darwin"
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" },
              askMico,
              checkForUpdates,
              { type: "separator" },
              computerAccess,
              contribute,
              revokeComputerAccess,
              changeServer,
              stopStack,
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              quitDesktop,
            ],
          },
          { role: "editMenu" },
          viewMenu,
          {
            label: "Window",
            role: "window",
            submenu: [
              { role: "minimize" },
              { role: "zoom" },
              { role: "close" },
              { type: "separator" },
              { role: "front" },
            ],
          },
        ]
      : [
          {
            label: "File",
            submenu: [
              askMico,
              computerAccess,
              contribute,
              revokeComputerAccess,
              changeServer,
              stopStack,
              { type: "separator" },
              checkForUpdates,
              keepRunningBackground,
              { type: "separator" },
              quitDesktop,
            ],
          },
          { role: "editMenu" },
          viewMenu,
          { role: "windowMenu" },
        ];
  template.push({label:"Help",submenu:[{label:"Copy diagnostics",click:()=>{
    void desktopDiagnosticsText().then(text=>clipboard.writeText(text)).catch(()=>{
      dialog.showErrorBox("Mycellios", "Could not copy diagnostics. Try again.");
    });
  }}]});
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/** Setup IPC must only answer the setup window, never a connected Mycellios server. */
function fromSetupWindow(event: Electron.IpcMainInvokeEvent) {
  return (
    setupWindow !== null && !setupWindow.isDestroyed() && event.sender === setupWindow.webContents
  );
}

async function probeServer(rawUrl: string, signal?: AbortSignal): Promise<DesktopReachability> {
  const url = normalizeServerUrl(rawUrl);
  if (url === null) return { ok: false, error: "Enter a valid http:// or https:// address." };
  const timeout = AbortSignal.timeout(PROBE_TIMEOUT_MS);

  try {
    const response = await net.fetch(desktopServerEndpoint(url, "/rpc/health"), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ json: {} }),
      cache: "no-store",
      credentials: "omit",
      redirect: "manual",
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    if (response.status >= 300 && response.status < 400) {
      return {
        ok: false,
        status: response.status,
        url,
        error: "That address redirects elsewhere. Enter the final Mycellios server address.",
      };
    }
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        url,
        error: `The server answered with HTTP ${response.status}.`,
      };
    }
    const health = await readProbeJson(response);
    if (!isRakazoHealth(health)) {
      return {
        ok: false,
        status: response.status,
        url,
        error: "That address did not respond like a Mycellios server.",
      };
    }
    return {
      ok: true,
      status: response.status,
      url,
    };
  } catch (error) {
    return { ok: false, url, error: probeFailureMessage(error) };
  }
}

/** A public health response is not enough: another checkout may own the same fixed port. */
async function probeManagedStack(
  rawUrl: string,
  token: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const url = normalizeServerUrl(rawUrl);
  // Never put the private stack token on a cleartext LAN or .local hop.
  if (url === null || !maySendDesktopStackToken(url)) return null;
  const timeout = AbortSignal.timeout(PROBE_TIMEOUT_MS);
  try {
    const response = await net.fetch(`${url}${DESKTOP_STACK_PROBE_PATH}`, {
      method: "GET",
      headers: { [DESKTOP_STACK_TOKEN_HEADER]: token },
      cache: "no-store",
      credentials: "omit",
      redirect: "manual",
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    if (!response.ok) return null;
    return desktopStackImageTag(await readProbeJson(response));
  } catch {
    return null;
  }
}

function openFailureDetail(error: unknown): string {
  if (error instanceof Error) {
    const { message } = error;
    if (
      message.startsWith("The server answered with HTTP") ||
      message.startsWith("The server page loaded empty") ||
      message.startsWith("The server page did not become ready") ||
      message.startsWith("Renderer stopped") ||
      message.startsWith("Page failed to load")
    ) {
      return message;
    }
  }
  return probeFailureMessage(error);
}

function activateDesktopMonitoring(url: string | undefined, targetSession?: Session) {
  if (monitoringTargetUrl === url && monitoringSession === targetSession) return;
  stopMonitoringSession?.();
  stopMonitoringSession = undefined;
  monitoringTargetUrl = url;
  monitoringSession = targetSession;
  if (!url || !targetSession) {
    disableDesktopMonitoring();
    return;
  }
  const fetchMonitoringConfig = () =>
    targetSession.fetch(desktopServerEndpoint(url, "/api/monitoring/config"), {
      signal: AbortSignal.timeout(8_000),
    });
  const refreshMonitoringUser = () => {
    if (monitoringSession === targetSession && monitoringTargetUrl === url)
      void refreshDesktopMonitoringUser(fetchMonitoringConfig);
  };
  targetSession.cookies.on("changed", refreshMonitoringUser);
  stopMonitoringSession = () =>
    targetSession.cookies.removeListener("changed", refreshMonitoringUser);
  void configureDesktopMonitoring(fetchMonitoringConfig, {
    version: app.getVersion(),
    base: url,
  });
}

async function openAppOnce(targetUrl: string, switching: boolean) {
  projectRunner?.reset();
  targetUrl = desktopEntryUrl(targetUrl);
  cloudComputer?.stop(); cloudComputer = undefined; cloudComputerOwner = undefined;
  if (!accountComputer?.online() || switching) {
    hostComputer?.activate(currentSetup?.mode === "new" && targetUrl === localStack.webUrl());
  }
  const target = await resolveSessionForTarget(targetUrl);
  // The launcher owns a separate profile and a local throwaway identity. Never
  // use this path for a remote server or copy the normal application's cookies.
  if(process.env.MYCELLIOS_DEV_ACCOUNT && PERFORMANCE_USER_DATA && process.env.MYCELLIOS_DEV_STACK) {
    const local=new URL(targetUrl);
    if(local.hostname!=="127.0.0.1" || local.protocol!=="http:")throw Error("Dev requires its isolated loopback server.");
    const account=JSON.parse(await readFile(process.env.MYCELLIOS_DEV_ACCOUNT,"utf8"));
    const response=await target.value.fetch(`${local.origin}/api/auth/sign-in/email`,{
      method:"POST",credentials:"include",redirect:"error",headers:{"content-type":"application/json",origin:local.origin},
      body:JSON.stringify(account),signal:AbortSignal.timeout(10000),
    });
    if(!response.ok)throw Error("The isolated development account could not sign in.");
  }
  target.value.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    for (const name of Object.keys(headers)) if (name.toLowerCase() === "content-security-policy")
      headers[name] = headers[name]!.map(policy => desktopProjectPolicy(details.url, details.resourceType, policy));
    callback({ responseHeaders: headers });
  });
  // A failed switch must leave telemetry with the window that remains selected.
  if (mainWindow === null) activateDesktopMonitoring(targetUrl, target.value);
  const previous = mainWindow;
  let win: BrowserWindow | null = null;
  try {
    const documentError = await probeDocument(targetUrl);
    if (documentError !== null) {
      throw new Error(documentError);
    }
    const restoreCloudRenderer = await installBundledRenderer(
      targetUrl,
      target.value,
      target.partition,
      currentSetup?.mode === "new",
    );
    const created = createWindow(
      targetUrl,
      target.partition,
      !switching && previous === null ? restoreCloudRenderer : undefined,
    );
    win = created.win;
    // On launch the web app's error screen stays up so its Refresh can recover;
    // switching to a server that cannot render keeps the previous one instead.
    const loaded = await created.loaded;
    if (loaded === "failed" && switching) {
      throw new Error("The server page did not become ready.");
    }
    if (loaded !== "failed" && manualDesktopUpdater) {
      void acknowledgeManualUpdate(app.getPath("userData"), process.execPath, app.getVersion(), process.pid, process.argv)
        .catch(() => console.warn("Could not record Desktop update startup"));
      scheduleManualUpdatePrune();
    }
    currentTargetUrl = targetUrl;
    activateDesktopMonitoring(targetUrl, target.value);
    setupError = null;
    // Keep the previous window until the caller commits (after setup.json is written).
    pendingPreviousWindow =
      previous !== null && !previous.isDestroyed() && previous !== win ? previous : null;
    if (pendingPreviousWindow !== null) pendingPreviousWindow.hide();
    return true;
  } catch (error) {
    reportDesktopError(error, "desktop.startup");
    pendingPreviousWindow = null;
    // Keep the previous app window so Cancel / close can restore it.
    if (previous !== null && !previous.isDestroyed()) mainWindow = previous;
    // Switching from inside the app: stay on the server in use; the app reports the failure.
    if (switching && quietServerSwitch && previous !== null && !previous.isDestroyed()) {
      if (win !== null && !win.isDestroyed()) win.destroy();
      previous.show();
      previous.focus();
      return false;
    }
    // Show the setup window BEFORE destroying the failed one: on Windows/Linux,
    // destroying the last window fires "window-all-closed" -> app.quit() before
    // showSetupWindow() runs, so the app silently exits instead of showing this error.
    showSetupWindow(`Could not open that server. ${openFailureDetail(error)}`, switching ? undefined : targetUrl);
    if (win !== null && !win.isDestroyed()) win.destroy();
    return false;
  }
}

function syncHostComputerAccess() {
  hostComputer?.activate(
    currentSetup?.mode === "new" &&
      mainWindow !== null &&
      !mainWindow.isDestroyed() &&
      appWindowTargets.get(mainWindow) === localStack.webUrl(),
  );
  installApplicationMenu();
}

/** Drop the previous app window after the new server is opened and persisted. */
function commitPendingAppSwitch() {
  syncHostComputerAccess();
  const previous = pendingPreviousWindow;
  pendingPreviousWindow = null;
  if (previous !== null && !previous.isDestroyed() && previous !== mainWindow) previous.destroy();
}

/**
 * Undo an open that could not be persisted. When a prior session exists, restore
 * it. On first run keep the connected window so the user can retry save.
 */
function abandonPendingAppSwitch(
  previousSetup: DesktopSetup | null,
  previousUrl: string | null,
): "restored" | "kept" {
  const previous = pendingPreviousWindow;
  pendingPreviousWindow = null;
  if (previous !== null && !previous.isDestroyed()) {
    const failed = mainWindow;
    if (failed !== null && !failed.isDestroyed() && failed !== previous) failed.destroy();
    mainWindow = previous;
    currentSetup = previousSetup;
    currentTargetUrl = previousUrl;
    activateDesktopMonitoring(previousUrl ?? undefined, previous.webContents.session);
    syncHostComputerAccess();
    // If setup was already closed (e.g. during a slow write), make the restored
    // session visible — otherwise macOS can be left with no shown window.
    if (setupWindow === null || setupWindow.isDestroyed()) {
      clearTimeout(warmWindowTimer);
      previous.show();
      previous.focus();
    }
    return "restored";
  }
  return "kept";
}

/** Watch for a renderer crash until setup is persisted (or the switch is abandoned). */
function watchRendererUntilCommitted(win: BrowserWindow) {
  let crashed = false;
  const onGone = () => {
    crashed = true;
  };
  win.webContents.once("render-process-gone", onGone);
  return {
    crashed: () => crashed || (!win.isDestroyed() && win.webContents.isCrashed()),
    dispose: () => {
      if (!win.isDestroyed()) win.webContents.removeListener("render-process-gone", onGone);
    },
  };
}

function destroySetupWindow() {
  const setup = setupWindow;
  setupWindow = null;
  if (setup !== null && !setup.isDestroyed()) setup.destroy();
}

/** Best-effort restore of setup.json after a failed save that already wrote disk. */
async function rollbackSetupFile(userDataDir: string, previousSetup: DesktopSetup | null) {
  try {
    if (previousSetup !== null) await writeSetup(userDataDir, previousSetup);
    else await clearSetup(userDataDir);
  } catch {
    // Disk rollback is best-effort; callers already restored in-memory state when possible.
  }
}

/**
 * After a renderer crash around save: restore prior setup when possible, otherwise
 * drop the crashed first-run window so setup remains the only recovery surface.
 */
async function recoverFromCrashedSave(
  userDataDir: string,
  previousSetup: DesktopSetup | null,
  previousUrl: string | null,
): Promise<string> {
  const outcome = abandonPendingAppSwitch(previousSetup, previousUrl);
  await rollbackSetupFile(userDataDir, previousSetup);
  if (outcome === "kept") {
    if (mainWindow !== null && !mainWindow.isDestroyed()) mainWindow.destroy();
    mainWindow = null;
    currentSetup = previousSetup;
    currentTargetUrl = previousUrl;
    if (previousUrl) {
      const restored = await resolveSessionForTarget(previousUrl);
      activateDesktopMonitoring(previousUrl, restored.value);
    } else activateDesktopMonitoring(undefined);
  }
  const message =
    previousSetup !== null
      ? "Could not open that server. Renderer stopped. The previous instance was restored for the next launch."
      : "Could not open that server. Renderer stopped.";
  showSetupWindow(message);
  return message;
}

function safeOrigin(targetUrl: string) {
  try {
    return new URL(targetUrl).origin;
  } catch {
    return null;
  }
}

// A second launch on Linux/Windows would rerun host-computer setup, overwrite
// the saved token and restart the local stack under the running instance.
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if(ISOLATED_DEV)process.on("message",(message)=>{
  if(message && typeof message==="object" && "type" in message && message.type==="mycellios-dev-stop")app.quit();
  if(message && typeof message==="object" && "type" in message && message.type==="mycellios-dev-focus") {
    const window=secondInstanceWindow(setupWindow,mainWindow);if(window)revealSecondInstanceWindow(window);
  }
});
if(ISOLATED_DEV && process.connected)process.once("disconnect",()=>app.quit());
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    if (quitting) return;
    const hostedApp = parseOpenHostedAppArgument(argv);
    if (hostedApp && hostedAppWindows) { hostedAppWindows.request(hostedApp); return; }
    if (hostedApp) launchHostedApp = hostedApp;
    const win = secondInstanceWindow(setupWindow, mainWindow);
    if (win === null) { reopenRetainedConnection?.(); return; }
    revealSecondInstanceWindow(win);
  });
}

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return;
  if (process.platform === "win32" && !storeBuild) app.setAppUserModelId(app.isPackaged
    ? "com.mycellios.agent.desktop" : "com.mycellios.agent.desktop.dev");
  installSessionPermissions(session.defaultSession, permissionTarget);
  const userDataDir = app.getPath("userData");
  // Opening the app while the update worker copies this profile aborts the update.
  if (manualDesktopUpdater && catalogPackage === "windows-x64" &&
      await manualUpdateBlocksStartup(userDataDir, process.argv)) {
    dialog.showMessageBoxSync({ type: "info", title: "Mycellios", noLink: true, buttons: ["OK"],
      message: "Mycellios is installing an update.",
      detail: "It will open by itself when the update finishes. Opening it now would interrupt the installation." });
    app.quit();
    return;
  }
  desktopDiagnostics = startDesktopDiagnostics(userDataDir, app.getVersion(), process.platform);
  process.on("uncaughtExceptionMonitor", error => recordDesktopDiagnostic("main_failure", desktopExceptionFields(error)));
  app.on("render-process-gone", (_event, _contents, details) => recordDesktopDiagnostic("renderer_exit", {reason:details.reason,exitCode:details.exitCode}));
  app.on("child-process-gone", (_event, details) => recordDesktopDiagnostic("child_exit", {reason:details.reason,exitCode:details.exitCode}));
  powerMonitor.on("suspend", () => {
    recordDesktopDiagnostic("suspend");
    // Best effort: the server records that this PC went to sleep rather than away.
    void accountComputer?.announceSleep();
  });
  powerMonitor.on("resume", () => recordDesktopDiagnostic("resume"));
  await loadBackgroundPreference(userDataDir);
  serverDirectory = new ServerDirectory({
    read: () => readPrivateFile(path.join(userDataDir, "servers.json"), 65536),
    write: raw => writePrivateFile(path.join(userDataDir, "servers.json"), raw),
  });
  await serverDirectory.load();
  registerServerDirectoryIpc(ipcMain, { directory: serverDirectory, fromMain: fromUpdateWindow, current: () => currentTargetUrl });
  ipcMain.handle("desktop.servers.manage", async (event, selected: unknown) => {
    if (!fromUpdateWindow(event)) throw new Error("Servers require the main app window");
    if (hostComputer?.hasActiveWork() || cloudComputer?.busy() || accountComputer?.busy()) throw new Error("Finish active work before changing servers");
    if (!await prepareRendererUpdate()) throw new Error("Save drafts and finish calls before changing servers");
    if (selected !== undefined && (typeof selected !== "string" || !serverDirectory.list().some(entry => entry.serverUrl === selected))) throw new Error("Unknown server");
    preferredServer = typeof selected === "string" ? selected : null;
    showSetupWindow();
  });
  ipcMain.handle("desktop.setup.servers", event => {
    if (!fromSetupWindow(event)) throw new Error("Setup is not active");
    return serverDirectory.list();
  });
  ipcMain.handle("desktop.setup.forgetServer", async (event, url: unknown) => {
    if (!fromSetupWindow(event) || typeof url !== "string" || setupSaveInProgress) throw new Error("Setup is busy");
    if (normalizeServerUrl(url) === normalizeServerUrl(currentTargetUrl ?? "")) throw new Error("Cannot forget the current server");
    await serverDirectory.remove(url); return serverDirectory.list();
  });

  if (manualDesktopUpdater && catalogPackage === "windows-x64" && app.isPackaged)
    windowsPolicy = await windowsUpdatePolicy(app.getAppPath());
  const idleWindows = windowsPolicy.mode === "authenticode" && windowsPolicy.idleUpdates;
  updatePreferences = new UpdatePreferences({
    packaged: app.isPackaged,
    allowed: !DISABLE_AUTO_UPDATE && Boolean(manualDesktopUpdater || updaterSupport(updaterEnvironment).supported),
    // Signing and the physical upgrade qualification are independent gates.
    installSupported: idleWindows,
    autoInstallByDefault: idleWindows,
    read: () => readPrivateFile(path.join(userDataDir, "update-preferences.json"), 4096).catch(error => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }),
    write: raw => writePrivateFile(path.join(userDataDir, "update-preferences.json"), raw),
    state: () => desktopUpdater.state(), download: () => desktopUpdater.download(), install: force => installUpdate(force),
    cancelInstall: () => manualDesktopUpdater?.cancelInstall() ?? Promise.resolve(desktopUpdater.state()),
    busy: desktopUpdateBusy,
    prepare: prepareRendererUpdate,
    relaunch: async () => {
      const win = mainWindow; if (!win || win.isDestroyed()) throw new Error("The app window changed");
      try {
        await win.webContents.session.cookies.flushStore(); await win.webContents.session.flushStorageData();
        await accountComputer?.freezeForUpdate();
        await Promise.all([accountComputer?.beginUpdate(), cloudComputer?.beginUpdate()]);
        await hostComputer?.prepareUpdate();
        app.relaunch(); quitting = true; app.quit();
      } catch (error) {
        hostComputer?.cancelUpdate(); cloudComputer?.cancelUpdate(); accountComputer?.cancelUpdate(); accountComputer?.start(); throw error;
      }
    },
  });
  await updatePreferences.load();
  const updatePolicyTimer = setInterval(() => { if (!quitting) void updatePreferences?.tick(); }, 2_000);
  updatePolicyTimer.unref(); app.once("before-quit", () => clearInterval(updatePolicyTimer));
  const revealChat = (target: { scope: string; botId: string; respond?: boolean }) => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      revealSecondInstanceWindow(mainWindow);
      mainWindow.webContents.send("desktop.companions.select", target);
  };
  floatingChats = new FloatingChats({
    main: () => mainWindow,
    load: loadAppUrl,
    external: destination => {
      const safe = safeExternalUrl(destination);
      if (safe) openExternalLink(safe);
    },
    reveal: revealChat,
    onEmpty: () => {
      if (!quitting && !keepRunningInBackground && mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
        revealSecondInstanceWindow(mainWindow);
      }
    },
  });
  const hostedAppsFile = path.join(userDataDir, "hosted-apps.json");
  const hostedAppsStore = new HostedAppsStore({
    read: () => readPrivateFile(hostedAppsFile, 262_144),
    write: raw => writePrivateFile(hostedAppsFile, raw),
  }, error => reportDesktopError(error, "desktop.hostedApps"));
  await hostedAppsStore.load();
  const hostedAppIcons = path.join(userDataDir, "hosted-app-icons");
  hostedAppWindows = new HostedAppWindows({
    main: () => mainWindow,
    load: loadAppUrl,
    external: destination => {
      const safe = safeExternalUrl(destination);
      if (safe) openExternalLink(safe);
    },
    revealMain: () => { if (mainWindow && !mainWindow.isDestroyed()) revealSecondInstanceWindow(mainWindow); },
    icon: target => {
      const installed = hostedAppsStore.get(target);
      const file = installed?.iconDigest && process.platform !== "darwin"
        ? path.join(hostedAppIcons, `${iconFileStem(target)}${process.platform === "win32" ? ".ico" : ".png"}`)
        : null;
      return file && existsSync(file)
        ? file : windowIcon(import.meta.dirname, path.resolve(import.meta.dirname, ".."), process.platform);
    },
    title: target => hostedAppsStore.get(target)?.title,
    bounds: { get: key => hostedAppsStore.bounds(key), save: (key, bounds) => hostedAppsStore.saveBounds(key, bounds) },
    displays: () => screen.getAllDisplays().map(display => display.workArea),
    report: error => reportDesktopError(error, "desktop.hostedApps"),
    onEmpty: () => {
      if (!quitting && !keepRunningInBackground && mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible() &&
          !floatingChats?.liveWindows().length) {
        revealSecondInstanceWindow(mainWindow);
      }
    },
  });
  installHostedAppsIpc({
    handle: (channel, listener) => ipcMain.handle(channel, (event, ...args) => listener(event, ...args)),
    allowed: event => fromUpdateWindow(event as Electron.IpcMainInvokeEvent),
    windows: hostedAppWindows,
    store: hostedAppsStore,
    shortcuts: {
      platform: process.platform,
      iconDirectory: hostedAppIcons,
      startMenu: path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs"),
      applications: path.join(app.getPath("home"), ".local", "share", "applications"),
      // An AppImage starts again through its own file, not its mounted executable.
      launcher: {
        exec: process.env.APPIMAGE ?? process.execPath,
        args: app.isPackaged ? [] : [path.resolve(process.argv[1] ?? ".")],
      },
      appUserModelId: process.platform === "win32"
        ? (app.isPackaged ? "com.mycellios.agent.desktop" : "com.mycellios.agent.desktop.dev") : undefined,
      writeShortcutLink: (file, operation, options) => shell.writeShortcutLink(file, operation, options),
      fs: { mkdir, writeFile: (file, data, options) => writeFile(file, data, options), rm },
    },
    currentSpace: () => mainScopeSpace,
    mainUrl: () => mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.getURL() : null,
    coverIcon: async url => {
      if (!mainWindow || mainWindow.isDestroyed()) throw new Error("Open the main Mycellios window first");
      const response = await mainWindow.webContents.session.fetch(url, {
        redirect: "error", signal: AbortSignal.timeout(15_000),
      });
      const image = nativeImage.createFromBuffer(await readCover(response));
      if (image.isEmpty()) throw new Error("The app cover is not an image");
      const { width, height } = image.getSize();
      const side = Math.min(width, height);
      return image
        .crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side })
        .resize({ width: 256, height: 256, quality: "best" })
        .toPNG();
    },
    report: error => reportDesktopError(error, "desktop.hostedApps"),
  });
  ipcMain.handle("desktop.chat.return", event => floatingChats!.returnToMain(event.sender, event.senderFrame));
  quickAsk = new QuickAsk({
    main: () => mainWindow,
    scope: () => mainChatScope,
    load: loadAppUrl,
    reveal: revealChat,
    revealMain: () => {
      const win = secondInstanceWindow(setupWindow, mainWindow);
      if (win === null) reopenRetainedConnection?.();
      else revealSecondInstanceWindow(win);
    },
    external: destination => {
      const safe = safeExternalUrl(destination);
      if (safe) openExternalLink(safe);
    },
    focusApp: () => { if (process.platform === "darwin") app.focus({ steal: true }); },
    now: () => Date.now(),
    display: () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea,
  });
  ipcMain.handle("desktop.quickAsk.close", event => quickAsk!.closeFrom(event.sender, event.senderFrame));
  ipcMain.handle("desktop.quickAsk.sent", (event, botId: unknown) => quickAsk!.sent(event.sender, event.senderFrame, botId));
  if (!registerQuickAskShortcut(globalShortcut, () => { if (!quitting) quickAsk?.toggle(); })) {
    console.warn("Quick Ask shortcut is already used by another application.");
  }
  app.once("will-quit", () => globalShortcut.unregister(QUICK_ASK_ACCELERATOR));
  desktopCompanions = await installDesktopCompanions({
    mainWindow: () => mainWindow,
    profile: userDataDir, allowed: fromUpdateWindow, reveal: revealChat,
    requestReply: request => {
      if (!mainWindow || mainWindow.isDestroyed()) throw new Error("The app is unavailable");
      mainWindow.webContents.send("desktop.companions.question", request);
    },
    openChat: target => floatingChats!.open(target),
    scopeChanged: scope => {
      mainChatScope = scope;
      floatingChats!.account(scope);
      try {
        const parsed: unknown = scope ? JSON.parse(scope) : null;
        mainScopeSpace = Array.isArray(parsed) && typeof parsed[1] === "string" ? parsed[1] : null;
        hostedAppWindows!.account(scope);
      } catch (error) {
        mainScopeSpace = null;
        hostedAppWindows!.account("");
        reportDesktopError(error, "desktop.hostedApps");
      }
    },
  });
  voiceOverlay = installVoiceOverlay({ mainWindow: () => mainWindow, allowed: fromUpdateWindow, keepAbove: win => keepCompanionAbove(win) });
  if (launchHostedApp) { hostedAppWindows.request(launchHostedApp); launchHostedApp = null; }
  ipcMain.handle("desktop.settings.state", event => {
    if (!fromUpdateWindow(event)) throw new Error("Settings require the main app window");
    return appBehavior!.state();
  });
  ipcMain.handle("desktop.settings.fonts", event => {
    if (!fromUpdateWindow(event)) throw new Error("Settings require the main app window");
    return installedFonts(process.platform);
  });
  ipcMain.handle("desktop.settings.logo", (event, png: unknown) => {
    if (!fromUpdateWindow(event) || !validDesktopIcon(png)) throw new Error("Invalid app icon");
    const image = png === null ? nativeImage.createFromPath(path.join(import.meta.dirname, "assets", process.platform === "darwin" ? "icon-macos.png" : "icon.png")) : nativeImage.createFromDataURL(png);
    if (image.isEmpty()) throw new Error("Invalid app icon");
    mainWindow?.setIcon(image); app.dock?.setIcon(image);
  });
  ipcMain.handle("desktop.settings.update", (event, patch: unknown) => {
    if (!fromUpdateWindow(event)) throw new Error("Settings require the main app window");
    return appBehavior!.update(patch);
  });
  contributionRuntime = new ContributionRuntime({
    platform: process.platform,
    // A development build has no bundled runtime manifest; it may borrow an installed
    // Desktop's verified one, or a pinned component descriptor run through this source
    // tree's own privileged scripts (the macOS PKG path included). Packaged builds always
    // use their own resources.
    ...(developmentContributionResources({
      packaged: app.isPackaged, platform: process.platform,
      value: process.env.MYCELLIOS_DEV_CONTRIBUTION_RESOURCES,
      sourceScripts: path.join(app.getAppPath(), "scripts"),
    }) ?? { resources: process.resourcesPath }),
    userData: userDataDir,
    programFiles: process.env.ProgramFiles ?? "C:\\Program Files",
    programData: process.env.ProgramData ?? "C:\\ProgramData",
  });
  // A CLI sign-in the person starts from Mycellios opens its page in their own browser. Managed CLIs
  // check their vendor channel and the blocklist from main at startup and daily (no account data).
  // Models that run on this PC (specs/local-models/spec.md); nothing loads until asked.
  const localModels = new LocalModels(path.join(userDataDir, "local-models"));
  const pairedAntseed = osSecretStoreUsable(process.platform, safeStorage)
    ? createPairedAntseedSecrets(userDataDir, process.platform, safeStorage) : undefined;
  closeLocalModels = () => localModels.shutdown();
  const agentEngine = createDesktopAgentEngine(userDataDir, () => hostComputer?.executionScope(), undefined,
    { openExternal: (url) => shell.openExternal(url) }, undefined,
    {
      checkUpdates: true,
      deviceModels: (modelId) => localModels.endpoint(modelId),
      pairedAntseed: pairedAntseed ? async (owner, reference) => ({
        baseUrl: PAIRED_ANTSEED_BASE_URL,
        apiKey: await pairedAntseed.resolve(owner, reference),
        contextWindow: 32_768,
      }) : undefined,
    });
  const nativeRoot = app.isPackaged
    ? path.join(process.resourcesPath, "local-server")
    : path.join(app.getAppPath(), "local-server");
  const nativeResources = localResourcePaths(nativeRoot);
  // Existing Compose installations retain their database, ports, and service lifecycle.
  const nativeLocalStack =
    !existsSync(path.join(stackDir(userDataDir), ".env")) &&
    existsSync(nativeResources.entry);
  // Compose containers reach the executor through Docker's host gateway, so only that
  // legacy stack listens beyond loopback. The native stack and the account/cloud relays
  // connect over 127.0.0.1; other machines on the network must not reach the executor.
  const hostComputerListen = nativeLocalStack ? { hostname: "127.0.0.1" } : {};
  const localVoice = new LocalVoice(
    path.join(app.getPath("userData"), "voice-models"),
    path.join(app.getAppPath(), "dist", process.platform === "win32" ? "voice-node.exe" : "voice-node"),
  );
  systemDictation = await installSystemDictation({
    allowed: fromUpdateWindow, voice: localVoice, keepAbove: win => keepCompanionAbove(win),
    read: () => readPrivateFile(path.join(userDataDir, "system-dictation.json"), 4096).catch(() => null),
    write: raw => writePrivateFile(path.join(userDataDir, "system-dictation.json"), raw),
  });
  const animationRenderer = desktopAnimationRenderer(path.join(app.getAppPath(), "dist"), userDataDir, localVoice);
  const nativeScreen = installWindowsNativeScreen(() => mainWindow);
  // New This PC Micos get a visible folder in the OS home; an isolated profile keeps its own.
  const micoFolders = PERFORMANCE_USER_DATA
    ? path.join(userDataDir, "Mycellios", "Micos")
    : path.join(app.getPath("home"), "Mycellios", "Micos");
  for (;;) {
    try { hostComputer = await startDesktopExecutor(() => prepareHostComputer(userDataDir, agentEngine, hostComputerListen, appControlComponent(), micoFolders,
      // Every password use asks here, over the app window; no window means no.
      {
        approve: (request) => {
          nativeScreen?.stop();
          return approvePasswordUse(mainWindow, request, (window, options) => dialog.showMessageBox(window, options));
        },
        unlock: (request) => {
          nativeScreen?.stop();
          return (bitwardenUnlock ??= createBitwardenUnlockPrompt(() => mainWindow)).ask(request);
        },
      }, nativeScreen, t3CodeHandler(), animationRenderer), {
      // A development launcher may have exited and closed stderr. Report through
      // the desktop reporter so a diagnostic cannot itself throw EPIPE.
      report: code => reportDesktopError(new Error(`Desktop executor startup failed (${code})`), "desktop.startup"),
    }); break; }
    catch {
      // Do not open a working-looking chat with no native executor and swallow its cause.
      const result = await dialog.showMessageBox({ type: "error", title: "Mycellios", message: "The PC executor could not start.", detail: "Retry to start local execution.", buttons: ["Retry", "Close"], defaultId: 0, cancelId: 1, noLink: true });
      if (result.response !== 0) { app.quit(); return; }
    }
  }
  localStack = new LocalStackController({
    hostComputer: hostComputer?.connection,
    platform: process.platform,
    env: process.env,
    exists: existsSync,
    run: runDocker,
    stackDir: stackDir(userDataDir),
    resourceDir: stackResourceDir({
      packaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
    }),
    localWebUrl:
      process.env.RAKAZO_LOCAL_WEB_URL?.trim() ||
      (await readStackWebUrl(stackDir(userDataDir), LOCAL_WEB_URL)),
    imageTag: resolveImageTag({
      version: app.getVersion(),
      packaged: app.isPackaged,
      override: process.env.RAKAZO_IMAGE_TAG,
    }),
    probe: (url, signal, token) => probeManagedStack(url, token, signal),
    randomHex: (bytes) => randomBytes(bytes).toString("hex"),
    onState: (state) => {
      if (setupWindow !== null && !setupWindow.isDestroyed()) {
        setupWindow.webContents.send("desktop.setup.stack.changed", state);
      }
    },
  });
  if (nativeLocalStack) {
    const localDataDir = path.join(userDataDir, "local-data");
    let localDataKey: string | undefined;
    try {
      localDataKey = await loadLocalDataKey({
        userDataDir,
        platform: process.platform,
        store: safeStorage,
        protectedDataExists: await localIdentityIsProtected(localDataDir),
      });
    } catch (error) {
      // Unprotected data still starts as before; protected data reports that its key is
      // unavailable from the local server instead of starting an empty installation.
      reportDesktopError(error, "desktop.startup");
    }
    localStack = new LocalNativeStackController({
      dataDir: localDataDir,
      stackDir: stackDir(userDataDir),
      webRoot: app.isPackaged
        ? path.join(process.resourcesPath, "web")
        : path.resolve(app.getAppPath(), "../web/dist"),
      migrationsRoot: nativeResources.migrationsRoot,
      localWebUrl: await readStackWebUrl(stackDir(userDataDir), LOCAL_WEB_URL),
      build: app.getVersion(),
      hostComputer: hostComputer?.connection,
      launch: (configFile) =>
        utilityProcess.fork(nativeResources.entry, [], {
          env: {
            ...nativeEnvironment(),
            NODE_ENV: "production",
            RAKAZO_LOCAL_SERVER_CONFIG: configFile,
            ...(localDataKey ? { RAKAZO_LOCAL_DATA_KEY: localDataKey } : {}),
          },
          serviceName: "Local agent server",
          stdio: "pipe",
        }),
      onState: (state) => {
        if (setupWindow && !setupWindow.isDestroyed())
          setupWindow.webContents.send("desktop.setup.stack.changed", state);
      },
    });
  }
  currentSetup = await readSetup(userDataDir);
  const envUrl = readEnv("WEB_URL");
  const knownTarget = normalizeServerUrl(envUrl ?? currentSetup?.serverUrl ?? "");
  if (knownTarget) await serverDirectory.remember({mode: currentSetup?.serverUrl === knownTarget ? currentSetup.mode : "existing", serverUrl: knownTarget}).catch(() => {});
  // Development builds get a new loopback port on each launch; forget the earlier ones.
  if (knownTarget && ISOLATED_DEV)
    await serverDirectory.forgetOtherLoopback(knownTarget).catch(() => {});
  const target = resolveStartupTarget({
    envUrl,
    saved: currentSetup,
    forceSetup: process.env.RAKAZO_FORCE_SETUP === "1",
  });
  if (process.env.RAKAZO_PERFORMANCE_CLEAR_CACHE === "1") {
    const cacheSessions = new Set<Session>([session.defaultSession]);
    if (target.kind === "app") {
      cacheSessions.add((await resolveSessionForTarget(target.url)).value);
    }
    await Promise.all(
      [...cacheSessions].flatMap((value) => [value.clearCache(), value.clearCodeCaches({})]),
    );
    markOnce("rk:main:caches-cleared");
  }

  const icon = developmentIcon();
  if (process.platform === "darwin" && icon) app.dock?.setIcon(icon);
  installApplicationMenu();
  const browserAuthAttempts = new Map<string, AbortController>();
  // Development builds may opt one loopback preview page in; packaged builds ignore it.
  const contributionDevOrigin = developmentContributionOrigin(app.isPackaged, process.env.MYCELLIOS_DEV_CONTRIBUTION_ORIGIN);
  // The Store package cannot install the contribution Windows service.
  const contributionRequest = (event: Electron.IpcMainInvokeEvent) =>
    !storeBuild && fromMainWindow(event) && event.senderFrame !== null &&
    mayManageContribution(event.senderFrame.url, event.senderFrame === event.sender.mainFrame, contributionDevOrigin);
  if (videoStudioEnabled(process.env.MYCELLIOS_VIDEO_STUDIO)) installAppsStudio({ userData: userDataDir, context: async event => {
    const captured = mainWindow;
    if (!captured || !fromMainWindow(event) || event.senderFrame !== event.sender.mainFrame || !hostComputer?.isEnabled() || !isCloudComputerRequest(event)) throw new Error("Apps necesita el acceso ya autorizado a este PC y tu sesión de Mycellios.");
    const identity = await getCloudComputer().identity();
    const space = await nativeProjectSpace(captured) ?? identity.spaceId;
    const server = projectServer();
    if (!server || !space || JSON.stringify(identity) !== cloudComputerOwner || mainWindow !== captured || captured.isDestroyed() || event.senderFrame?.url !== captured.webContents.getURL() || !hostComputer.isEnabled()) throw new Error("La cuenta o el Space han cambiado. Reconecta el PC desde Mycellios.");
    return { owner: identity.userId, space, server };
  },videoRequest:async(event,scope,action,payload)=>{
    const window=mainWindow;
    if(!window||!fromMainWindow(event)||event.senderFrame!==event.sender.mainFrame||projectServer()!==scope.server||!hostComputer?.isEnabled())throw new Error("La sesión del editor ha cambiado.");
    const before=await nativePreviewContext(window);
    if(before[0]!==scope.owner||before[1]!==scope.space)throw new Error("La cuenta o el espacio han cambiado.");
    const response=await window.webContents.session.fetch(`${scope.server}/rpc/models/mycelliosVideoEdit`,{
      method:"POST",credentials:"include",redirect:"error",bypassCustomProtocolHandlers:true,signal:AbortSignal.timeout(180000),
      headers:{"content-type":"application/json",origin:new URL(scope.server).origin,"x-rakazo-space-id":scope.space},
      body:JSON.stringify({json:{action,payload:JSON.stringify(payload)}}),
    });
    if(!response.ok){await response.body?.cancel();throw new Error("No se pudo conectar el editor al monedero Mycellios. El trabajo no se reenviará.");}
    const {bounded}=await import("./video-edit-provider.js");
    const value=JSON.parse(Buffer.from(await bounded(response,100_000_000)).toString("utf8"));
    if(mainWindow!==window||window.isDestroyed()||projectServer()!==scope.server||!hostComputer?.isEnabled()
      ||event.senderFrame?.url!==window.webContents.getURL()||JSON.stringify(await nativePreviewContext(window))!==JSON.stringify(before))throw new Error("La sesión del editor ha cambiado.");
    if(!("json" in value))throw new Error("Respuesta del monedero no válida.");return value.json;
  } });
  const turboGpu = new TurboGpu(path.join(app.getPath("userData"), "turbo-gpu-v1.json"));
  const turboStartup = turboGpu.compareOnStartup().catch(() => undefined);
  ipcMain.handle("desktop.turboGpu", async (event, action: unknown) => {
    await turboStartup;
    const win = mainWindow;
    const frame = event.senderFrame;
    const trusted = () => !!win && !win.isDestroyed() && mainWindow === win && !!frame &&
      event.sender === win.webContents && frame === event.sender.mainFrame &&
      mayManageContribution(frame.url, true);
    return turboGpu.run(action, trusted, async operation => {
      if (!win || !trusted()) return false;
      const es = app.getLocale().startsWith("es");
      const install = operation === "install-enable";
      const enable = install || operation === "enable";
      const preparation = es
        ? "Desktop reutilizará PyTorch con CUDA si es compatible. Si hace falta, lo descargará de PyPI (unos 4 GB, requiere 15 GB libres) y lo instalará automáticamente solo para tu usuario.\n\n"
        : "Desktop will reuse compatible CUDA-enabled PyTorch. If needed, it will download it from PyPI (about 4 GB, requires 15 GB free) and install it automatically for your user account only.\n\n";
      const installation = install ? (es
        ? "Tras medir la GPU, Desktop solicitará permiso de administrador para descargar unos 370 MB de GitHub (GPU Unlock 2.0.0 de Zagitta) y NVIDIA, instalar dependencias de compilación de tu distribución y compilar el módulo del kernel con DKMS. Revertir GRUB deja los paquetes instalados.\n\n"
        : "After testing the GPU, Desktop will request administrator access to download about 370 MB from GitHub (Zagitta GPU Unlock 2.0.0) and NVIDIA, install build dependencies from your distribution and build the kernel module with DKMS. Undoing the GRUB change leaves packages installed.\n\n") : "";
      const label = operation === "measure" ? (es ? "Medir GPU" : "Measure GPU")
        : install ? (es ? "Instalar y activar" : "Install and enable")
        : enable ? (es ? "Activar Turbo GPU" : "Enable Turbo GPU") : (es ? "Desactivar Turbo GPU" : "Disable Turbo GPU");
      const result = await dialog.showMessageBox(win, {
        type: enable ? "warning" : "question", message: label,
        detail: operation === "measure" ? preparation + (es ? "Se ejecutará una prueba local de carga de la GPU." : "This runs a local GPU load test.")
          : enable ? preparation + installation + (es ? "Se medirá la GPU ahora y una vez al abrir Desktop tras reiniciar. Se solicitará permiso de administrador para cambiar el arranque de Linux (GRUB) para cargar GPU Unlock. Podrías perder la salida de vídeo. Reinicia manualmente cuando quieras. Para recuperar el arranque, quita gpu_unlock.targets de la entrada de GRUB."
            : "Desktop will test your GPU now and once on launch after reboot. It requests administrator permission to change Linux boot settings (GRUB) for GPU Unlock. You may lose video output. Reboot manually when ready. To recover, remove gpu_unlock.targets from the GRUB entry.")
          : (es ? "Se solicitará permiso para retirar el cambio de arranque de GPU Unlock." : "This requests permission to undo the GPU Unlock boot change."),
        ...(enable ? { checkboxLabel: es ? "Entiendo y acepto el riesgo" : "I understand and accept the risk", checkboxChecked: false } : {}),
        buttons: [es ? "Cancelar" : "Cancel", label], defaultId: 0, cancelId: 0, noLink: true,
      });
      return result.response === 1 && (!enable || result.checkboxChecked);
    });
  });
  ipcMain.handle("desktop.runtime.status", (event) => {
    if (!contributionRequest(event)) throw new Error("Contribution requires the Mycellios application.");
    return contributionRuntime.status();
  });
  ipcMain.handle("desktop.runtime.enroll", (event, bundle: unknown) => {
    if (!contributionRequest(event)) throw new Error("Contribution requires the Mycellios application.");
    return contributionRuntime.enroll(bundle);
  });
  ipcMain.handle("desktop.runtime.repair", (event, bundle: unknown) => {
    if (!contributionRequest(event)) throw new Error("Contribution requires the Mycellios application.");
    return contributionRuntime.repair(bundle);
  });
    ipcMain.handle("desktop.runtime.identify", (event) => {
      if (!contributionRequest(event)) throw new Error("Contribution requires the Mycellios application.");
      return contributionRuntime.identify();
    });
    ipcMain.handle("desktop.runtime.upgrade", (event) => {
      if (!contributionRequest(event)) throw new Error("Contribution requires the Mycellios application.");
      return contributionRuntime.upgrade();
    });
  const cancelBrowserAuth = () => {
    for (const attempt of browserAuthAttempts.values()) attempt.abort();
    browserAuthAttempts.clear();
  };
  app.on("before-quit", cancelBrowserAuth);
  ipcMain.handle("desktop.oauth.open", async (event, url: unknown) => {
    if (
      !fromMainWindow(event) ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof url !== "string" ||
      url.length > 16_384
    )
      throw new Error("Invalid sign-in request.");
    if (browserAuthAttempts.has(url) || browserAuthAttempts.size >= 8) {
      throw new Error("A sign-in attempt is already active. Cancel it and retry.");
    }
    const controller = new AbortController();
    browserAuthAttempts.set(url, controller);
    const stop = () => controller.abort();
    const expiry = setTimeout(stop, 10 * 60_000);
    expiry.unref();
    event.sender.once("destroyed", stop);
    event.sender.once("did-navigate", stop);
    controller.signal.addEventListener(
      "abort",
      () => {
        clearTimeout(expiry);
        event.sender.removeListener("destroyed", stop);
        event.sender.removeListener("did-navigate", stop);
        if (browserAuthAttempts.get(url) === controller) browserAuthAttempts.delete(url);
      },
      { once: true },
    );
    try {
      await openBrowserAuth(url, {
        signal: controller.signal,
        onClose: stop,
        openExternal: (target) => shell.openExternal(target),
        onCallback: (callback) => {
          if (!event.sender.isDestroyed()) event.sender.send("desktop.oauth.callback", callback);
        },
      });
    } catch {
      controller.abort();
      throw new Error("Could not open browser sign-in. Close other sign-in attempts and retry.");
    }
  });
  ipcMain.handle("desktop.oauth.cancel", (event, url: unknown) => {
    if (
      !fromMainWindow(event) ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof url !== "string"
    )
      return;
    browserAuthAttempts.get(url)?.abort();
  });
  const isManagedComputerRequest = (event: Electron.IpcMainInvokeEvent) =>
    fromMainWindow(event) &&
    event.senderFrame === event.sender.mainFrame &&
    currentSetup?.mode === "new" &&
    appWindowTargets.get(mainWindow!) === localStack.webUrl() &&
    safeOrigin(event.senderFrame.url) === safeOrigin(localStack.webUrl());
  const projectServer = () => mainWindow ? normalizeServerUrl(appWindowTargets.get(mainWindow) ?? "") : null;
  const scriptFile = (kind: "config" | "quota") => path.join(userDataDir, `local-scripts-${kind}.json`);
  const scriptSession = async (): Promise<ScriptSession | null> => {
    const window = mainWindow, server = projectServer();
    if (!window || window.isDestroyed() || !server) return null;
    const url = window.webContents.getURL(), session = window.webContents.session;
    const [owner, space] = await nativePreviewContext(window);
    if (!owner || !space) return null;
    const valid = async () => mainWindow === window && !window.isDestroyed() && projectServer() === server &&
      window.webContents.getURL() === url && JSON.stringify(await nativePreviewContext(window)) === JSON.stringify([owner, space]);
    return { binding: { server, owner, space }, valid, rpc: async (method, input) => {
      if (!await valid()) throw new Error("The application session changed.");
      const allowed = new Set(["preferences/micos", "routines/list", "routines/testRun", "threads/get", "threads/send", "threads/answer"]);
      if (!allowed.has(method)) throw new Error("Unsupported local script action");
      const response = await session.fetch(`${server}/rpc/${method}`, {
        method: "POST", credentials: "include", redirect: "error", bypassCustomProtocolHandlers: true,
        headers: { "content-type": "application/json", origin: new URL(server).origin, "x-rakazo-space-id": space },
        body: JSON.stringify({ json: input }), signal: AbortSignal.timeout(15000),
      });
      if (!response.ok || !await valid()) throw new Error("Local script action was refused by the current session.");
      const body = await response.json() as { json?: unknown }; return body.json;
    } };
  };
  const localScripts = new LocalScriptsHost({ configPath: scriptFile("config"), session: scriptSession,
    read: async kind => {
      const raw = await readPrivateFile(scriptFile(kind), 1024 * 1024);
      if (raw === null && existsSync(scriptFile(kind))) throw new Error("Invalid local script profile");
      return raw;
    },
    write: (kind, raw) => writePrivateFile(scriptFile(kind), raw) });
  let localScriptsReady = false;
  try { await localScripts.start(); localScriptsReady = true; }
  catch { await localScripts.close(); console.error("Local scripts could not start; automation remains disabled."); }
  app.once("before-quit", () => { void localScripts.close(); });
  ipcMain.handle("desktop.localScripts.state", event => {
    if (!fromUpdateWindow(event) || !localScriptsReady) throw new Error("Local scripts require the main app window.");
    return localScripts.state();
  });
  ipcMain.handle("desktop.localScripts.configure", (event, patch: unknown) => {
    if (!fromUpdateWindow(event) || !localScriptsReady) throw new Error("Local scripts require the main app window.");
    return localScripts.configure(patch);
  });
  const isCloudComputerRequest = (event: Electron.IpcMainInvokeEvent) => {
    const server = projectServer();
    if (!server || currentSetup?.mode === "new" || !fromMainWindow(event) || event.senderFrame !== event.sender.mainFrame) return false;
    const base = new URL(server), page = new URL(event.senderFrame.url);
    const prefix = base.pathname.replace(/\/$/, "");
    return page.origin === base.origin && (page.pathname === prefix || page.pathname.startsWith(prefix + "/"));
  };
  // Recent text of opened conversations, sealed with the OS secret store and bound to the
  // window's own sign-in session (its HttpOnly cookie never reaches the renderer).
  const conversationHistory = createConversationHistoryStore(userDataDir, process.platform, safeStorage);
  async function conversationHistoryScope(event: Electron.IpcMainInvokeEvent, input: unknown) {
    if (!isCloudComputerRequest(event) || !mainWindow) return null;
    const scope = parseConversationScope(input);
    if (!scope) return null;
    const [owner, selectedSpace] = await nativePreviewContext(mainWindow);
    if (owner !== scope.userId || (selectedSpace !== null && selectedSpace !== scope.spaceId)) return null;
    const cookies = await event.sender.session.cookies.get({ url: event.senderFrame!.url });
    const session = cookies.find(cookie => /^(?:__Secure-)?better-auth\.session_token$/.test(cookie.name));
    if (!session?.value || (session.expirationDate && session.expirationDate <= Date.now() / 1000) ||
      !isCloudComputerRequest(event)) return null;
    return { scope, session: new URL(event.senderFrame!.url).origin + "\n" + session.value };
  }
  ipcMain.handle("desktop.conversationHistory.read", async (event, input: unknown) => {
    const bound = await conversationHistoryScope(event, input);
    return bound ? conversationHistory.read(bound.session, bound.scope) : [];
  });
  ipcMain.handle("desktop.conversationHistory.save", async (event, input: unknown, recent: unknown) => {
    const bound = await conversationHistoryScope(event, input);
    if (bound) await conversationHistory.save(bound.session, bound.scope, recent);
  });
  ipcMain.handle("desktop.conversationHistory.clear", async (event) => {
    if (isCloudComputerRequest(event)) await conversationHistory.clear();
  });
  if (process.env.MYCELLIOS_MEET === "1") registerMeeting(localVoice, conversationHistoryScope);
  const voiceWindows = new Set<number>();
  const voiceOwner = (event: Electron.IpcMainInvokeEvent) => {
    if (!isCloudComputerRequest(event) && !isManagedComputerRequest(event)) throw new Error("Untrusted voice caller");
    const win = windowFrom(event)!;
    const owner = win.id;
    if (!voiceWindows.has(owner)) {
      voiceWindows.add(owner);
      win.once("closed", () => { void localVoice.stop(owner); voiceWindows.delete(owner); });
    }
    return owner;
  };
  ipcMain.handle("desktop.localVoice.status", event => {
    voiceOwner(event);
    return localVoice.statusFromDisk();
  });
  ipcMain.handle("desktop.localVoice.prepare", event => {
    voiceOwner(event);
    return localVoice.prepare();
  });
  ipcMain.handle("desktop.localVoice.prepareModel", (event, kind: unknown) => {
    voiceOwner(event);
    return localVoice.prepareModel(requireVoiceModelKind(kind));
  });
  ipcMain.handle("desktop.localVoice.removeModel", (event, kind: unknown) => {
    voiceOwner(event);
    return localVoice.removeModel(requireVoiceModelKind(kind));
  });
  ipcMain.handle("desktop.localVoice.transcribe", (event, samples: unknown, options: unknown) =>
    localVoice.transcribe(voiceOwner(event), samples, requireDictationOptions(options)));
  ipcMain.handle("desktop.localVoice.speak", (event, input: { text: string; language: string; speed: number }) => {
    if (!input || typeof input.language !== "string" || !/^[a-z]{2}$/.test(input.language) || !Number.isFinite(input.speed)) throw new Error("Invalid voice input");
    return localVoice.run(voiceOwner(event), { text: input.text, language: input.language, speed: input.speed });
  });
  // Stopping cuts a spoken reply short; the recognition process stays loaded for the next words.
  ipcMain.handle("desktop.localVoice.stop", event => localVoice.stop(voiceOwner(event), ["tts"]));
  const localModelsCaller = (event: Electron.IpcMainInvokeEvent) => {
    if (!isCloudComputerRequest(event) && !isManagedComputerRequest(event)) throw new Error("Untrusted local models caller");
  };
  ipcMain.handle("desktop.localModels.status", event => { localModelsCaller(event); return localModels.status(); });
  ipcMain.handle("desktop.localModels.inspect", event => { localModelsCaller(event); return localModels.inspect(); });
  ipcMain.handle("desktop.localModels.install", (event, modelId: unknown) => { localModelsCaller(event); return localModels.install(modelId); });
  ipcMain.handle("desktop.localModels.cancel", event => { localModelsCaller(event); return localModels.cancel(); });
  ipcMain.handle("desktop.localModels.remove", (event, modelId: unknown) => { localModelsCaller(event); return localModels.remove(modelId); });
  ipcMain.handle("desktop.localModels.unload", event => { localModelsCaller(event); return localModels.unload(); });
  ipcMain.handle("desktop.localModels.warm", (event, modelId: unknown) => { localModelsCaller(event); return localModels.warm(modelId); });
  // Private Micos (specs/private-mico/spec.md): content stays in this process and the main frame.
  const privateKeyFile = "private-micos-key.json";
  privateMicos = installPrivateMicos({
    ipcMain,
    trusted: event => isCloudComputerRequest(event) || isManagedComputerRequest(event),
    scope: () => hostComputer?.executionScope(),
    // Without computer access (never allowed or revoked) the main window's own sign-in names the
    // account; only the identity is read, no Private Mico content or id reaches the server.
    signedInScope: async () => {
      const base = projectServer(), window = mainWindow;
      if (!base || !window || window.isDestroyed()) return undefined;
      const response = await window.webContents.session.fetch(`${base}/api/desktop-relay/identity`, {
        method: "POST", headers: { "content-type": "application/json", "x-mycellios-desktop": "1" }, body: "{}",
        redirect: "error", signal: AbortSignal.timeout(10_000), bypassCustomProtocolHandlers: true,
      });
      if (response.status === 401 || response.status === 403) return undefined;
      if (!response.ok) throw new Error("The account could not be checked.");
      const identity = await response.json() as { userId?: unknown };
      if (typeof identity?.userId !== "string") throw new Error("The account could not be checked.");
      return computerConsentScope(base, { userId: identity.userId });
    },
    dir: path.join(userDataDir, "private-micos"),
    key: async protectedDataExists => Buffer.from(await loadLocalDataKey({
      userDataDir, platform: process.platform, store: safeStorage, protectedDataExists, fileName: privateKeyFile,
    }), "hex"),
    removeKey: () => rm(path.join(userDataDir, privateKeyFile), { force: true }),
    sqlite: loadSqlite,
    secrets: {
      usable: () => osSecretStoreUsable(process.platform, safeStorage),
      encrypt: value => safeStorage.encryptString(value),
      decrypt: value => safeStorage.decryptString(Buffer.from(value)),
    },
    runtime: agentEngine,
    tools: options => openPrivateMicoTools(options),
    // Credit model calls of a consenting Private Mico: one request each to the private model
    // route with the main window's session. The conversation and tools stay on this PC.
    credits: createPrivateCredits({
      post: async (body, signal) => {
        const base = projectServer(), window = mainWindow;
        if (!base || !window || window.isDestroyed()) throw new Error(CREDITS_SIGN_IN);
        return window.webContents.session.fetch(`${base}/api/desktop-relay/private-model`, {
          method: "POST", headers: { "content-type": "application/json", "x-mycellios-desktop": "1" },
          body: JSON.stringify(body), redirect: "error", bypassCustomProtocolHandlers: true, ...(signal ? { signal } : {}),
        });
      },
    }),
    // Same flag and per-PC owner setting as This PC Micos (specs/agent-command-sandbox).
    commandSandbox: () => {
      const sandbox = hostComputer?.commandSandbox();
      return sandbox?.available && sandbox.enabled ? { enabled: true, network: sandbox.network } : undefined;
    },
    engines: async () => {
      const [engines, models] = await Promise.all([
        agentEngine.nativeEngineState?.().catch(() => undefined),
        localModels.status().catch(() => undefined),
      ]);
      return {
        native: engines?.signedIn ?? engines?.engines ?? [],
        device: (models?.models ?? []).filter(model => model.installed).map(model => ({ id: model.id, label: model.name })),
      };
    },
    emit: event => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("desktop.privateMicos.event", event); },
    confirm: async (event, prompt) => {
      const owner = windowFrom(event);
      const options = { type: "question" as const, message: prompt.message, detail: prompt.detail, buttons: [prompt.confirm, "Cancel"], defaultId: 1, cancelId: 1, noLink: true };
      return (owner ? await dialog.showMessageBox(owner, options) : await dialog.showMessageBox(options)).response === 0;
    },
    chooseSave: async (event, defaultName) => {
      const owner = windowFrom(event), options = { defaultPath: defaultName, filters: [{ name: "Private Mico", extensions: ["mycellios-private"] }] };
      const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
      return result.canceled ? null : result.filePath ?? null;
    },
    chooseOpen: async event => {
      const owner = windowFrom(event), options = { properties: ["openFile" as const], filters: [{ name: "Private Mico", extensions: ["mycellios-private"] }] };
      const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
      return result.canceled ? null : result.filePaths[0] ?? null;
    },
    chooseAttachments: async event => {
      const owner = windowFrom(event), options = {
        properties: ["openFile" as const, "multiSelections" as const],
      };
      const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
      return result.canceled ? [] : result.filePaths;
    },
    telemetryActive: () => Boolean(process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim()),
  });
  const getCloudComputer = () => {
    if (!hostComputer || !mainWindow) throw new Error("Local computer unavailable");
    const base = projectServer();
    if (!base) throw new Error("Open the configured server first.");
    if (cloudComputer && cloudComputerBase !== base) {
      cloudComputer.stop(); cloudComputer = undefined; cloudComputerOwner = undefined; hostComputer.activate(false);
    }
    const nativeSession = mainWindow.webContents.session;
    const owningWindow = mainWindow;
    cloudComputerBase = base;
    cloudComputer ??= new DesktopRelayClient({ base,
        awake: holdAwakeWhileWorking,
        restoreUpdate: (identity, botId) => restoreUpdateBinding(userDataDir, app.getVersion(), base, identity, botId),
      fetch: async (url, init) => {
        const spaceId = await nativeProjectSpace(owningWindow);
        if(mainWindow !== owningWindow || projectServer() !== base)throw new Error("The server session changed.");
        const headers = new Headers(init?.headers);
        if(spaceId)headers.set("x-rakazo-space-id",spaceId);else headers.delete("x-rakazo-space-id");
        return nativeSession.fetch(url, { ...init, headers, bypassCustomProtocolHandlers: true });
      },
      localUrl: hostComputer.connection.url.replace("host.docker.internal", "127.0.0.1"), localToken: hostComputer.connection.token,
      executorUnavailable: hostComputer.unavailableSignal,
      revoked: () => { cloudComputerOwner = undefined; if(!accountComputer?.online())hostComputer?.activate(false); },
    });
    return cloudComputer;
  };
  // Native account session for background connectors (account PC, WhatsApp), without a renderer.
  const nativeAccountContext=async()=>{
    if(currentSetup?.mode === "new")return null;
    const base=projectServer() ?? normalizeServerUrl(currentSetup?.serverUrl ?? currentTargetUrl ?? (target.kind === "app" ? target.url : ""));
    if(!base)return null;
    if(mainWindow && projectServer()===base)accountComputerSession={base,session:mainWindow.webContents.session};
    const nativeSession=accountComputerSession?.base===base?accountComputerSession.session:undefined;
    if(!nativeSession)return null;
    return {base,fetch:(url:string,init?:RequestInit)=>nativeSession.fetch(url,{...init,bypassCustomProtocolHandlers:true})};
  };
  if(hostComputer) accountComputer = installAccountComputerBackground({
    cloudApps: process.platform === "win32" && process.arch === "x64" ? createCloudApps(hostComputer, localCloudAppsUI(), startAppOpener()) : undefined,
    agentExecution: 1,
    nativeScreen: nativeScreen ? 1 : undefined,
    pairedAntseed,
    awake: holdAwakeWhileWorking,
    // The routine wake timer (Windows only), shown in the owner's Devices panel.
    ...(process.platform === "win32" || process.platform === "darwin" ? { wakeAt: () => routineWake?.next() ?? null } : {}),
    profile:userDataDir,host:hostComputer,nativeVersion:app.getVersion(),
    localUrl:hostComputer.connection.url.replace("host.docker.internal","127.0.0.1"),localToken:hostComputer.connection.token,
    consentScope:computerConsentScope,window:()=>mainWindow,changed:installApplicationMenu,
    keepRunningInBackground:()=>keepRunningInBackground && canKeepRunningInBackground(),
    manageLoginPreference:false,
    context:nativeAccountContext,
  });
  // Direct device channel (specs/direct-device-channel): opt-in, only with remembered consent.
  if (hostComputer && directChannelEnabled()) void installDirectChannel({
    dirname: import.meta.dirname, profile: userDataDir, store: safeStorage, context: nativeAccountContext,
    allowed: () => accountComputer?.hasConsent() === true,
    // Private Micos from the phone or web, end to end, while this PC is on.
    ...(privateMicos ? { bridge: privateMicos.directBridge } : {}),
  }).catch(() => undefined);
  const whatsApp = installWhatsApp({
    ipcMain, userDataDir, platform: process.platform, store: safeStorage,
    authorize: isCloudComputerRequest, context: nativeAccountContext,
    space: async () => mainWindow && !mainWindow.isDestroyed() ? nativeProjectSpace(mainWindow) : null,
    send: status => {
      // QR payloads and pairing codes go only to the configured server's own page.
      const server = projectServer(), win = mainWindow;
      if (!server || !win || win.isDestroyed()) return;
      try { if (new URL(win.webContents.getURL()).origin === new URL(server).origin) win.webContents.send("desktop.whatsapp.status", status); } catch { /* No page yet. */ }
    },
  });
  app.once("before-quit", () => whatsApp.dispose());
  const projectBrowser = installProjectBrowser({
    getWindow: () => mainWindow,
    authorize: event => isCloudComputerRequest(event) || isManagedComputerRequest(event),
    scope: async () => {
      const captured = mainWindow;
      if (!captured || captured.isDestroyed()) throw new Error("Open the application first.");
      const context = await nativePreviewContext(captured);
      if (mainWindow !== captured) throw new Error("The application changed.");
      const url = new URL(captured.webContents.getURL());
      return JSON.stringify([projectServer(), url.pathname, url.searchParams.get("task"), context]);
    },
  });
  app.once("before-quit", () => projectBrowser.dispose());
  let projectConversations: ReturnType<typeof installProjectConversations> | undefined;
  projectRunner = installProjectRunner({
    storage: path.join(userDataDir, "project-runs"),
    leaseValid: () => hostComputer?.isEnabled() === true && (currentSetup?.mode === "new" || Boolean(cloudComputerOwner)),
    context: async (event, botId) => {
      if ((!isCloudComputerRequest(event) && !isManagedComputerRequest(event)) || !hostComputer?.isEnabled() || !mainWindow)
        throw new Error("Connect this agent to the local computer first.");
      const captured = mainWindow;
      const capturedUrl = captured.webContents.getURL(), projectRoute = new URL(capturedUrl);
      const pathname = projectRoute.pathname;
      if (pathname.split("/").filter(Boolean).at(-1) !== botId) throw new Error("Open this agent's chat first.");
      let owner: string;
      if (isCloudComputerRequest(event)) {
        const client = getCloudComputer();
        owner = JSON.stringify(await client.identity());
        if (owner !== cloudComputerOwner || !(accountComputer?.connected(botId,await nativeProjectSpace(captured)) ?? client.connected(botId))) throw new Error("Reconnect this agent to the local computer.");
      } else {
        if (!await localStack.matchesDesiredStack()) throw new Error("The local session changed.");
        owner = JSON.stringify(await nativePreviewContext(captured));
      }
      if (mainWindow !== captured || captured.isDestroyed() || captured.webContents.getURL() !== capturedUrl || event.senderFrame?.url !== capturedUrl || !hostComputer.isEnabled())
        throw new Error("The application session changed.");
      const taskId = projectRoute.searchParams.get("task");
      const taskFolder = taskId ? await projectConversations?.taskFolder(botId, taskId) : undefined;
      if (mainWindow !== captured || captured.isDestroyed() || captured.webContents.getURL() !== capturedUrl || !hostComputer.isEnabled())
        throw new Error("The project conversation changed.");
      if (taskId && taskFolder === undefined) throw new Error("Connect this project conversation before starting its preview.");
      return { key: JSON.stringify(taskId ? [projectServer(), owner, botId, taskId] : [projectServer(), owner, botId]), workspace: taskFolder ?? hostComputer.workspace(botId), selected: taskFolder ?? hostComputer.project(botId)?.path };
    },
  });
  app.once("before-quit", () => projectRunner?.dispose());
  /**
   * Binds a Mico to this PC. `here: false` when it stays on its home, another PC
   * (specs/desktop-mico-ownership/spec.md); `move` makes this PC its home.
   */
  const connectLocalComputer = async (botId: unknown, move = false): Promise<{ here: boolean }> => {
    if (typeof botId !== "string" || !botId || botId.length > 256) throw new Error("Invalid agent");
    if (!hostComputer?.isEnabled()) throw new Error("Enable local computer access first.");
    if (currentSetup?.mode === "new" && await localStack.matchesDesiredStack()) return { here: true };
    const client = getCloudComputer(), owner = cloudComputerOwner;
    if (!owner || JSON.stringify(await client.identity()) !== owner) throw new Error("Allow local computer access first.");
    const here = accountComputer
      ? await accountComputer.connect(botId, mainWindow ? await nativeProjectSpace(mainWindow) : null, move)
      : await client.bind(botId, false, move);
    if (cloudComputerOwner !== owner || !hostComputer.isEnabled()) {
      await client.revoke(); throw new Error("The local session changed.");
    }
    return { here };
  };
  const persistHostChoice = async (computerHost: "docker" | "this-mac") => {
    const origin = new URL(localStack.webUrl()).origin;
    const token = await readStackToken(stackDir(app.getPath("userData")));
    if (!token || !(await localStack.matchesDesiredStack()))
      throw new Error("Local server is unavailable");
    await saveLocalComputerHost({ origin, token }, computerHost, (input, init) =>
      net.fetch(input instanceof URL ? input.href : input, {
        ...init,
        bypassCustomProtocolHandlers: true,
      }),
    );
  };
  ipcMain.handle("desktop.computer.requestAccess", async (event) => {
    if (isCloudComputerRequest(event) && hostComputer) {
      if (requestingComputerAccess) return false;
      requestingComputerAccess = true;
      try {
        const client = getCloudComputer();
        const identity = await client.identity();
        const owner = JSON.stringify(identity);
        if (cloudComputerOwner === owner && hostComputer.isEnabled()) {
          await accountComputer?.refresh();
          return hostComputer.isEnabled();
        }
        const consentScope = computerConsentScope(projectServer()!, identity);
        if (hostComputer.hasRememberedAccess(consentScope)) {
          if (!isCloudComputerRequest(event) || JSON.stringify(await client.identity()) !== owner) return false;
          await hostComputer.grant(consentScope);
          if (!isCloudComputerRequest(event) || JSON.stringify(await client.identity()) !== owner) {
            hostComputer.activate(false);
            cloudComputerOwner = undefined;
            return false;
          }
          hostComputer.activate(true);
          cloudComputerOwner = owner;
          await accountComputer?.refresh();
          installApplicationMenu();
          return hostComputer.isEnabled();
        }
        // As the reference app does (behavior only): signing in to Desktop on this PC is
        // the owner's choice to let their Micos work here, so there is no up-front
        // warning. Risky actions still ask in the chat, and File > revoke still works.
        if (!isCloudComputerRequest(event) || JSON.stringify(await client.identity()) !== owner) return false;
        await hostComputer.grant(consentScope); hostComputer.activate(true); cloudComputerOwner = owner;
        await accountComputer?.refresh();
        installApplicationMenu(); return hostComputer.isEnabled();
      } finally { requestingComputerAccess = false; }
    }
    if (!isManagedComputerRequest(event) || !hostComputer)
      throw new Error("Local computer access requires an app-managed local instance.");
    if (requestingComputerAccess) return false;
    requestingComputerAccess = true;
    try {
      if (!(await localStack.matchesDesiredStack()) || !isManagedComputerRequest(event))
        return false;
      if (hostComputer.isEnabled()) {
        await persistHostChoice("this-mac");
        return true;
      }
      // No up-front warning here either: the person runs this local instance themselves.
      if (!isManagedComputerRequest(event)) return false;
      hostComputer.activate(true);
      await hostComputer.grant();
      try {
        await persistHostChoice("this-mac");
      } catch (error) {
        await hostComputer.revoke();
        throw error;
      }
      installApplicationMenu();
      return hostComputer.isEnabled();
    } finally {
      requestingComputerAccess = false;
    }
  });
  ipcMain.handle("desktop.computer.appControl", (event) => {
    if (!isCloudComputerRequest(event) && !isManagedComputerRequest(event)) throw new Error("Unavailable");
    return hostComputer?.appControl() ?? { available: false, enabled: false };
  });
  ipcMain.handle("desktop.computer.setAppControl", async (event, value: unknown) => {
    if (typeof value !== "boolean" || !hostComputer || (!isCloudComputerRequest(event) && !isManagedComputerRequest(event)))
      throw new Error("Unavailable");
    if (value) {
      // Only a native confirmation turns it on; the page can ask, never grant.
      const result = await dialog.showMessageBox(mainWindow!, {
        type: "warning", title: "Let Micos use your apps?", message: "Let Micos use the apps on this computer?",
        detail: "Micos can read the windows of your open apps and press buttons, choose menu items and fill in fields. Each action asks for your approval unless you allowed it. They never control Mycellios, password managers or system security prompts. You can turn this off at any time.",
        buttons: ["Cancel", "Allow"], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (result.response !== 1) return hostComputer.appControl();
    }
    await hostComputer.setAppControl(value);
    return hostComputer.appControl();
  });
  // OS command sandbox (specs/agent-command-sandbox/spec.md): offered only behind
  // MYCELLIOS_COMMAND_SANDBOX until each platform is qualified. Turning it on restricts the
  // Micos, so the page may switch it; nothing here grants new access.
  ipcMain.handle("desktop.computer.commandSandbox", (event) => {
    if (!isCloudComputerRequest(event) && !isManagedComputerRequest(event)) throw new Error("Unavailable");
    return hostComputer?.commandSandbox() ?? { available: false, enabled: false, network: "allow", networkControl: false };
  });
  ipcMain.handle("desktop.computer.setCommandSandbox", async (event, value: unknown) => {
    if (!hostComputer || (!isCloudComputerRequest(event) && !isManagedComputerRequest(event)))
      throw new Error("Unavailable");
    return hostComputer.setCommandSandbox(value);
  });
  // The owner's T3 Code threads (specs/agent-t3-code-threads/spec.md). Turning it on grants new
  // access, so only a native confirmation does it; it stays bound to the account signed in now.
  ipcMain.handle("desktop.computer.t3Code", (event) => {
    if (!isCloudComputerRequest(event) && !isManagedComputerRequest(event)) throw new Error("Unavailable");
    return hostComputer?.t3Code() ?? { available: false, enabled: false };
  });
  ipcMain.handle("desktop.computer.setT3Code", async (event, value: unknown) => {
    if (typeof value !== "boolean" || !hostComputer || (!isCloudComputerRequest(event) && !isManagedComputerRequest(event)))
      throw new Error("Unavailable");
    if (value) {
      const result = await dialog.showMessageBox(mainWindow!, {
        type: "warning", title: "Let your Micos use T3 Code?", message: "Let your Micos use T3 Code on this PC?",
        detail: "Your own Micos on this PC can list and read your T3 Code threads, send them messages and start new ones, with the same access T3 Code has here. Only the account signed in now can use it: shared Spaces, other people and messaging channels never get these tools. You can turn this off at any time.",
        buttons: ["Cancel", "Allow"], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (result.response !== 1) return hostComputer.t3Code();
    }
    await hostComputer.setT3Code(value);
    return hostComputer.t3Code();
  });
  // Password manager tools (specs/agent-command-sandbox/spec.md): behind the same flag. Turning
  // them on grants new access, so only a native confirmation does it; every use asks again.
  ipcMain.handle("desktop.computer.passwordManager", (event) => {
    if (!isCloudComputerRequest(event) && !isManagedComputerRequest(event)) throw new Error("Unavailable");
    return hostComputer?.passwordManager() ?? { available: false, enabled: false, managers: [] };
  });
  ipcMain.handle("desktop.computer.setPasswordManager", async (event, value: unknown) => {
    if (typeof value !== "boolean" || !hostComputer || (!isCloudComputerRequest(event) && !isManagedComputerRequest(event)))
      throw new Error("Unavailable");
    if (value) {
      const result = await dialog.showMessageBox(mainWindow!, {
        type: "warning", title: "Let Micos ask for passwords?", message: "Let Micos ask to use passwords from your password manager?",
        detail: "A Mico you talk to on this PC can look up item titles in 1Password or Bitwarden and ask to use one field in its next commands. Each use shows a prompt here naming the Mico and the item, and nothing is used unless you allow it. The Mico never sees the value; routines, channels, groups and shared conversations never get these tools. You can turn this off at any time.",
        buttons: ["Cancel", "Allow"], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (result.response !== 1) return hostComputer.passwordManager();
    }
    await hostComputer.setPasswordManager(value);
    return hostComputer.passwordManager();
  });
  // The owner's own shortcut when a manager is not ready: the native Bitwarden unlock prompt,
  // or the 1Password app through its URL scheme. Mycellios never types credentials anywhere.
  ipcMain.handle("desktop.computer.passwordManagerAction", async (event, manager: unknown) => {
    if (!hostComputer || (!isCloudComputerRequest(event) && !isManagedComputerRequest(event)))
      throw new Error("Unavailable");
    if (manager === "bitwarden") await hostComputer.unlockBitwarden();
    else if (manager === "1password") {
      if (!(await hostComputer.passwordManager()).enabled) throw new Error("Unavailable");
      await shell.openExternal(ONEPASSWORD_APP_URL);
    } else throw new Error("Unavailable");
    return hostComputer.passwordManager();
  });
  ipcMain.handle("desktop.computer.projectAvailable", async (event) => {
    if (isManagedComputerRequest(event)) return true;
    // Show the native connection action before consent or network readiness.
    // requestAccess/connect still authenticate and enforce the actual grant.
    return isCloudComputerRequest(event) && hostComputer !== undefined;
  });
  const attachedFolders = new Map<string, { scope: string; folder: DesktopMicoFolder }>();
  /** One RPC with the app's own signed-in session, in the Space the app has selected. */
  const appSessionRpc = (window: BrowserWindow, base: string, spaceId: string | null, route: string, json: unknown) =>
    window.webContents.session.fetch(`${base}/rpc/${route}`, {
      method: "POST", credentials: "include", redirect: "error", bypassCustomProtocolHandlers: true,
      headers: { "content-type": "application/json", origin: new URL(base).origin,
        ...(spaceId ? { "x-rakazo-space-id": spaceId } : {}) },
      body: JSON.stringify({ json }), signal: AbortSignal.timeout(10000),
    });
  async function micoFolderScope(event: Electron.IpcMainInvokeEvent, botId: string) {
    const managed = isManagedComputerRequest(event);
    const window = mainWindow, base = projectServer();
    if (!window || !base || (!managed && !isCloudComputerRequest(event)) || !hostComputer?.isEnabled())
      throw new Error("Allow local computer access first.");
    const url = event.senderFrame!.url;
    const [owner, spaceId] = await nativePreviewContext(window);
    const response = await appSessionRpc(window, base, spaceId, "bots/get", { botId });
    if (!response.ok) throw new Error("Open this Mico in its Space first.");
    const { json: bot } = await response.json() as { json?: { id?: string; spaceId?: string } };
    const identity = managed ? null : await getCloudComputer().identity();
    if (!owner || bot?.id !== botId || !bot.spaceId ||
      (identity && (JSON.stringify(identity) !== cloudComputerOwner || identity.userId !== owner || identity.spaceId !== bot.spaceId)) ||
      (managed && !await localStack.matchesDesiredStack()) ||
      mainWindow !== window || window.isDestroyed() || projectServer() !== base || !hostComputer.isEnabled() ||
      window.webContents.getURL() !== url || JSON.stringify(await nativePreviewContext(window)) !== JSON.stringify([owner, spaceId]))
      throw new Error("The application session changed.");
    return JSON.stringify([base, owner, bot.spaceId]);
  }
  const developmentLauncher=new DevelopmentLauncher({
    directory:path.join(userDataDir,"development"),
    node:path.join(app.getAppPath(),"dist",process.platform==="win32"?"voice-node.exe":"voice-node"),
    npmCandidates:[path.join(process.resourcesPath,"development-tools/npm"),path.join(process.resourcesPath,"development-tools/npm.asar"),
      ...(process.env.npm_execpath?[path.resolve(process.env.npm_execpath,"../..")]:[]),path.join(path.dirname(process.execPath),"node_modules/npm")],
    seeds:()=>developmentSourceCandidates(app.getAppPath(),process.resourcesPath,userDataDir),
    checkout:()=>developmentCheckout(userDataDir),
    context:async(event,botId)=>{
      if(!mainWindow || event.sender!==mainWindow.webContents || event.senderFrame!==event.sender.mainFrame)
        throw Error("Open Dev from the main app window.");
      const window=mainWindow,url=window.webContents.getURL();
      developmentChat(url,botId);
      const scope=await micoFolderScope(event,botId);
      const [owner]=await nativePreviewContext(window);
      const enabled=await window.webContents.executeJavaScript(`localStorage.getItem(${JSON.stringify(`mycellios.developerMode:${owner}`)}) === "on"`);
      if(!enabled)throw Error("Enable Developer mode in settings first.");
      const lease=async()=>{
        if(mainWindow!==window || window.isDestroyed() ||
          await micoFolderScope(event,botId)!==scope)throw Error("The development chat changed. Open Dev again from this chat.");
      };
      const validate=async()=>{await lease();if(window.webContents.getURL()!==url)throw Error("Open Dev from the original chat again.");};
      return {key:JSON.stringify([scope,botId]),validate,bind:async(root,validateSource)=>{
        await validate();
        const existing=hostComputer!.project(botId);
        if(existing && existing.path!==root)throw Error("This Mico already has a project. Use a Mico without an attached project for Mycellios Dev.");
        // Attaching a folder on this PC makes it the Mico's home: its files are here.
        if(isCloudComputerRequest(event))await connectLocalComputer(botId, true);
        await validate();
        const release=hostComputer!.lockProject(botId);
        try {
          const folder=await hostComputer!.selectProject(botId,root,{defaultFiles:true,validate:async()=>{await lease();await validateSource();}});
          attachedFolders.set(botId,{scope,folder});
        } finally {release();}
      }};
    },
  });
  ipcMain.handle("desktop.development.open",(event,botId:unknown)=>developmentLauncher.open(event,botId));
  const developmentOwner=(event:Electron.IpcMainInvokeEvent)=>Boolean(mainWindow && event.sender===mainWindow.webContents && event.senderFrame===event.sender.mainFrame);
  ipcMain.handle("desktop.development.status",event=>developmentOwner(event)?developmentLauncher.status():null);
  ipcMain.handle("desktop.development.stop",event=>{
    if(!developmentOwner(event))throw Error("Stop Dev from the main app window.");
    return developmentLauncher.stop();
  });
  app.once("before-quit",()=>developmentLauncher.dispose());
  ipcMain.handle("desktop.computer.project", async (event, botId: unknown) => {
    if ((!isManagedComputerRequest(event) && !isCloudComputerRequest(event)) || !hostComputer?.isEnabled() ||
      typeof botId !== "string" || !/^[a-zA-Z0-9_-]{1,256}$/.test(botId))
      return null;
    const project = hostComputer.project(botId);
    if (!project) return null;
    const scope = await micoFolderScope(event, botId);
    const attached = attachedFolders.get(botId);
    return attached?.scope === scope && attached.folder.path === project.path ? attached.folder : project;
  });
  installMicoFolderIpc({
    ipcMain,
    trusted: event => isManagedComputerRequest(event) || isCloudComputerRequest(event),
    host: () => hostComputer,
    owns: micoFolderScope,
    open: folder => shell.openPath(folder),
  });
  // Group shared folders: the server confirms the account owns the group in the selected Space.
  async function groupFolderScope(event: Electron.IpcMainInvokeEvent, groupId: string) {
    const managed = isManagedComputerRequest(event);
    const window = mainWindow, base = projectServer();
    if (!window || !base || (!managed && !isCloudComputerRequest(event)) || !hostComputer?.isEnabled())
      throw new Error("Allow local computer access first.");
    const url = event.senderFrame!.url;
    const [owner, spaceId] = await nativePreviewContext(window);
    const response = await appSessionRpc(window, base, spaceId, "groups/folders", { groupId });
    if (!response.ok) throw new Error("Open this group in its Space first.");
    const { json: group } = await response.json() as { json?: { spaceId?: string; folders?: Array<{ folderId?: unknown }> } };
    const folderIds = (Array.isArray(group?.folders) ? group.folders : [])
      .map(folder => folder?.folderId).filter((id): id is string => typeof id === "string" && /^[a-f0-9]{64}$/.test(id));
    const identity = managed ? null : await getCloudComputer().identity();
    if (!owner || !group?.spaceId ||
      (identity && (JSON.stringify(identity) !== cloudComputerOwner || identity.userId !== owner || identity.spaceId !== group.spaceId)) ||
      (managed && !await localStack.matchesDesiredStack()) ||
      mainWindow !== window || window.isDestroyed() || projectServer() !== base || !hostComputer.isEnabled() ||
      window.webContents.getURL() !== url || JSON.stringify(await nativePreviewContext(window)) !== JSON.stringify([owner, spaceId]))
      throw new Error("The application session changed.");
    return { scope: JSON.stringify([base, owner, group.spaceId]), folderIds };
  }
  installGroupFolderIpc({
    ipcMain,
    trusted: event => isManagedComputerRequest(event) || isCloudComputerRequest(event),
    host: () => hostComputer,
    ownsGroup: groupFolderScope,
    pick: async () => {
      const selected = await dialog.showOpenDialog(mainWindow!, { properties: ["openDirectory", "createDirectory"] });
      return selected.canceled ? null : selected.filePaths[0] ?? null;
    },
    secret: () => hostComputer!.groupFolderSecret(),
  });
  ipcMain.handle("desktop.computer.connected", async (event, botId: unknown) => {
    if (typeof botId !== "string" || !botId || botId.length > 256 || !hostComputer?.isEnabled()) return false;
    if (isManagedComputerRequest(event)) return true;
    if (!isCloudComputerRequest(event) || !cloudComputerOwner) return false;
    const client = getCloudComputer();
    if (JSON.stringify(await client.identity()) !== cloudComputerOwner) return false;
    return accountComputer?.connected(botId,await nativeProjectSpace(mainWindow!)) ?? client.connected(botId);
  });
  ipcMain.handle("desktop.computer.connect", async (event, botId: unknown, options: unknown) => {
    if (!isCloudComputerRequest(event) && !isManagedComputerRequest(event)) throw new Error("Open the configured application first.");
    // Only `{ move: true }` is read; anything else binds without moving the Mico's home.
    const move = typeof options === "object" && options !== null && (options as { move?: unknown }).move === true;
    return connectLocalComputer(botId, move);
  });
  ipcMain.handle("desktop.computer.chooseProject", async (event, botId: unknown) => {
    if (typeof botId !== "string" || !/^[a-zA-Z0-9_-]{1,256}$/.test(botId) || !hostComputer)
      throw new Error("Invalid agent.");
    const url = event.senderFrame?.url;
    const scope = await micoFolderScope(event, botId);
    const selected = await dialog.showOpenDialog(mainWindow!, { properties: ["openDirectory", "createDirectory"] });
    if (selected.canceled || !selected.filePaths[0]) return null;
    const folder = await realpath(selected.filePaths[0]);
    const repositoryId = await isGitProjectRoot(folder)
      ? attachedRepositoryId(hostComputer.connection.token, scope, botId, folder) : undefined;
    // Choosing a project folder on this PC makes it the Mico's home: the project is here.
    if (isCloudComputerRequest(event)) await connectLocalComputer(botId, true);
    if (event.senderFrame?.url !== url || await micoFolderScope(event, botId) !== scope)
      throw new Error("The folder account changed.");
    if (isCloudComputerRequest(event)) assertProjectGrant(hostComputer.project(botId), folder);
    const project = { ...await hostComputer.selectProject(botId, folder), repositoryId, branches: repositoryId ? await projectBranches(folder) : undefined };
    attachedFolders.set(botId, { scope, folder: project });
    return project;
  });
  if (hostComputer) projectConversations = installProjectConversations({
    storage: path.join(userDataDir, "project-conversations"), host: hostComputer,
    attachedRepository: (scope, botId, projectId) => {
      const attached = attachedFolders.get(botId);
      if (attached?.scope === scope && attached.folder.repositoryId === projectId &&
        hostComputer?.project(botId)?.path === attached.folder.path) return attached.folder.path;
    },
    context: async event => {
      if ((!isCloudComputerRequest(event) && !isManagedComputerRequest(event)) || !hostComputer?.isEnabled() || !mainWindow)
        throw new Error("Connect Desktop before opening a project conversation.");
      const window = mainWindow, base = projectServer();
      if (!base) throw new Error("The project server is unavailable.");
      const spaceId = await nativeProjectSpace(window);
      return { window, base, spaceId, validate: async () => {
        if (mainWindow !== window || window.isDestroyed() || projectServer() !== base ||
          !hostComputer?.isEnabled() || await nativeProjectSpace(window) !== spaceId)
          throw new Error("The project session changed.");
      } };
    },
  });
  ipcMain.handle("desktop.computer.revokeAccess", async (event) => {
    if (isCloudComputerRequest(event)) {
      attachedFolders.clear();
      cloudComputerOwner = undefined; const revoked=hostComputer?.revoke(); await accountComputer?.revoke(); await cloudComputer?.revoke(); await revoked;
      // Revoking stops running Private turns but keeps their data: it is local and independent of
      // computer access, and opens again for the same signed-in account. Sign-out deletes it.
      await privateMicos?.close().catch(() => undefined); installApplicationMenu(); return;
    }
    if (isManagedComputerRequest(event)) {
      attachedFolders.clear();
      try {
        await persistHostChoice("docker");
      } finally {
        await hostComputer?.revoke();
        installApplicationMenu();
      }
    }
  });
  ipcMain.handle(
    "desktop.badge.set",
    createBadgeHandler(permissionTarget, (count) => app.setBadgeCount(count)),
  );
  ipcMain.handle("desktop.platform", () => process.platform);
  const notifications = createSystemNotifications({
    getTarget: permissionTarget, platform: process.platform, supported: () => Notification.isSupported(),
    create: ({ title, body, silent }) => new Notification({ title, body, silent,
      icon: path.join(app.getAppPath(), "assets", "icon.png") }),
    openSettings: (url) => shell.openExternal(url),
    focus: (contents) => { const win = BrowserWindow.fromWebContents(contents); if (win?.isMinimized()) win.restore(); win?.show(); win?.focus(); },
  });
  ipcMain.handle("desktop.notifications.status", event => notifications.status(event));
  ipcMain.handle("desktop.notifications.clear", event => notifications.clear(event));
  ipcMain.handle("desktop.notifications.settings", event => notifications.openSettings(event));
  ipcMain.handle("desktop.notifications.show", (event, input) => notifications.show(event, input));
  ipcMain.handle("desktop.passkeys.rpIds", () => passkeyRpIds);
  ipcMain.handle("desktop.window.close", (event) => {
    windowFrom(event)?.close();
  });
  ipcMain.handle("desktop.window.minimize", (event) => {
    windowFrom(event)?.minimize();
  });
  ipcMain.handle("desktop.window.toggleMaximize", (event) => {
    const win = windowFrom(event);
    if (!win) return;
    if (win.isMaximized() || win.isFullScreen()) {
      win.setFullScreen(false);
      if (win.isMaximized()) win.unmaximize();
    } else {
      win.maximize();
    }
  });
  ipcMain.handle("desktop.window.state", (event) => {
    const win = windowFrom(event);
    return {
      minimized: win?.isMinimized() ?? false,
      maximized: win?.isMaximized() ?? false,
      fullScreen: win?.isFullScreen() ?? false,
    };
  });
  ipcMain.handle("desktop.update.state", event => fromUpdateWindow(event) ? updatePreferences!.state() : desktopUpdater.state());
  ipcMain.handle("desktop.update.preferences", event => {
    if (!fromUpdateWindow(event)) throw new Error("Update settings require the main app window");
    return updatePreferences!.preferences();
  });
  ipcMain.handle("desktop.update.savePreferences", (event, patch: unknown) => {
    if (!fromUpdateWindow(event)) throw new Error("Update settings require the main app window");
    return updatePreferences!.save(patch);
  });
  ipcMain.handle("desktop.update.restartWhenIdle", event => {
    if (!fromUpdateWindow(event)) throw new Error("Restart requires the main app window");
    return updatePreferences!.request(desktopUpdater.state().phase === "ready" ? "update" : "relaunch");
  });
  ipcMain.handle("desktop.update.relaunchWhenIdle", event => {
    if (!fromUpdateWindow(event)) throw new Error("Restart requires the main app window");
    return updatePreferences!.request("relaunch");
  });
  ipcMain.handle("desktop.update.cancelRestart", event => {
    if (!fromUpdateWindow(event)) throw new Error("Restart requires the main app window");
    return updatePreferences!.cancel();
  });
  ipcMain.handle("desktop.update.cancelInstall", (event) =>
    fromUpdateWindow(event) && manualDesktopUpdater ? updatePreferences!.cancel() : desktopUpdater.state(),
  );
  ipcMain.handle("desktop.update.check", (event) =>
    fromUpdateWindow(event) ? desktopUpdater.check(true) : desktopUpdater.state(),
  );
  ipcMain.handle("desktop.update.download", (event) =>
    fromUpdateWindow(event) ? desktopUpdater.download() : desktopUpdater.state(),
  );
  ipcMain.handle("desktop.update.forceInstall", (event) =>
    fromUpdateWindow(event) && manualDesktopUpdater ? updatePreferences!.forceInstall() : desktopUpdater.state(),
  );
  ipcMain.handle("desktop.update.install", (event) =>
    fromUpdateWindow(event) ? updatePreferences!.request("update") : desktopUpdater.state(),
  );
  ipcMain.handle("desktop.setup.state", (event) => {
    if (!fromSetupWindow(event)) return null;
    return {
      manager: currentTargetUrl !== null,
      preferredServer,
      activeServer: currentTargetUrl,
      defaultLocalUrl: localStack.webUrl(),
      cloudUrl: RAKAZO_CLOUD_URL,
      saved: currentSetup,
      error: setupError ?? undefined,
      recovery: setupRetryTarget !== null,
    };
  });

  ipcMain.handle("desktop.setup.retry", async (event) => {
    if (!fromSetupWindow(event) || setupRetryTarget === null)
      return { ok: false };
    if (setupSaveInProgress || appOpener.busy()) return { ok: false };
    const targetUrl = setupRetryTarget;
    const opened = await appOpener.open(targetUrl);
    if (opened) {
      commitPendingAppSwitch();
      destroySetupWindow();
    }
    return { ok: opened };
  });

  ipcMain.handle("desktop.setup.test", async (event, url: unknown) => {
    if (!fromSetupWindow(event)) return { ok: false, error: "Setup is not active." };
    if (typeof url !== "string") return { ok: false, error: "Enter a server address." };
    return probeServer(url);
  });

  ipcMain.handle("desktop.setup.save", async (event, payload: unknown) => {
    if (!fromSetupWindow(event)) return { ok: false, error: "Setup is not active." };
    return switchServer(payload);
  });

  // Switching or adding a server from inside the app never leaves it: an unreachable server
  // answers with a reason the app shows, and the current server stays open.
  ipcMain.handle("desktop.servers.connect", async (event, url: unknown, name: unknown) => {
    if (!fromUpdateWindow(event)) throw new Error("Servers require the main app window");
    const serverUrl = typeof url === "string" ? normalizeServerUrl(url) : null;
    if (serverUrl === null) return { ok: false, reason: "invalid", error: "Enter a valid server address." };
    if (serverUrl === normalizeServerUrl(currentTargetUrl ?? "")) return { ok: true };
    if (hostComputer?.hasActiveWork() || cloudComputer?.busy() || accountComputer?.busy())
      return { ok: false, reason: "busy", error: "Finish active work before changing servers." };
    if (!await prepareRendererUpdate()) return { ok: false, reason: "busy", error: "Save drafts and finish calls before changing servers." };
    const known = serverDirectory.list().find(entry => entry.serverUrl === serverUrl);
    const label = typeof name === "string" && name.trim() ? name.trim().slice(0, 80) : known?.name;
    quietServerSwitch = true;
    try {
      const result = await switchServer({ mode: known?.mode ?? "existing", serverUrl, ...(label ? { name: label } : {}) });
      return result.ok ? result : { ...result, reason: "unreachable" };
    } finally {
      quietServerSwitch = false;
    }
  });

  const switchServer = async (payload: unknown): Promise<{ ok: true } | { ok: false; error: string }> => {
    // A launch still loading counts too: the switch must open and check its own server.
    if (setupSaveInProgress || appOpener.busy())
      return { ok: false, error: "A connection attempt is already running." };
    if (currentTargetUrl && (hostComputer?.hasActiveWork() || cloudComputer?.busy() || accountComputer?.busy()))
      return { ok: false, error: "Termina las tareas activas antes de cambiar de servidor." };
    setupSaveInProgress = true;
    const previousSetup = currentSetup;
    const previousUrl = currentTargetUrl;
    try {
      const setup = parseSetupInput(payload);
      if (setup === null) {
        return {
          ok: false,
          error:
            "Enter a valid server address. Public servers require HTTPS; a new local instance must use localhost.",
        };
      }

      // Only open the exact origin selected and authenticated by the managed stack.
      let openSetup = setup;
      if (setup.mode === "new") {
        const managedUrl = managedLocalOpenUrl(setup.serverUrl, localStack.webUrl());
        if (managedUrl === null || !(await localStack.matchesDesiredStack())) {
          return {
            ok: false,
            error: "The app-managed Mycellios services are not ready. Retry setup.",
          };
        }
        openSetup = { mode: "new", serverUrl: managedUrl };
      }

      const reachability = await probeServer(openSetup.serverUrl);
      if (!reachability.ok) return { ok: false, error: reachability.error ?? "The server did not answer." };

      // Open before persisting so a failed renderer load keeps the last working setup.
      currentSetup = openSetup;
      const opened = await appOpener.open(openSetup.serverUrl, { switching: true });
      if (!opened) {
        currentSetup = previousSetup;
        syncHostComputerAccess();
        return {
          ok: false,
          error: "Could not open that server. The previous instance was left unchanged.",
        };
      }

      const appWindow = mainWindow;
      const rendererWatch =
        appWindow !== null && !appWindow.isDestroyed()
          ? watchRendererUntilCommitted(appWindow)
          : null;
      try {
        await writeSetup(userDataDir, openSetup);
        if (rendererWatch?.crashed()) {
          const message = await recoverFromCrashedSave(userDataDir, previousSetup, previousUrl);
          return { ok: false, error: message };
        }
        // Commit while the crash listener is still armed.
        commitPendingAppSwitch();
        if (rendererWatch?.crashed()) {
          const message = await recoverFromCrashedSave(userDataDir, previousSetup, previousUrl);
          return { ok: false, error: message };
        }
        await serverDirectory.remember(openSetup, typeof payload === "object" && payload !== null && "name" in payload && typeof payload.name === "string" ? payload.name : undefined).catch(() => console.warn("Could not save server directory"));
        destroySetupWindow();
        // Final check after setup closes — a crash in this gap still rolls back.
        if (rendererWatch?.crashed()) {
          const message = await recoverFromCrashedSave(userDataDir, previousSetup, previousUrl);
          return { ok: false, error: message };
        }
        return { ok: true };
      } catch {
        const outcome = abandonPendingAppSwitch(previousSetup, previousUrl);
        return {
          ok: false,
          error:
            outcome === "restored"
              ? "Could not save setup. The previous instance was restored."
              : "Connected, but could not save setup for the next launch. Try Continue again.",
        };
      } finally {
        rendererWatch?.dispose();
      }
    } finally {
      setupSaveInProgress = false;
    }
  };

  ipcMain.handle("desktop.setup.quit", (event) => {
    if (fromSetupWindow(event)) requestDesktopQuit();
  });
  ipcMain.handle("desktop.setup.openLink", async (event, link: unknown) => {
    if (!fromSetupWindow(event) || !isDesktopSetupLink(link)) return;
    await shell.openExternal(DOCKER_INSTALL_LINKS[link]);
  });
  ipcMain.handle("desktop.setup.stack.state", (event) =>
    fromSetupWindow(event) ? localStack.state() : null,
  );
  ipcMain.handle("desktop.setup.stack.start", (event) => {
    if (!fromSetupWindow(event)) return null;
    // Respond right away; the setup window polls `stack.state` until a terminal phase.
    void localStack.start();
    return localStack.state();
  });

  // Register before startup awaits so macOS dock clicks during probe/open are handled.
  reopenRetainedConnection = () => {
    if (currentTargetUrl) void appOpener.open(currentTargetUrl).then(opened => { if (opened) commitPendingAppSwitch(); });
    else showSetupWindow();
  };
  syncWindowsTray();
  app.once("quit", destroyDesktopTray);
  app.on("activate", () => {
    if (quitting) return;
    if (setupWindow !== null && !setupWindow.isDestroyed()) {
      setupWindow.show();
      setupWindow.focus();
      return;
    }
    if (mainWindow !== null && !mainWindow.isDestroyed()) {
      clearTimeout(warmWindowTimer);
      mainWindow.show();
      mainWindow.focus();
      return;
    }
    if (appOpener.busy()) return;
    if (currentTargetUrl === null) showSetupWindow(setupError, setupRetryTarget ?? undefined);
    else
      void appOpener.open(currentTargetUrl).then((opened) => {
        if (opened) commitPendingAppSwitch();
      });
  });

  if (target.kind === "setup") {
    showSetupWindow();
  } else if (target.source === "saved") {
    if (currentSetup?.mode === "new") {
      const managedUrl = managedLocalOpenUrl(target.url, localStack.webUrl());
      const managedStackReady =
        managedUrl !== null ? await localStack.matchesDesiredStack() : false;
      if (managedStackReady && managedUrl !== null) {
        if (await appOpener.open(managedUrl)) {
          commitPendingAppSwitch();
          destroySetupWindow();
        }
      } else {
        // Missing, stale, foreign, or owned by another process: reconcile the
        // app-managed stack before any API or computer traffic is allowed.
        void localStack.start();
        showSetupWindow();
      }
    } else {
      const reachability = await probeServer(target.url);
      if (reachability.ok) {
        if (await appOpener.open(target.url)) {
          commitPendingAppSwitch();
          destroySetupWindow();
        }
      } else {
        showSetupWindow(`Could not reconnect to the saved server. ${reachability.error}`, target.url);
      }
    }
  } else {
    if (await appOpener.open(target.url)) {
      commitPendingAppSwitch();
      destroySetupWindow();
    }
  }
  void accountComputer?.refresh();
  if(ISOLATED_DEV && mainWindow && !mainWindow.isDestroyed())process.send?.({type:"mycellios-dev-window-ready"});
  if (process.argv.includes("--background")) {
    const win = secondInstanceWindow(setupWindow, mainWindow);
    if (process.platform !== "win32") { mainWindow?.hide(); setupWindow?.hide(); }
    else if (win && !ISOLATED_DEV) hideInWindowsTray(win);
  }
});

app.on("window-all-closed", () => {
  if (quitting) return;
  // A hidden session probe (defaultSessionHasOriginData) can be the only window
  // during startup; its teardown must not quit the app. A hidden main window is
  // still a window, so "keep running in the background" does not reach here.
  if (liveProbeWindows > 0) return;
  // Only an already authorized, live remote transport may outlive its window.
  // Explicit Quit still runs the normal shutdown and stops every transport.
  if (retainRemoteConnection() && canKeepRunningInBackground()) return;
  if (controlsWindowsNode && !quitting) requestDesktopQuit();
  else if (ISOLATED_DEV || process.platform !== "darwin") app.quit();
  else accountComputer?.stop();
});

let localShutdownComplete = false;
let relayShutdown: Promise<void> | undefined;
let relayReleaseDone = false;
let desktopDiagnostics: DesktopDiagnostics | undefined;
let closeLocalModels: (() => Promise<void>) | undefined;
let finalShutdown: Promise<void> | undefined;
let finalShutdownComplete = false;
app.on("before-quit", (event) => {
  quitting = true;
  if (localStack instanceof LocalNativeStackController && !localShutdownComplete) {
    event.preventDefault();
    void localStack.stop().finally(() => {
      localShutdownComplete = true;
      app.quit();
    });
    return;
  }
  if (!relayReleaseDone) {
    if (relayShutdown) {
      event.preventDefault();
      return;
    }
    accountComputer?.stop("quit");
    const accountRelease = accountComputer?.released();
    const cloudRelease = cloudComputer?.release("quit");
    // Give real notices time to use their owning Electron session before its
    // windows close. An offline profile has no release to wait for.
    if (accountRelease || cloudRelease) {
      event.preventDefault();
      let deadline: ReturnType<typeof setTimeout>;
      relayShutdown = Promise.race([
        Promise.allSettled([accountRelease, cloudRelease]),
        new Promise<void>(resolve => { deadline = setTimeout(resolve, 2_000); }),
      ]).then(() => {
        clearTimeout(deadline);
        relayReleaseDone = true;
        app.quit();
      });
      return;
    }
    relayReleaseDone = true;
  }
  appBehavior?.dispose();
  desktopCompanions?.dispose();
  voiceOverlay?.dispose();
  systemDictation?.dispose();
  floatingChats?.clear();
  quickAsk?.reset();
  hostedAppWindows?.clear();
  clearTimeout(warmWindowTimer);
  // Containers keep running; only an in-flight pull/up is cut short.
  hostComputer?.activate(false);
  void hostComputer?.close();
  localStack?.abort();
});
app.on("will-quit", event => {
  if (finalShutdownComplete || (!desktopDiagnostics && !closeLocalModels)) return;
  event.preventDefault();
  finalShutdown ??= Promise.allSettled([
    closeLocalModels?.(),
    desktopDiagnostics && Promise.race([desktopDiagnostics.close(), new Promise<void>(resolve => setTimeout(resolve, 1_000))]),
  ]).then(() => { finalShutdownComplete = true; app.quit(); });
});

/**
 * The owner's T3 Code, when its CLI is installed for this OS user (specs/agent-t3-code-threads/
 * spec.md). Projects are the T3 Code projects among the folders in the home `projects` and `Github` folders.
 */
function t3CodeHandler() {
  const binary = findT3Cli();
  if (!binary) return undefined;
  return new T3CodeService({ run: localT3CliRunner(binary), projectRoots: ["projects", "Github"].map(folder => path.join(app.getPath("home"), folder)) });
}

/** The pinned accessibility component shipped with this build, if any. */
function appControlComponent() {
  const pin = appControlBinary(process.platform, process.arch);
  if (!pin) return undefined;
  const binary = app.isPackaged
    ? path.join(process.resourcesPath, "app-control", pin.file)
    : path.join(app.getAppPath(), "../../node_modules/agent-desktop/bin", pin.file);
  const sha256 = app.isPackaged && process.platform === "win32" ? controlDigest(windowsPolicy, pin.sha256) : pin.sha256;
  return sha256 && existsSync(binary) ? { binary, sha256 } : undefined;
}
