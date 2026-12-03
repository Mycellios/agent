import { useLingui } from "@lingui/react/macro";
import type { WorkflowOutputDestination as Destination, WorkflowOutputDestinationOption } from "@mycellios/contracts";
import { Button, NativeSelect, NativeSelectOption } from "@mycellios/ui-web";
import { useEffect, useState } from "react";
import type { RpcClient } from "../../lib/rpc";

const optionKey = ({ kind, id }: Destination) => `${kind}:${id}`;

export function WorkflowOutputDestination({
  client, value, needsDestination, disabled, onChange,
}: {
  client: RpcClient;
  value?: Destination | undefined;
  needsDestination?: boolean | undefined;
  disabled: boolean;
  onChange: (destination: Destination | undefined) => void;
}) {
  const { t } = useLingui();
  const [result, setResult] = useState<{
    client: RpcClient;
    options?: WorkflowOutputDestinationOption[];
    failed?: true;
  }>();
  const options = result?.client === client ? result.options : undefined;
  const failed = result?.client === client && result.failed;
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    client.workflows.outputDestinations().then(
      options => { if (current) setResult({ client, options }); },
      () => { if (current) setResult({ client, failed: true }); },
    );
    return () => { current = false; };
  }, [client, attempt]);

  const selected = value ? optionKey(value) : "";
  return (
    <div className="grid gap-2">
      <label className="grid gap-2">
        {t`Send result to`}
        <NativeSelect
          className="rk-workflow-input"
          disabled={disabled}
          value={selected}
          onChange={event => {
            const option = options?.find(item => optionKey(item) === event.currentTarget.value);
            onChange(option ? { kind: option.kind, id: option.id } : undefined);
          }}
        >
          <NativeSelectOption value="" disabled={needsDestination}>
            {needsDestination ? t`Choose a messaging destination` : t`Workflow default`}
          </NativeSelectOption>
          {value && !options?.some(option => optionKey(option) === selected) ? (
            <NativeSelectOption value={selected} disabled>
              {options ? t`Destination unavailable` : t`Saved destination`}
            </NativeSelectOption>
          ) : null}
          {options?.map(option => {
            const provider = option.provider === "slack" ? "Slack" : "Telegram";
            const chat = option.label;
            const label = option.kind === "direct" ? t`Direct chat (${chat})` : chat;
            return <NativeSelectOption key={optionKey(option)} value={optionKey(option)}>{provider} · {label}</NativeSelectOption>;
          })}
        </NativeSelect>
      </label>
      {failed ? (
        <div role="alert" className="flex items-center gap-2 text-xs">
          {t`Could not load messaging destinations.`}
          <Button size="xs" variant="ghost" onClick={() => { setResult(undefined); setAttempt(count => count + 1); }}>{t`Retry`}</Button>
        </div>
      ) : options === undefined ? (
        <p role="status" className="text-xs text-muted-foreground">{t`Loading messaging destinations…`}</p>
      ) : options.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t`Link a Telegram chat or approve a Slack or Telegram group in this Space.`}</p>
      ) : null}
      <p className="text-xs text-muted-foreground">{t`By default, Slack mentions get a reply in the same thread. Other triggers keep the result in the workflow.`}</p>
    </div>
  );
}
