import { isAndroidHost } from "../lib/android-host";
import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@mycellios/ui-web";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@mycellios/ui-web/components/ui/collapsible";
import { ArrowUp, ChevronDown, X } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { clientUpdates } from "../lib/client-update";
import { desktopBridge } from "../lib/desktop";
import { useWebUpdateSlot } from "./web-update-slot";

/** Browser and installed PWA share the same safe, server-verified update path. */
export function WebUpdates() {
  return isAndroidHost() ? null : <BrowserWebUpdates />;
}
function BrowserWebUpdates() {
  const updates = clientUpdates();
  const ready = useSyncExternalStore(updates.subscribe, updates.getSnapshot, () => null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"work-pending" | "unavailable" | null>(null);
  const { t } = useLingui();
  const slot = useWebUpdateSlot();
  if (!ready || ready === dismissed || desktopBridge()) return null;
  const notice = (
    <aside
      aria-label={t`New version available`}
      aria-live="polite"
      className={`min-w-0 rounded-xl border border-border bg-card p-2 text-card-foreground ${
        slot
          ? "mx-2.5 mt-1.5"
          : "fixed end-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-50 w-[min(18rem,calc(100vw-1.5rem))]"
      }`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="grid size-6 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
          <ArrowUp className="size-3.5" aria-hidden="true" />
        </span>
        <p className="min-w-0 flex-1 text-[13px] leading-4 font-semibold">
          <Trans>New version available</Trans>
        </p>
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground"
          aria-label={t`Not now`}
          title={t`Not now`}
          disabled={busy}
          onClick={() => setDismissed(ready)}
        >
          <X className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
      <Collapsible key={ready} className="mt-0.5">
        <div className="flex flex-wrap items-center justify-between gap-1.5 ps-8">
          <CollapsibleTrigger render={<Button variant="text" size="sm" className="group/update-details text-xs" />}>
            <Trans>Details</Trans>
            <ChevronDown className="size-3 group-aria-expanded/update-details:rotate-180" aria-hidden="true" />
          </CollapsibleTrigger>
          <Button
            size="sm"
            className="ms-auto"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                const result = await updates.applyUpdate();
                if (result === "reloading") return;
                setError(result);
              } catch {
                setError("unavailable");
              }
              setBusy(false);
            }}
          >
            {busy ? <Trans>Updating…</Trans> : <Trans>Update</Trans>}
          </Button>
        </div>
        <CollapsibleContent>
          <p className="px-1 pt-1.5 pb-0.5 text-xs leading-4 text-muted-foreground">
            <Trans>
              Your chats stay saved. Tasks running on the server will continue while Mycellios
              refreshes.
            </Trans>
          </p>
        </CollapsibleContent>
      </Collapsible>
      {error && (
        <p role="status" className="mt-1.5 rounded-md bg-destructive/10 px-2 py-1.5 text-xs leading-4 text-destructive">
          {error === "work-pending" ? (
            <Trans>Finish any call or recording, send or remove pending attachments, and save and close open forms before updating.</Trans>
          ) : (
            <Trans>Could not complete the update. Try again.</Trans>
          )}
        </p>
      )}
    </aside>
  );
  return slot ? createPortal(notice, slot) : notice;
}
