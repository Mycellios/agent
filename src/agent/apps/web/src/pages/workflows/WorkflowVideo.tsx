import { useLingui } from "@lingui/react/macro";
import type { MediaApprovalModel, WorkflowNode, WorkflowVideoApproval } from "@mycellios/contracts";
import { Button, NativeSelect, NativeSelectOption } from "@mycellios/ui-web";
import { useEffect, useState } from "react";
import type { RpcClient } from "../../lib/rpc";

export function WorkflowVideoOptions({ client, value, disabled, onChange }: {
  client: RpcClient;
  value: WorkflowNode["video"];
  disabled: boolean;
  onChange: (value: WorkflowNode["video"]) => void;
}) {
  const { t } = useLingui();
  const [models, setModels] = useState<MediaApprovalModel[]>();
  useEffect(() => {
    let active = true;
    void client.workflows.videoModels().then(
      rows => { if (active) setModels(rows); },
      () => { if (active) setModels([]); },
    );
    return () => { active = false; };
  }, [client]);
  const selected = models?.find(model => model.id === value?.model);
  return (
    <>
      <label className="grid gap-2">
        {t({ id: "workflow.video.model", message: "Video model" })}
        <NativeSelect value={value?.model ?? ""} disabled={disabled || !models?.length} onChange={event => {
          const model = models?.find(row => row.id === event.currentTarget.value);
          onChange(model?.durations[0] ? { model: model.id, duration: model.durations[0] } : undefined);
        }}>
          <NativeSelectOption value="">{t({ id: "workflow.video.choose", message: "Choose a video model" })}</NativeSelectOption>
          {value && !selected ? <NativeSelectOption value={value.model}>{value.model}</NativeSelectOption> : null}
          {models?.map(model => <NativeSelectOption key={model.id} value={model.id}>{model.name}</NativeSelectOption>)}
        </NativeSelect>
      </label>
      {selected && value ? (
        <label className="grid gap-2">
          {t({ id: "workflow.video.duration", message: "Duration in seconds" })}
          <NativeSelect value={value.duration} disabled={disabled} onChange={event =>
            onChange({ model: selected.id, duration: Number(event.currentTarget.value) })}>
            {!selected.durations.includes(value.duration) ? (
              <NativeSelectOption value={value.duration} disabled>{value.duration}</NativeSelectOption>
            ) : null}
            {selected.durations.map(seconds => <NativeSelectOption key={seconds} value={seconds}>{seconds}</NativeSelectOption>)}
          </NativeSelect>
        </label>
      ) : null}
      <p className="text-xs text-muted-foreground" role="status">
        {models === undefined
          ? t({ id: "workflow.video.loadingModels", message: "Loading video models…" })
          : models.length === 0 || value && !selected
            ? t({ id: "workflow.video.modelsUnavailable", message: "Video model unavailable." })
            : t({ id: "workflow.video.priceHint", message: "Review the live price when this step runs, before generating." })}
      </p>
    </>
  );
}

export function WorkflowVideoApprovalCard({ client, executionId, stepId, video, busy, onDecision }: {
  client: RpcClient;
  executionId: string;
  stepId: string;
  video: NonNullable<WorkflowNode["video"]> & { approvalId: string; prompt: string };
  busy: boolean;
  onDecision: (decision: "approved" | "rejected", choice: WorkflowVideoApproval) => void;
}) {
  const { t, i18n } = useLingui();
  const { approvalId, model, duration, prompt } = video;
  const [quote, setQuote] = useState<Awaited<ReturnType<RpcClient["workflows"]["videoQuote"]>> | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void client.workflows.videoQuote({ executionId, stepId, approvalId }).then(
      result => { if (active) setQuote(result.approvalId === approvalId ? result : null); },
      () => { if (active) setQuote(null); },
    );
    return () => { active = false; };
  }, [client, executionId, stepId, approvalId, attempt]);
  useEffect(() => {
    if (!quote) return;
    const timer = setTimeout(() => setQuote(null), Math.max(0, quote.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [quote]);

  const maximum = quote?.maximumMicrounits;
  const available = quote?.availableMicrounits;
  const canGenerate = maximum !== undefined && (maximum === 0 || available != null && available >= maximum);
  const format = (amount: number) => new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: 6 }).format(amount / 1_000_000);
  const price = maximum === undefined ? "" : format(maximum);
  return (
    <section aria-label={t({ id: "workflow.video.approval", message: "Video generation" })} className="border-b border-border px-4 py-3">
      <h2 className="text-sm font-medium">{t({ id: "workflow.video.approval", message: "Video generation" })}</h2>
      <p className="mt-1 break-words text-xs text-muted-foreground">{model} · {duration} s</p>
      <p className="rk-scroll mt-2 max-h-28 overflow-auto whitespace-pre-wrap break-words text-sm">{prompt}</p>
      <p className="mt-2 text-xs" role="status">
        {quote === undefined ? t({ id: "workflow.video.checking", message: "Checking price…" })
          : quote === null ? t({ id: "workflow.video.unavailable", message: "The video price is unavailable." })
            : i18n._({ id: "workflow.video.price", message: "Maximum price: {price} Credits", values: { price } })}
      </p>
      {quote && !canGenerate ? (
        <p className="mt-1 text-xs text-destructive" role="status">
          {available == null
            ? t({ id: "workflow.video.balanceUnavailable", message: "Your Credit balance is unavailable." })
            : t({ id: "workflow.video.notEnough", message: "You do not have enough Credits for this video." })}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" disabled={busy || !canGenerate} onClick={() => {
          if (quote && quote.expiresAt > Date.now())
            onDecision("approved", { approvalId, quoteId: quote.quoteId, maximumMicrounits: maximum });
        }}>
          {t({ id: "workflow.video.generate", message: "Generate video" })}
        </Button>
        {quote !== undefined ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => {
            setQuote(undefined);
            setAttempt(current => current + 1);
          }}>{t({ id: "workflow.video.refresh", message: "Refresh price" })}</Button>
        ) : null}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => onDecision("rejected", { approvalId })}>
          {t`Cancel`}
        </Button>
      </div>
    </section>
  );
}
