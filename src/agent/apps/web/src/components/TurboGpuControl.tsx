import { useLingui } from "@lingui/react/macro";
import type { MycelliosDesktop, TurboGpuStatus } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { useEffect, useRef, useState } from "react";

type Bridge = NonNullable<MycelliosDesktop["turboGpu"]>;

export function TurboGpuControl({ bridge }: { bridge: Bridge }) {
  const { t, i18n } = useLingui();
  const dialog = useRef<HTMLDialogElement>(null);
  const [status, setStatus] = useState<TurboGpuStatus>();
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [operation, setOperation] = useState<keyof Bridge>();
  const busy = operation !== undefined;
  useEffect(() => {
    let live = true;
    void bridge.status().then(value => { if (live) setStatus(value); }, () => {});
    return () => { live = false; };
  }, [bridge]);

  async function run(action: keyof Bridge) {
    setOperation(action);
    try {
      const next = await bridge[action]();
      if (next.error && next.state === "unsupported") throw new Error();
      setNeedsRefresh(false);
      setStatus(next);
    } catch {
      setNeedsRefresh(true);
      setStatus(previous => previous && { ...previous, error: "change" });
    } finally { setOperation(undefined); }
  }

  if (!status || status.state === "unsupported") return null;
  const { state, beforeMs, afterMs } = status;
  const install = state === "installable";
  const canEnable = install || state === "available";
  const labels = {
    installable: t`Installation available`,
    available: t`View requirements`,
    pending: t`Restart pending`,
    active: t`Module verified`,
    failed: t`Verification failed`,
    disabling: t`Restart to disable`,
  };
  const format = new Intl.NumberFormat(i18n.locale, { maximumSignificantDigits: 4 });
  return <>
    <Button variant="ghost" className="h-auto w-full justify-start px-2.5 py-1 text-xs"
      onClick={() => { dialog.current?.showModal(); if (!busy) void run("status"); }}>
      Turbo GPU · {labels[state]}
    </Button>
    <dialog ref={dialog} aria-label="Turbo GPU" className="m-auto w-[min(26rem,90vw)] rounded-xl bg-card p-5 text-start text-sm text-foreground shadow-lg backdrop:bg-black/40">
      <div className="grid gap-3">
        <h2 className="text-base font-semibold">Turbo GPU · {labels[state]}</h2>
        {canEnable && <>
          <p>{install ? t`Requires Debian or Ubuntu, one RTX 3090, GRUB and Secure Boot off. Pause GPU work before testing.`
            : t`Requires Debian or Ubuntu, one RTX 3090, GRUB, Secure Boot off and GPU Unlock 2.0.0. Pause GPU work before testing.`}</p>
          <p>{t`Desktop reuses compatible PyTorch with CUDA. If needed, it automatically downloads about 4 GB from PyPI and installs it for your user account only. This requires 15 GB of free space.`}</p>
          {install && <p>{t`With your permission, Desktop downloads about 370 MB from GitHub (Zagitta GPU Unlock 2.0.0) and NVIDIA, installs build dependencies from your distribution, builds the kernel module with DKMS and updates GRUB. You restart manually. Undoing the boot change leaves packages installed.`}</p>}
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
        {busy ? <p role="status">{operation === "enable" ? t`Preparing PyTorch with CUDA and testing the GPU… Downloads and installation may take a while. Keep Desktop open.` : t`Checking GPU…`}</p> : status.error && <p role="alert" className="text-destructive">
          {status.error === "preparation" ? t`Could not prepare PyTorch with CUDA. Check your connection and make sure you have 15 GB free, then try again. Boot settings are unchanged.`
            : status.error === "measurement" ? t`Measurement failed. Pause GPU tasks and check the NVIDIA driver before retrying. No boot change was requested.`
            : install && !needsRefresh ? t`Installation did not finish. Check your connection and administrator permissions, then try again.`
            : t`Could not confirm the change. Close and reopen to check the current state.`}
        </p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={() => dialog.current?.close()}>{t`Close`}</Button>
          {canEnable && <Button disabled={busy || needsRefresh} onClick={() => void run("enable")}>{install ? t`Install and enable` : t`Test and enable`}</Button>}
          {!canEnable && state !== "disabling" && <Button variant="outline" disabled={busy || needsRefresh} onClick={() => void run("disable")}>
            {state === "pending" ? t`Cancel activation` : t`Undo boot change`}
          </Button>}
          {state === "active" && beforeMs && <Button disabled={busy || needsRefresh} onClick={() => void run("measure")}>{t`Measure GPU`}</Button>}
        </div>
      </div>
    </dialog>
  </>;
}
