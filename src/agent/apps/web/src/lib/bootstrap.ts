import { desktopBridge } from "./desktop";
import type { AppBootstrap } from "@mycellios/contracts";
import { ATTACHMENT_MAX_BYTES, attachmentMaxBytes } from "@mycellios/contracts";
import { displayIdentityResult } from "@mycellios/core";
import { appRoute } from "./app-path";
import { initialBootstrapTarget } from "./bootstrap-target";
import { warmRememberedConversation } from "./conversation-preload";
import { guestModeActive } from "./guest-mode";
import { identityLabels } from "./identity-display";
import { markOnce } from "./performance";
import { rpc, selectedSpaceId } from "./rpc";
import { warmInitialProjectHistories } from "./use-projects";

let ticketBoardEnabled = false;
let maxUploadSizeBytes = ATTACHMENT_MAX_BYTES;
export function getMaxUploadSizeBytes() {
  return maxUploadSizeBytes;
}
const capabilityListeners = new Set<() => void>();
export function getTicketBoardEnabled() {
  return ticketBoardEnabled;
}
export function subscribeTicketBoardEnabled(listener: () => void) {
  capabilityListeners.add(listener);
  return () => {
    capabilityListeners.delete(listener);
  };
}

let primedBootstrap: {
  botId?: string;
  promise: Promise<AppBootstrap>;
} | null = null;

const initialRoute = appRoute(window.location.pathname);
const desktop = desktopBridge();
const initialTarget = initialBootstrapTarget(initialRoute, Boolean(desktop));
if (initialTarget) {
  const { botId } = initialTarget;
  const space = selectedSpaceId() ?? null;
  const params = new URLSearchParams(window.location.search);
  const promise = requestBootstrap(botId).then(bootstrap => {
    // Desktop mounts its initial cloud window hidden. Start one history read
    // when the server confirms its scope, before waiting for the window or tabs.
    if (desktop && !desktop.chatWindow &&
      !["task", "view", "m", "look", "draft", "noticeSpace", "taskSpace"].some(key => params.has(key)) &&
      (selectedSpaceId() ?? null) === space && (!space || bootstrap.me.spaceId === space)) {
      const target = bootstrap.thread?.botId ?? botId ?? bootstrap.bots[0]?.id;
      if (target && bootstrap.bots.some(bot => bot.id === target)) {
        if (space) warmRememberedConversation(bootstrap.me.userId, space, target);
        else warmRememberedConversation(bootstrap.me.userId, null, target, bootstrap.me.spaceId);
      }
    }
    return bootstrap;
  });
  // Authentication can redirect before Shell consumes this speculative request.
  // Register a rejection handler immediately while preserving rejection for a consumer.
  void promise.catch(() => undefined);
  primedBootstrap = { botId, promise };
  if (initialRoute === "/app" && !window.location.search && !desktop?.chatWindow) {
    void promise.then(({ me }) => warmInitialProjectHistories(me.userId, me.spaceId)).catch(() => undefined);
  }
}

/** The speculative first-load bootstrap, left in place for the shell to take. */
export function peekInitialBootstrap(): Promise<AppBootstrap> | undefined {
  if (guestModeActive()) return undefined;
  return primedBootstrap?.promise;
}

export function takeInitialBootstrap(botId?: string) {
  // The speculative request went to the Agent API before anyone knew the visitor was a guest; the
  // guest shell reads its own data layer instead, so a guest never takes it.
  const primed = !guestModeActive() && primedBootstrap?.botId === botId ? primedBootstrap : null;
  primedBootstrap = null;
  if (primed) {
    return primed.promise.then(
      (value) => displayIdentityResult(["bootstrap"], value, identityLabels()) as AppBootstrap,
    );
  }
  return requestBootstrap(botId);
}

function requestBootstrap(botId?: string) {
  markOnce("rk:renderer:bootstrap-request-start");
  return rpc.bootstrap({ history: "recent" as const, ...(botId ? { botId } : {}) }).then((bootstrap) => {
    markOnce("rk:renderer:bootstrap-response");
    return applyCapabilities(bootstrap);
  });
}

function applyCapabilities(bootstrap: AppBootstrap): AppBootstrap {
  ticketBoardEnabled = bootstrap.me.ticketBoardEnabled;
  maxUploadSizeBytes = attachmentMaxBytes(bootstrap.me);
  for (const listener of capabilityListeners) listener();
  return bootstrap;
}
