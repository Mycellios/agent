import { isAndroidHost } from "../lib/android-host";
import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@mycellios/ui-web";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@mycellios/ui-web/components/ui/collapsible";
import { ArrowUp, ChevronDown, LoaderCircle, X } from "lucide-react";
import { useId, useState, useSyncExternalStore } from "react";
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
  const titleId = useId();
  if (!ready || ready === dismissed || desktopBridge()) return null;
  const inChat = slot?.dataset.placement === "chat";
  const notice = (
    <aside
      aria-labelledby={titleId}
      className={`min-w-0 rounded-xl border border-border bg-card text-card-foreground ${
        slot
          ? inChat ? "mx-3 my-2" : "mx-2.5 mt-1.5"
          : "fixed end-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-50 w-[min(18rem,calc(100vw-1.5rem))]"
      }`}
    >
      <Collapsible key={ready}>
        <div className="flex min-h-12 min-w-0 items-center gap-2 py-1 ps-3 pe-1">
          {busy ? (
            <LoaderCircle className="size-4 shrink-0 text-muted-foreground motion-safe:animate-spin" aria-hidden="true" />
          ) : (
            <ArrowUp className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <div className="min-w-0 flex-1">
            <p id={titleId} role="status" className="text-[13px] leading-4 font-semibold">
              {busy ? <Trans>Updating…</Trans> : <Trans>New version available</Trans>}
            </p>
            {!busy && (
              <CollapsibleTrigger render={<Button variant="text" size="xs" className="group/update-details h-7 text-xs" />}>
                <Trans>Details</Trans>
                <ChevronDown className="size-3 group-aria-expanded/update-details:rotate-180" aria-hidden="true" />
              </CollapsibleTrigger>
            )}
          </div>
          {!busy && (
            <>
              <Button
                size="sm"
                className="max-md:h-11"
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
                <Trans>Update</Trans>
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground max-md:size-11"
                aria-label={t`Not now`}
                title={t`Not now`}
                onClick={() => setDismissed(ready)}
              >
                <X className="size-4" aria-hidden="true" />
              </Button>
            </>
          )}
        </div>
        {!busy && <CollapsibleContent>
          <p className="mx-3 border-t border-border pt-2 pb-2.5 text-xs leading-4 text-muted-foreground">
            <Trans>
              Your chats stay saved. Tasks running on the server will continue while Mycellios
              refreshes.
            </Trans>
          </p>
        </CollapsibleContent>}
      </Collapsible>
      {error && (
        <p role="status" className="mx-3 border-t border-border pt-2 pb-2.5 text-xs leading-4 text-destructive">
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
