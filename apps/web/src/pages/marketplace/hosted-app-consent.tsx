import { Trans } from "@lingui/react/macro";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@mycellios/ui-web";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { CapabilityConsent, ConsentCapability } from "./app-storage-bridge";

const KEY = "mycellios.hosted-app-consent.v1";
const storageKey = (userId: string, siteId: string) => `${KEY}:${userId}:${siteId}`;

/** Capabilities this person accepted for this app on this device; unreadable storage is none. */
export function rememberedConsent(userId: string, siteId: string): ConsentCapability[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(storageKey(userId, siteId)) ?? "[]");
    return Array.isArray(raw)
      ? (["storage", "files"] as const).filter((name) => raw.includes(name))
      : [];
  } catch {
    return [];
  }
}
export function rememberConsent(userId: string, siteId: string, name: ConsentCapability) {
  try {
    const next = [...new Set([...rememberedConsent(userId, siteId), name])];
    window.localStorage.setItem(storageKey(userId, siteId), JSON.stringify(next));
  } catch {
    // Blocked storage: the acceptance still holds for this page load.
  }
}

type Pending = { name: ConsentCapability; resolve: (accepted: boolean) => void };

/**
 * Per-capability consent for one app and viewer (specs/hosted-web-platform/spec.md, phase 1):
 * the first `mycellios.use("storage" | "files")` asks in the host, an acceptance is remembered
 * per (app, user) on this device and a refusal lasts for the page load.
 */
export function useHostedAppConsent(
  siteId: string,
  userId: string | null,
  title: string,
): { consent: CapabilityConsent; dialog: ReactNode } {
  const [queue, setQueue] = useState<Pending[]>([]);
  const queued = useRef<Pending[]>([]);
  const update = (next: Pending[]) => {
    queued.current = next;
    setQueue(next);
  };
  useEffect(
    () => () => {
      // A host that leaves refuses whatever was still waiting.
      for (const item of queued.current) item.resolve(false);
      queued.current = [];
    },
    [siteId, userId],
  );
  // Without a known viewer nothing is remembered, but the prompt still asks every load.
  const consent = useMemo<CapabilityConsent>(
    () => ({
      remembered: (name) => (userId ? rememberedConsent(userId, siteId).includes(name) : false),
      ask: (name) =>
        new Promise<boolean>((resolve) => {
          update([...queued.current, { name, resolve }]);
        }),
    }),
    [siteId, userId],
  );
  const current = queue[0];
  const decide = (accepted: boolean) => {
    // Cancel and the dialog's own close both report; only the first answer counts.
    if (!current || !queued.current.includes(current)) return;
    if (accepted && userId) rememberConsent(userId, siteId, current.name);
    update(queued.current.filter((item) => item !== current));
    current.resolve(accepted);
  };
  const dialog = (
    <AlertDialog
      open={current !== undefined}
      onOpenChange={(open) => {
        if (!open) decide(false);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {current?.name === "files" ? (
              <Trans>Let {title} save files?</Trans>
            ) : (
              <Trans>Let {title} save data?</Trans>
            )}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {current?.name === "files" ? (
              <Trans>
                The app keeps large files, such as videos and images, for your account. It never
                sees your account, your Space or other apps.
              </Trans>
            ) : (
              <Trans>
                The app keeps its own data for your account. It never sees your account, your
                Space or other apps.
              </Trans>
            )}{" "}
            <Trans>This device remembers your answer.</Trans>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => decide(false)}>
            <Trans>Not now</Trans>
          </AlertDialogCancel>
          <AlertDialogAction onClick={() => decide(true)}>
            <Trans>Allow</Trans>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { consent, dialog };
}
