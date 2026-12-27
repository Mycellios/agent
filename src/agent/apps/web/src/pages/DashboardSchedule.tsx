import { useLingui } from "@lingui/react/macro";
import { PanelSource, type PanelReading } from "@mycellios/contracts";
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
import type { RpcClient } from "../lib/rpc";

export function DashboardSchedule({
  client,
  familyId,
  scope,
  reading,
  close,
}: {
  client: RpcClient;
  familyId: string;
  scope: string;
  reading?: typeof PanelReading._output;
  close: () => void;
}) {
  const { t } = useLingui();
  const argsId = useId();
  const pathId = useId();
  const minutesId = useId();
  const sources = useQuery({
    queryKey: ["dashboard-sources", scope],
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
        <DialogDescription>{t`Only free, read-only API operations are available. The result stays private.`}</DialogDescription>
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
        {error && <p role="alert">{t`Check the arguments, field and permissions.`}</p>}
      </DialogContent>
    </Dialog>
  );
}
