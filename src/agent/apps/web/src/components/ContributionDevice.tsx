import { useLingui } from "@lingui/react/macro";

/** A small line showing what does the work while contributing: the GPU (preferred) or the CPU. */
export function ContributionDevice({ kind, name }: { kind: "gpu" | "cpu"; name?: string | null }) {
  const { t } = useLingui();
  const label = kind === "gpu" ? "GPU" : "CPU";
  const detail = kind === "gpu" ? name?.trim() || t`Graphics card` : t`Processor (no compatible GPU)`;
  return (
    <p className="rk-wallet-device" data-kind={kind} title={kind === "gpu" ? t`Working on your graphics card` : t`No compatible graphics card found, working on the processor`}>
      <span className="rk-wallet-device-dot" aria-hidden />
      <span className="rk-wallet-device-kind">{label}</span>
      <span className="rk-wallet-device-name">{detail}</span>
    </p>
  );
}
