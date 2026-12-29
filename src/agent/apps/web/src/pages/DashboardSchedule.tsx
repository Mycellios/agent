import { useLingui } from "@lingui/react/macro";
import { PanelSource, type DashboardEntry, type PanelReading } from "@mycellios/contracts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Input,
  Textarea,
} from "@mycellios/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { routineScheduleParts } from "./routines/routine-summary";
import type { RpcClient } from "../lib/rpc";

export function DashboardSchedule({
  client,
  item,
  scope,
  reading,
  close,
}: {
  client: RpcClient;
  item: DashboardEntry;
  scope: string;
  reading?: typeof PanelReading._output;
  close: () => void;
}) {
  const { t, i18n } = useLingui();
  const { familyId, title } = item;
  const numeric = item.content.kind === "number";
  const routines = useQuery({
    queryKey: ["dashboard-routines", scope, familyId],
    queryFn: () => client.artifacts.dashboardRoutines({ familyId }),
    retry: false,
    gcTime: 0,
  });
  const [routineMode, setRoutineMode] = useState(!numeric);
  const [choice, setChoice] = useState<string>();
  const linked = routines.data?.linked;
  const routine = routines.data?.options.find((r) => r.id === choice);
  const showRoutine = !!linked || (routineMode && !routines.data?.scheduled);
  async function changeRoutine() {
    if (!linked && !routine) return;
    setBusy(true);
    setError(false);
    try {
      await client.artifacts.linkDashboardRoutine(linked
        ? { familyId, unlink: linked.linkId }
        : { familyId, routineId: routine!.id });
      close();
    } catch {
      setError(true);
      setBusy(false);
      void routines.refetch();
    }
  }
  const argsId = useId();
  const pathId = useId();
  const minutesId = useId();
  const sources = useQuery({
    queryKey: ["dashboard-sources", scope],
    enabled: numeric && !showRoutine,
    queryFn: () => client.artifacts.dashboardSources(),
    retry: false,
  });
  const [index, setIndex] = useState<number>();
  const [minutes, setMinutes] = useState(String(reading?.source.minutes ?? 30));
  const [path, setPath] = useState(reading?.source.path ?? "");
  const [args, setArgs] = useState(JSON.stringify(reading?.source.args ?? {}));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const options = sources.data ?? [];
  const selected =
    index ??
    options.findIndex(
      (o) => o.signature === reading?.source.signature && o.tool === reading?.source.tool,
    );
  const option = options[selected];
  async function save(stop = false) {
    setBusy(true);
    setError(false);
    try {
      const source = stop
        ? null
        : PanelSource.parse({
            install: option?.install,
            tool: option?.tool,
            signature: option?.signature,
            minutes: Number(minutes),
            path,
            args: JSON.parse(args),
          });
      await client.artifacts.scheduleDashboard({ familyId, source });
      close();
    } catch {
      setError(true);
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent className="max-w-md max-h-[90dvh] overflow-y-auto">
        <DialogTitle>{t`Scheduled refresh`}</DialogTitle>
        <DialogDescription className="break-words">{title}</DialogDescription>
        {routines.isPending ? <p role="status">{t`Loading…`}</p> :
          routines.isError ? <p role="alert">{t`Could not load sources.`}</p> : <>
          {numeric && !linked && !routines.data.scheduled && (
            <div className="grid grid-cols-2 gap-1">
              <Button variant={!showRoutine ? "default" : "outline"} aria-pressed={!showRoutine}
                disabled={busy} onClick={() => { setRoutineMode(false); setError(false); }}>{t`API read`}</Button>
              <Button variant={showRoutine ? "default" : "outline"} aria-pressed={showRoutine}
                disabled={busy} onClick={() => { setRoutineMode(true); setError(false); }}>{t`Existing routine`}</Button>
            </div>
          )}
          {showRoutine ? linked ? <>
            <div className="grid gap-1 break-words">
              <strong>{linked.name}</strong>
              <p>{linked.active ? t`Linked` : t`Paused`} · {routineScheduleParts(linked, i18n.locale).join(", ")} · {linked.timezone}</p>
              <p className="text-sm text-muted-foreground">{t`Last card update`} · {new Date(item.createdAt).toLocaleString(i18n.locale)}</p>
            </div>
            <p className="text-sm">{t`Unlinking keeps the report and the routine’s schedule.`}</p>
            <Button disabled={busy} variant="outline" onClick={() => void changeRoutine()}>{t`Unlink`}</Button>
          </> : <>
            {!numeric && <h3 className="font-medium">{t`Existing routine`}</h3>}
            {!routines.data.options.length ? <p>{t`No eligible private routines for this Mico.`}</p> :
              <div className="grid gap-2 max-h-52 overflow-y-auto">
                {routines.data.options.map((r) => (
                  <Button key={r.id} variant={choice === r.id ? "default" : "outline"}
                    className="h-auto flex-col items-start whitespace-normal break-words text-start py-2"
                    disabled={busy} aria-pressed={choice === r.id} onClick={() => setChoice(r.id)}>
                    <span>{r.name}</span>
                    <span className="text-xs font-normal">{r.active ? "" : t`Paused` + " · "}{routineScheduleParts(r, i18n.locale).join(", ")} · {r.timezone}</span>
                  </Button>
                ))}
              </div>}
            {routine && <p className="text-sm">{t`On future runs, this routine may update “${title}”. Its usual frequency and costs stay the same.`}</p>}
            {!!routines.data.options.length && <Button disabled={busy || !routine} onClick={() => void changeRoutine()}>{t`Link routine`}</Button>}
          </> : <>
        <p className="text-sm text-muted-foreground">{t`Only free, read-only API operations are available. The result stays private.`}</p>
        {sources.isPending ? (
          <p role="status">{t`Loading…`}</p>
        ) : sources.isError ? (
          <p role="alert">{t`Could not load sources.`}</p>
        ) : options.length === 0 ? (
          <p>{t`No eligible operations found.`}</p>
        ) : (
          <>
            <div className="grid gap-1">
              {options.map((o, i) => (
                <Button
                  key={o.install + ":" + o.tool}
                  variant={selected === i ? "default" : "outline"}
                  className="whitespace-normal break-all h-auto py-2"
                  aria-pressed={selected === i}
                  onClick={() => setIndex(i)}
                >
                  {o.label}
                </Button>
              ))}
            </div>
            <label htmlFor={argsId}>
              {t`Fixed arguments (JSON)`}
              <Textarea id={argsId} value={args} maxLength={4096} onChange={(e) => setArgs(e.target.value)} />
            </label>
            <label htmlFor={pathId}>
              {t`Numeric field`}
              <Input id={pathId}
                placeholder="counts.0.total"
                maxLength={256}
                value={path}
                onChange={(e) => setPath(e.target.value)}
              />
            </label>
            <label htmlFor={minutesId}>
              {t`Interval in minutes (5–1440)`}
              <Input id={minutesId}
                type="number"
                min={5}
                max={1440}
                value={minutes}
                onChange={(e) => setMinutes(e.target.value)}
              />
            </label>
            <Button
              disabled={busy || !option || !path}
              onClick={() => void save()}
            >{t`Allow scheduled reads`}</Button>
          </>
        )}
        {reading && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void save(true)}
          >{t`Stop scheduled reads`}</Button>
        )}
        </>}
        </>}
        {error && <p role="alert">{showRoutine ? t`Could not change the routine link.` : t`Check the arguments, field and permissions.`}</p>}
      </DialogContent>
    </Dialog>
  );
}
