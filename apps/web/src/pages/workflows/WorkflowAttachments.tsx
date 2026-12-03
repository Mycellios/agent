import { useLingui } from "@lingui/react/macro";
import { ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_COUNT } from "@mycellios/contracts";
import { inferAttachmentMimeType } from "@mycellios/core";
import { Button, NativeSelect, NativeSelectOption } from "@mycellios/ui-web";
import { useEffect, useRef, useState } from "react";
import { attachmentPickerAccept } from "../../lib/attachment-picker-accept";
import { readFileAsBase64 } from "../../lib/pending-attachments";
import { prepareImage } from "../../lib/prepare-image";
import type { RpcClient } from "../../lib/rpc";
import { errorText } from "../../lib/user-error";

type Option = { id: string; name: string };
const none: string[] = [];

export function WorkflowAttachments({ client, botId, attachmentIds, disabled, onChange }: {
  client: RpcClient;
  botId?: string;
  attachmentIds?: string[];
  disabled: boolean;
  onChange: (ids: string[]) => void;
}) {
  const { t } = useLingui();
  const ids = attachmentIds ?? none;
  const [options, setOptions] = useState<Option[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [choice, setChoice] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef({ ids, onChange, disabled });
  latest.current = { ids, onChange, disabled };
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    let live = true;
    void client.workflows.attachmentOptions({ selected: ids }).then(
      rows => { if (live) setOptions(rows); },
      cause => { if (live) setError(errorText(cause)); },
    );
    return () => { live = false; };
  }, [client, ids]);

  const maxed = ids.length >= ATTACHMENT_MAX_COUNT;
  const names = new Map(options.map(file => [file.id, file.name]));
  async function upload(file: File) {
    if (!botId || disabled || busy || maxed) return;
    setError("");
    setBusy(true);
    try {
      const prepared = await prepareImage(file);
      const mimeType = inferAttachmentMimeType(prepared.name, prepared.type);
      if (!mimeType) throw new Error(t`Unsupported file type`);
      if (!prepared.size || prepared.size > ATTACHMENT_MAX_BYTES)
        throw new Error(t`Choose a file up to 10 MiB.`);
      const contentBase64 = await readFileAsBase64(prepared);
      if (!mounted.current || latest.current.disabled) return;
      const artifact = await client.artifacts.create({ botId, name: file.name, mimeType, contentBase64 });
      if (!mounted.current) return;
      setOptions(rows => [artifact, ...rows.filter(row => row.id !== artifact.id)]);
      if (!latest.current.disabled) latest.current.onChange([...latest.current.ids, artifact.id]);
    } catch (cause) {
      if (mounted.current) setError(errorText(cause));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return (
    <fieldset className="grid gap-2" disabled={disabled || busy}>
      <legend className="mb-2">{t`Attachments`}</legend>
      {ids.length ? <ul className="grid gap-1">
        {ids.map(id => (
          <li key={id} className="flex items-center justify-between gap-2">
            <span className="truncate">{names.get(id) ?? t`Attached file`}</span>
            <Button size="sm" variant="ghost" onClick={() => onChange(ids.filter(value => value !== id))}>{t`Remove`}</Button>
          </li>
        ))}
      </ul> : null}
      <label className="grid gap-2">
        {t`Choose from Library`}
        <NativeSelect value={choice} disabled={maxed} onChange={event => setChoice(event.target.value)}>
          <NativeSelectOption value="">{t`Choose a file`}</NativeSelectOption>
          {options.filter(file => !ids.includes(file.id)).map(file =>
            <NativeSelectOption key={file.id} value={file.id}>{file.name}</NativeSelectOption>,
          )}
        </NativeSelect>
      </label>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" disabled={!choice || !names.has(choice) || ids.includes(choice) || maxed} onClick={() => {
          onChange([...ids, choice]);
          setChoice("");
        }}>{t`Attach`}</Button>
        {botId ? <Button variant="outline" size="sm" disabled={maxed} onClick={() => input.current?.click()}>
          {t`Upload to Library`}
        </Button> : null}
      </div>
      <input ref={input} type="file" hidden accept={attachmentPickerAccept(navigator.userAgent)} onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) void upload(file);
      }} />
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </fieldset>
  );
}
