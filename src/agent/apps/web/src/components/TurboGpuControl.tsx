import { useLingui } from "@lingui/react/macro";
import type { MycelliosDesktop, TurboGpuStatus } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { useEffect, useRef, useState } from "react";

type Bridge = NonNullable<MycelliosDesktop["turboGpu"]>;

export function TurboGpuControl({ bridge }: { bridge: Bridge }) {
  const { t, i18n } = useLingui();
  const dialog = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState<TurboGpuStatus>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void bridge.status().then(value => { if (live) setStatus(value); }, () => {});
    return () => { live = false; };
  }, [bridge]);

  async function run(action: keyof Bridge) {
    setBusy(true);
    try {
      const next = await bridge[action]();
      if (next.error && next.state === "unsupported") throw new Error();
      setStatus(next);
    } catch {
      setStatus(previous => previous && { ...previous, error: "change" });
    } finally { setBusy(false); }
  }

  if (!status || status.state === "unsupported") return null;
  const { state, beforeMs, afterMs } = status;
  const labels = {
    available: t`View requirements`,
    pending: t`Restart pending`,
    active: t`Module verified`,
    failed: t`Verification failed`,
    disabling: t`Restart to disable`,
  };
  const format = new Intl.NumberFormat(i18n.locale, { maximumSignificantDigits: 4 });
  return <>
    <Button variant="ghost" className="h-auto w-full justify-start px-2.5 py-1 text-xs"
      onClick={() => { dialog.current?.showModal(); void run("status"); }}>
      Turbo GPU · {labels[state]}
    </Button>
    <dialog ref={dialog} aria-label="Turbo GPU" className="m-auto w-[min(26rem,90vw)] rounded-xl bg-card p-5 text-start text-sm text-foreground shadow-lg backdrop:bg-black/40">
      <div className="grid gap-3">
        <h2 className="text-base font-semibold">Turbo GPU · {labels[state]}</h2>
        {state === "available" && <>
          <p>{t`Requires Debian or Ubuntu, one RTX 3090, GRUB, Secure Boot off, GPU Unlock 2.0.0 and CUDA-enabled PyTorch in system Python. Pause GPU work before testing.`}</p>
          <p>{t`Desktop tests the GPU locally with PyTorch, then asks for administrator access to change Linux boot settings. You could lose video output or need system recovery. Performance may not improve.`}</p>
        </>}
        {(state === "pending" || state === "disabling") && <p>{t`Restart your computer when ready, then reopen Desktop to check the result.`}</p>}
        {state === "failed" && <p>{t`GPU Unlock could not be verified. You can undo the boot change.`}</p>}
        {state === "active" && <p>{t`The module is verified. Only a local test can compare performance.`}</p>}
        {state === "active" && !beforeMs && <p>{t`No baseline is available on this profile.`}</p>}
        {beforeMs && <div className="rounded-lg bg-muted p-3 tabular-nums">
          <p>{t`BF16 matrix multiplication · lower is better`}</p>
          <p>{t`Before`} · {format.format(beforeMs)} ms</p>
          {afterMs && <p>{t`After`} · {format.format(afterMs)} ms</p>}
        </div>}
        {busy ? <p role="status">{t`Checking GPU…`}</p> : status.error && <p role="alert" className="text-destructive">
          {status.error === "measurement" ? t`Measurement failed. Pause GPU tasks and check system Python, PyTorch and CUDA. No boot change was requested.`
            : t`Could not confirm the change. Close and reopen to check the current state.`}
        </p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={() => dialog.current?.close()}>{t`Close`}</Button>
          {state === "available" && <Button disabled={busy} onClick={() => void run("enable")}>{t`Test and enable`}</Button>}
          {state !== "available" && state !== "disabling" && <Button variant="outline" disabled={busy} onClick={() => void run("disable")}>
            {state === "pending" ? t`Cancel activation` : t`Undo boot change`}
          </Button>}
          {state === "active" && beforeMs && <Button disabled={busy} onClick={() => void run("measure")}>{t`Measure GPU`}</Button>}
        </div>
      </div>
    </dialog>
  </>;
}
