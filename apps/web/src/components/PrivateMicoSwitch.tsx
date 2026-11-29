import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot, PrivateMicoEngineOptions } from "@mycellios/contracts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  NativeSelect,
  NativeSelectOption,
  Switch,
} from "@mycellios/ui-web";
import { useEffect, useId, useState } from "react";
import { moveCloudMicoToPrivate, privateEngineChoices, privateErrorText, privateMicosBridge } from "../lib/private-micos";
import { useSpaceRpc } from "../lib/space-rpc";

/**
 * Desktop only: the per-Mico switch "Private: everything stays on this PC"
 * (specs/private-mico/spec.md). Turning it on is an explicit, confirmed move of this cloud Mico
 * to Desktop's encrypted store; the cloud copy is removed after the private one is saved.
 */
export function PrivateMicoSwitch({ bot, onMoved }: { bot: Bot; onMoved?: (privateId: string, cloudRemoved: boolean) => void }) {
  const { t } = useLingui();
  const bridge = privateMicosBridge();
  const rpc = useSpaceRpc();
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<PrivateMicoEngineOptions | null>(null);
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [moved, setMoved] = useState<string>();

  useEffect(() => {
    if (!open || !bridge) return;
    let current = true;
    setOptions(null);
    setError("");
    void bridge
      .engines()
      .then((value) => {
        if (!current) return;
        setOptions(value);
        setChoice(privateEngineChoices(value)[0]?.key ?? "");
      })
      .catch((cause) => { if (current) setError(privateErrorText(cause)); });
    return () => { current = false; };
  }, [bridge, open]);

  if (!bridge) return null;
  const choices = options ? privateEngineChoices(options) : [];
  const selected = choices.find((item) => item.key === choice);
  const name = bot.name;

  async function confirm() {
    if (!selected) return;
    setBusy(true);
    setError("");
    try {
      const result = await moveCloudMicoToPrivate(rpc, bot.id, selected.engine);
      if (!result.cloudRemoved) {
        // Never leave the person believing the cloud copy is gone when it is not.
        setMoved(result.mico.id);
        setError(t`It is saved on this PC, but its cloud copy could not be deleted. Delete it from the cloud yourself.`);
        return;
      }
      setOpen(false);
      onMoved?.(result.mico.id, true);
    } catch (cause) {
      setError(privateErrorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <label htmlFor={`${ids}-private`} className="flex min-h-11 items-center justify-between gap-3 text-sm text-foreground">
        <span>
          <Trans>Private: everything stays on this PC</Trans>
        </span>
        <Switch id={`${ids}-private`} checked={false} onCheckedChange={(checked) => { if (checked) setOpen(true); }} />
      </label>
      {open ? (
        <AlertDialog open onOpenChange={(value) => { if (!value && !busy) setOpen(false); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle className="break-words">
                <Trans>Make {name} private?</Trans>
              </AlertDialogTitle>
              <AlertDialogDescription>
                <Trans>
                  Its conversation and notes move to this PC, encrypted, and are deleted from the cloud. A private
                  Mico works only while this PC is on, with no connected apps, sharing, notifications or cloud
                  routines. Signing out of this PC deletes it, so export a backup.
                </Trans>
              </AlertDialogDescription>
            </AlertDialogHeader>
            {options && !choices.length ? (
              <p className="text-[13.5px] text-muted-foreground">
                <Trans>Sign in to Codex or Claude Code on this PC, or install a local model, first.</Trans>
              </p>
            ) : (
              <label htmlFor={`${ids}-engine`} className="flex items-center justify-between gap-3 text-sm">
                <Trans>Answers with</Trans>
                <NativeSelect id={`${ids}-engine`} className="max-w-2/3" value={choice} disabled={!options || busy}
                  onChange={(event) => setChoice(event.target.value)}>
                  {choices.map((item) => <NativeSelectOption key={item.key} value={item.key}>{item.label}</NativeSelectOption>)}
                </NativeSelect>
              </label>
            )}
            {error ? <p role="alert" className="text-[13.5px] text-destructive">{error}</p> : null}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={busy}><Trans>Cancel</Trans></AlertDialogCancel>
              {moved ? (
                <AlertDialogAction onClick={() => { setOpen(false); onMoved?.(moved, false); }}>
                  <Trans>Open Private Micos</Trans>
                </AlertDialogAction>
              ) : (
                <AlertDialogAction disabled={busy || !selected} aria-busy={busy} onClick={(event) => { event.preventDefault(); void confirm(); }}>
                  {busy ? t`Moving…` : t`Make private`}
                </AlertDialogAction>
              )}
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </>
  );
}
