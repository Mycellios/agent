import { useLingui } from "@lingui/react/macro";
import { Button, NativeSelect, NativeSelectOption } from "@mycellios/ui-web";
import { useEffect, useId, useState } from "react";
import type { RpcClient } from "../../lib/rpc";
import { useSpaceRpc } from "../../lib/space-rpc";

type PrivateSources = Awaited<ReturnType<RpcClient["routines"]["privateSources"]>>;

export function RoutinePrivateSource({
  routineId,
  disabled,
  onOpenConnections,
}: {
  routineId: string;
  disabled: boolean;
  onOpenConnections: () => void;
}) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const id = useId();
  const [data, setData] = useState<PrivateSources | null>(null);
  const [selection, setSelection] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  // Only the server can confirm ownership and eligibility. Recheck after Connections closes.
  useEffect(() => {
    let current = true;
    setData(null);
    setConsent(false);
    setFailed(false);
    void rpc.routines
      .privateSources({ routineId })
      .then((result) => {
        if (!current) return;
        setData(result);
        setSelection(result.serverId ?? "");
      })
      .catch(() => {
        // Ineligible routines and older servers do not expose this control.
      });
    return () => {
      current = false;
    };
  }, [rpc, routineId]);

  if (!data) return null;
  const linked = data.sources.find((source) => source.id === data.serverId);
  const selected = data.sources.find((source) => source.id === selection);
  const locked = disabled || busy || failed;
  const linkedName = linked?.name;
  const sourceName = selected?.name;

  async function changeAccess(serverId: string | null) {
    if (locked || (serverId !== null && (!consent || selected?.id !== serverId))) return;
    setBusy(true);
    try {
      await rpc.routines.setPrivateSource({
        routineId,
        serverId,
        revision: serverId ? (selected?.revision ?? null) : null,
      });
      setData((previous) => previous && { ...previous, serverId });
      setSelection(serverId ?? "");
    } catch {
      setFailed(true);
    } finally {
      setConsent(false);
      setBusy(false);
    }
  }

  return (
    <fieldset className="mt-5 min-w-0 space-y-2 text-sm" disabled={locked}>
      <label
        htmlFor={id}
        className="block text-muted-foreground"
      >{t`Private source (optional)`}</label>
      <NativeSelect
        id={id}
        className="w-full min-w-0"
        value={selection}
        onChange={(event) => {
          setSelection(event.target.value);
          setConsent(false);
        }}
      >
        <NativeSelectOption value="">
          {t({ message: "None", context: "private source" })}
        </NativeSelectOption>
        {data.serverId && !linked ? (
          <NativeSelectOption value={data.serverId} disabled>{t`Unavailable`}</NativeSelectOption>
        ) : null}
        {data.sources.map((source) => (
          <NativeSelectOption key={source.id} value={source.id}>
            {source.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="outline" onClick={onOpenConnections}>
          {data.serverId
            ? t({ message: "Reconnect", context: "private source" })
            : t`Connect account`}
        </Button>
        {data.serverId ? (
          <Button type="button" size="sm" variant="ghost" onClick={() => void changeAccess(null)}>
            {t`Remove access`}
          </Button>
        ) : null}
      </div>
      {!failed ? (
        <p role="status" className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {busy
            ? t`Saving…`
            : linked
              ? t`Read-only access to ${linkedName} for this routine.`
              : data.serverId
                ? t`Source unavailable. Reconnect or remove access.`
                : t`Linking grants this routine read-only access to the daily summary.`}
        </p>
      ) : null}
      {selected && selected.id !== data.serverId ? (
        <>
          <label className="flex items-start gap-2 py-1 [overflow-wrap:anywhere]">
            <input
              type="checkbox"
              className="mt-0.5 size-4 shrink-0 accent-primary"
              checked={consent}
              onChange={(event) => setConsent(event.target.checked)}
            />
            {t`I authorize this routine to read ${sourceName} on every run`}
          </label>
          <Button
            type="button"
            size="sm"
            disabled={!consent || locked}
            onClick={() => void changeAccess(selected.id)}
          >
            {t`Link source`}
          </Button>
        </>
      ) : null}
      {failed ? (
        <p
          role="alert"
          className="text-sm text-destructive"
        >{t`Could not confirm access. Reopen the routine to check it.`}</p>
      ) : null}
    </fieldset>
  );
}
