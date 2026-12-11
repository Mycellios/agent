import { BROWSER_EXTENSION_ORIGINS } from "@mycellios/contracts/content-security-policy";
import { useEffect, useState } from "react";
import { BROWSER_X_STATUS_REASONS, type BrowserXStatusReason } from "../../../../../contracts/browser-x";

/**
 * What the Mycellios browser extension reports about X replies to the app framed in its side panel:
 * whether x.com access was granted and whether a reply could be sent now. Outside the panel nothing
 * reports, which is "unknown".
 */
export type BrowserXState =
  | { kind: "unknown" }
  | { kind: "needs-access" }
  | { kind: "ready" }
  | { kind: "blocked"; reason: BrowserXStatusReason };

/** Reads one message from the extension's panel; anything else, or any other sender, is ignored. */
export function parseBrowserXMessage(event: Pick<MessageEvent<unknown>, "origin" | "data" | "source">, parent: unknown): BrowserXState | null {
  if (event.source !== parent || !BROWSER_EXTENSION_ORIGINS.some((origin) => origin === event.origin)) return null;
  const data = event.data;
  if (typeof data !== "object" || data === null || (data as { type?: unknown }).type !== "mycellios:browser-x-status") return null;
  const value = data as { granted?: unknown; ready?: unknown; reason?: unknown };
  if (typeof value.granted !== "boolean") return null;
  if (!value.granted) return { kind: "needs-access" };
  if (value.ready === true) return { kind: "ready" };
  const reason = BROWSER_X_STATUS_REASONS.find((item) => item === value.reason);
  return reason ? { kind: "blocked", reason } : { kind: "blocked", reason: "server-failed" };
}

export function useBrowserXStatus(): BrowserXState {
  const [state, setState] = useState<BrowserXState>({ kind: "unknown" });
  useEffect(() => {
    if (typeof window === "undefined" || window.parent === window) return;
    const receive = (event: MessageEvent<unknown>) => {
      const next = parseBrowserXMessage(event, window.parent);
      if (next) setState(next);
    };
    window.addEventListener("message", receive);
    // The panel answers with its current state; it also sends it by itself when the app loads or it changes.
    for (const origin of BROWSER_EXTENSION_ORIGINS) window.parent.postMessage({ type: "mycellios:browser-x-status-request" }, origin);
    return () => window.removeEventListener("message", receive);
  }, []);
  return state;
}
