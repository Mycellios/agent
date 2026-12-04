import { desktopBridge } from "./desktop";
import { eventAgentContext, eventAgentSpace, withEventAgentHeaders } from "./event-demo-agent";
import { startupFetch } from "./startup-fetch";
import { runWithChatReadPriority } from "./chat-read-priority";
import { getGeneralPreferences } from "./general-preferences";
import { guestModeActive } from "./guest-mode";
import { shouldRestoreSavedSpace } from "./startup-space";
import { createORPCClient, RECURSIVE_CLIENT_UNWRAP_KEYS } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import type { AppContract, ProductEvent } from "@mycellios/contracts";
import { ChatNotificationReadSchema, CLIENT_BUILD_HEADER, formatClientBuild } from "@mycellios/contracts";
import { displayIdentityEvent, displayIdentityResult } from "@mycellios/core";
import { clientCorrelationHeaders, responseCorrelation } from "@mycellios/logging/monitoring";
import { androidHostNotice, isAndroidHost } from "./android-host";
import { appPath } from "./app-path";
import { authClient } from "./auth";
import { CLIENT_BUILD } from "./client-build";
import { i18n } from "./i18n";
import { identityLabels } from "./identity-display";
import { reportClientError } from "./monitoring";
import { taskThreadInput, taskThreadResult, type TaskThreadScope } from "./task-thread-scope";
import { assertNoPrivateMicoReference } from "./private-micos";

const SPACE_STORAGE_KEY = "mycellios:space-id";
// Read once: changing this preference never changes the active Space.
let restoreSavedSpace = shouldRestoreSavedSpace(getGeneralPreferences().restoreLastWorkspace,
  typeof window === "undefined" ? "" : window.location?.pathname ?? "");

type RpcClientContext = { spaceId?: string | null; responseLocale?: string };

/** Floating chats and Quick Ask stay in the Space they opened with and never change the saved one. */
function pinnedSpaceWindow(): boolean {
  const desktop = desktopBridge();
  return Boolean(desktop?.chatWindow || desktop?.quickAsk);
}

function pinnedWindowSpace(): string | undefined {
  const desktop = desktopBridge();
  return desktop?.chatWindow?.spaceId ?? desktop?.quickAsk?.spaceId;
}

export function selectedSpaceId(): string | null {
  if (eventAgentContext()) return eventAgentSpace();
  const floatingSpace = pinnedWindowSpace();
  if (floatingSpace) return floatingSpace;
  if (typeof window === "undefined" || !restoreSavedSpace) return null;
  try {
    return window.localStorage.getItem(SPACE_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function selectSpace(id: string): boolean {
  if (eventAgentContext()) { eventAgentSpace(id); return true; }
  if (pinnedSpaceWindow()) return id === pinnedWindowSpace();
  restoreSavedSpace = true;
  try {
    window.localStorage.setItem(SPACE_STORAGE_KEY, id);
    return true;
  } catch {
    try {
      // Write failed but the desired selection is already durable — treat as success.
      return window.localStorage.getItem(SPACE_STORAGE_KEY) === id;
    } catch {
      return false;
    }
  }
}

export function clearSpaceSelection(): void {
  if (eventAgentContext()) return;
  if (pinnedSpaceWindow()) return;
  try {
    window.localStorage.removeItem(SPACE_STORAGE_KEY);
  } catch {
    // Ignore storage failures on sign-out / reset paths.
  }
}

/** Adds `x-rakazo-space-id` when a space is selected. */
export function withSpaceHeaders(
  init?: HeadersInit,
  spaceId: string | null = selectedSpaceId(),
): Headers {
  const headers = withEventAgentHeaders(init);
  if (spaceId) headers.set("x-rakazo-space-id", spaceId);
  else headers.delete("x-rakazo-space-id");
  return headers;
}

const responseListeners = new Set<(response: Response) => void>();

/** Every API reply, for the build handshake; RPC callers still get their own result. */
export function onRpcResponse(listener: (response: Response) => void): () => void {
  responseListeners.add(listener);
  return () => {
    responseListeners.delete(listener);
  };
}

const link = new RPCLink<RpcClientContext>({
  url: () =>
    typeof window === "undefined"
      ? "http://127.0.0.1:5173/rpc"
      : `${window.location.origin}${appPath("/rpc")}`,
  fetch: async (input, init, options) => {
    const request = new Request(input, init);
    const spaceId =
      options.context.spaceId === undefined ? selectedSpaceId() : options.context.spaceId;
    const correlation = clientCorrelationHeaders();
    const headers = withSpaceHeaders(request.headers, spaceId);
    const procedure = new URL(request.url).pathname.split("/rpc/")[1];
    const locale = procedure === "threads/send" ? options.context.responseLocale ?? i18n.locale : i18n.locale;
    if (locale) headers.set("x-mycellios-ui-locale", locale);
    if (CLIENT_BUILD) headers.set(CLIENT_BUILD_HEADER, formatClientBuild("web", CLIENT_BUILD));
    for (const [key, value] of Object.entries(correlation)) headers.set(key, value);
    const response = await runWithChatReadPriority(procedure, options.signal ?? request.signal, async (signal) => {
      try {
        return await startupFetch(request, {
          headers,
          credentials: "include",
          // Keep cancellation attached directly to fetch rather than only a cloned Request.
          signal,
        });
      } catch (error) {
        if (!signal.aborted)
          reportClientError(error, "rpc.transport", responseCorrelation(new Headers(correlation)));
        throw error;
      }
    });
    // Server exceptions are reported by the API; do not report every HTTP failure twice.
    recheckSessionOnUnauthorized(response.status);
    if (response.status === 401 && spaceId && spaceId === selectedSpaceId())
      void leaveUnavailableSpace(spaceId);
    for (const listener of responseListeners) listener(response);
    return response;
  },
});

/**
 * A 401 means the session behind the app's last known user may be gone, but Better Auth only
 * rechecks it on focus or a timer, so a backgrounded window would keep its stale user (and every
 * screen that polls) indefinitely. Recheck now: a signed-out answer routes to sign-in.
 */
export function recheckSessionOnUnauthorized(status: number): void {
  if (status === 401) authClient.$store.notify("$sessionSignal");
}

let leavingSpace: Promise<void> | null = null;

/**
 * The server answers 401 when the selected space is no longer one of the user's, for instance
 * after they are removed from it, and every request would keep failing. Ask without a space which
 * spaces the user has; if the selected one is not among them, reload into their default space.
 */
export function leaveUnavailableSpace(spaceId: string): Promise<void> {
  if (pinnedSpaceWindow()) return Promise.resolve();
  leavingSpace ??= (async () => {
    try {
      const { spaces } = await rpc.spaces.list(undefined, { context: { spaceId: null } });
      if (spaces.some((space) => space.id === spaceId) || selectedSpaceId() !== spaceId) return;
      clearSpaceSelection();
      window.location.reload();
    } catch {
      // Signed out or unreachable: leave the selection for the next request to try again.
    } finally {
      leavingSpace = null;
    }
  })();
  return leavingSpace;
}

export type RpcClient = ContractRouterClient<AppContract, RpcClientContext>;

// React's development performance track reads function names from changed props.
// Keep that read on the callable itself rather than treating it as an RPC path.
if (import.meta.env.DEV) RECURSIVE_CLIENT_UNWRAP_KEYS.add("name");

const displayLink = {
  call: async (...args: Parameters<typeof link.call>) => {
    const [path, input, options] = args;
    // A Private Mico never reaches a server (specs/private-mico/spec.md): refuse before sending.
    assertNoPrivateMicoReference(input);
    // A guest has no Agent account: the guest data layer answers locally and never calls the API.
    if (guestModeActive()) return (await import("./guest-rpc")).guestCall(path, input, options);
    const result = await link.call(path, input, options);
    if (isAndroidHost() && path[1] === "markRead" && (path[0] === "threads" || path[0] === "taskInbox") &&
        typeof result === "object" && result !== null && "notificationRead" in result) {
      const read = ChatNotificationReadSchema.safeParse(result.notificationRead);
      if (read.success) androidHostNotice("notification-chat-read", read.data);
    }
    if (path.join("/") === "threads/subscribe") {
      return (async function* () {
        for await (const event of result as AsyncIterable<ProductEvent>) {
          yield displayIdentityEvent(event, identityLabels());
        }
      })();
    }
    // Bootstrap can be prefetched before the locale catalog is ready. Its consumer projects it.
    return i18n.locale ? displayIdentityResult(path, result, identityLabels()) : result;
  },
};

export const rpc: RpcClient = createORPCClient(displayLink);

/** Keep late async follow-up requests in the shell's original auth boundary. */
export function createSpaceRpc(spaceId: string | null, taskScope?: TaskThreadScope): typeof rpc {
  const boundTask = taskScope ? { ...taskScope } : undefined;
  let taskAdmitted = false;
  let admitting: Promise<void> | null = null;
  const scopedContext = (context: RpcClientContext): RpcClientContext => ({
    ...context,
    // A call that names its own space (e.g. renaming another space's section) keeps it.
    spaceId: context.spaceId === undefined ? spaceId : context.spaceId,
  });
  const admissionRead = (path: readonly string[], privateRequest: boolean) => privateRequest &&
    (path[0] === "bootstrap" || (path[0] === "threads" && ["get", "head", "messages"].includes(path[1] ?? "")));
  /** Admit the task through this client: the history may have been read by another one. */
  const admitTask = (task: TaskThreadScope, context: RpcClientContext) => {
    admitting ??= (async () => {
      const path = ["threads", "head"];
      const input = { botId: task.botId, taskThreadId: task.taskThreadId };
      // Shared by concurrent writes, so it does not take one caller's abort signal.
      const result = await displayLink.call(path, input, { context: scopedContext(context) });
      taskThreadResult(path, input, result, task);
      taskAdmitted = true;
    })().finally(() => { admitting = null; });
    return admitting;
  };
  return createORPCClient({
    call: async (path, input, options) => {
      const boundInput = taskThreadInput(path, input, boundTask);
      const privateRequest = Boolean(boundTask && boundInput && typeof boundInput === "object" &&
        "taskThreadId" in boundInput && boundInput.taskThreadId === boundTask.taskThreadId);
      const admission = admissionRead(path, privateRequest);
      if (privateRequest && options.context.spaceId !== undefined && options.context.spaceId !== spaceId)
        throw new Error("This task request belongs to a different Space.");
      if (privateRequest && !admission && !taskAdmitted) await admitTask(boundTask!, options.context);
      const result = await displayLink.call(path, boundInput, { ...options, context: scopedContext(options.context) });
      try {
        const validated = taskThreadResult(path, boundInput, result, boundTask);
        if (admission) taskAdmitted = true;
        return validated;
      } catch (error) {
        if (admission) taskAdmitted = false;
        throw error;
      }
    },
  });
}

const spaceClients = new Map<string, RpcClient>();

/** Reuse a client for settings without changing the selected space. */
export function rpcForSpace(spaceId: string): RpcClient {
  let client = spaceClients.get(spaceId);
  if (!client) {
    client = createSpaceRpc(spaceId);
    spaceClients.set(spaceId, client);
  }
  return client;
}
