import { Trans, useLingui } from "@lingui/react/macro";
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
import type { HostedWebConnectorDescription } from "@mycellios/contracts";
import type { CapabilityConsent, ConsentKey, RecordingCard } from "./app-storage-bridge";

const KEY = "mycellios.hosted-app-consent.v1";
const storageKey = (userId: string, siteId: string) => `${KEY}:${userId}:${siteId}`;

/** `storage`, `files`, `model`, `video` or one connector server (`connector:mcp:<slug>`). */
const CONSENT_KEY = /^(?:storage|files|model|video|connector:(?:mcp|composio):[a-z0-9][a-z0-9_-]{0,63})$/;
/** Capabilities this person accepted for this app on this device; unreadable storage is none. */
export function rememberedConsent(userId: string, siteId: string): ConsentKey[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(storageKey(userId, siteId)) ?? "[]");
    return Array.isArray(raw)
      ? raw.filter((name): name is ConsentKey => typeof name === "string" && CONSENT_KEY.test(name))
      : [];
  } catch {
    return [];
  }
}
export function rememberConsent(userId: string, siteId: string, name: ConsentKey) {
  try {
    const next = [...new Set([...rememberedConsent(userId, siteId), name])];
    window.localStorage.setItem(storageKey(userId, siteId), JSON.stringify(next));
  } catch {
    // Blocked storage: the acceptance still holds for this page load.
  }
}

type Pending = {
  name: ConsentKey;
  connector?: HostedWebConnectorDescription;
  /** A per-recording price card (`video`): never remembered, asked for every recording. */
  card?: RecordingCard;
  resolve: (accepted: boolean) => void;
};

/**
 * Per-capability consent for one app and viewer (specs/hosted-web-platform/spec.md, phase 1):
 * the first `mycellios.use("storage" | "files")` asks in the host, an acceptance is remembered
 * per (app, user) on this device and a refusal lasts for the page load. Phase 6 asks the same way
 * before the first model question (it spends the viewer's Credits) and before the first call to
 * each connector server, listing its allowed tools and which may change data. `video` asks once
 * per app, and then shows the host's own price card for every recording (never remembered).
 */
export function useHostedAppConsent(
  siteId: string,
  userId: string | null,
  title: string,
): { consent: CapabilityConsent; dialog: ReactNode } {
  const { t, i18n } = useLingui();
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
      ask: (name, connector) =>
        new Promise<boolean>((resolve) => {
          update([...queued.current, { name, connector, resolve }]);
        }),
      confirmRecording: (card, signal) =>
        new Promise<boolean>((resolve) => {
          if (signal?.aborted) return resolve(false);
          const pending: Pending = { name: "video", card, resolve };
          // The app stopped listening (reload, unmount, deadline): the card goes and nothing is charged.
          signal?.addEventListener(
            "abort",
            () => {
              if (!queued.current.includes(pending)) return;
              update(queued.current.filter((item) => item !== pending));
              resolve(false);
            },
            { once: true },
          );
          update([...queued.current, pending]);
        }),
    }),
    [siteId, userId],
  );
  const current = queue[0];
  const connectorName = current?.connector?.name ?? "";
  const decide = (accepted: boolean) => {
    // Cancel and the dialog's own close both report; only the first answer counts.
    if (!current || !queued.current.includes(current)) return;
    if (accepted && userId && !current.card) rememberConsent(userId, siteId, current.name);
    update(queued.current.filter((item) => item !== current));
    current.resolve(accepted);
  };
  const credits = (microunits: number) =>
    new Intl.NumberFormat(i18n.locale || "en", { maximumFractionDigits: 6 }).format(microunits / 1_000_000);
  const price = current?.card ? credits(current.card.maximumMicrounits) : "";
  const feePercent = (current?.card?.serviceFeeBasisPoints ?? 0) / 100;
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
            {current?.card ? (
              <Trans>Record this demo with {title}?</Trans>
            ) : current?.name === "video" ? (
              <Trans>Let {title} record demo videos with your Credits?</Trans>
            ) : current?.name === "model" ? (
              <Trans>Let {title} use your Credits for AI answers?</Trans>
            ) : current?.connector ? (
              <Trans>Let {title} use your {connectorName} connection?</Trans>
            ) : current?.name === "files" ? (
              <Trans>Let {title} save files?</Trans>
            ) : (
              <Trans>Let {title} save data?</Trans>
            )}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {current?.card ? (
              <>
                <strong>
                  <Trans>Up to {price} Credits</Trans>
                </strong>{" "}
                {t`Includes the ${feePercent}% Mycellios service fee. Processed by an external recorder. You pay for the seconds actually recorded, never more than this price.`}
              </>
            ) : current?.name === "video" ? (
              <Trans>
                Each recording is shown to you with its price first and is paid from your own
                Credits. The app never sees your account, balance or payment details.
              </Trans>
            ) : current?.name === "model" ? (
              <Trans>
                Each question you ask in this app goes to the Mycellios model and is paid from your
                own Credits, up to the app's daily limit. The app never sees your account or balance.
              </Trans>
            ) : current?.connector ? (
              <Trans>
                The app can run these tools with your own connection when you use it. It never
                receives your sign-in or keys, only the results.
              </Trans>
            ) : current?.name === "files" ? (
              <Trans>
                The app keeps large files, such as videos and images, for your account. It never
                sees your account, your projects or other apps.
              </Trans>
            ) : (
              <Trans>
                The app keeps its own data for your account. It never sees your account, your
                Space or other apps.
              </Trans>
            )}
            {current?.card ? null : (
              <>
                {" "}
                <Trans>This device remembers your answer.</Trans>
              </>
            )}
          </AlertDialogDescription>
          {current?.connector ? (
            <ul className="hosted-app-consent-tools">
              {current.connector.tools.map((tool) => (
                <li key={tool.name}>
                  <code>{tool.name}</code>{" "}
                  {tool.readOnly === true ? (
                    <small>
                      <Trans>Reads only</Trans>
                    </small>
                  ) : (
                    <strong>
                      <Trans>May change your data</Trans>
                    </strong>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => decide(false)}>
            <Trans>Not now</Trans>
          </AlertDialogCancel>
          <AlertDialogAction onClick={() => decide(true)}>
            {current?.card ? <Trans>Create and use Credits</Trans> : <Trans>Allow</Trans>}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return { consent, dialog };
}
