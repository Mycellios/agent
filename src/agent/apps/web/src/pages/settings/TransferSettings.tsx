import { useLingui } from "@lingui/react/macro";
import type { TransferPreviewOutput, TransferSummary } from "@mycellios/contracts";
import { TRANSFER_PASSPHRASE_MIN_LENGTH } from "@mycellios/contracts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Checkbox,
  Input,
  NativeSelect,
  NativeSelectOption,
} from "@mycellios/ui-web";
import { Download, FileUp, Upload } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";
import { useSpaceRpc } from "../../lib/space-rpc";

type Bot = { id: string; name: string };
type Credential = { name: string; origin: string };

export function transferErrorReason(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("data" in error)) return undefined;
  const data = (error as { data?: unknown }).data;
  return data && typeof data === "object" && "reason" in data && typeof data.reason === "string"
    ? data.reason
    : undefined;
}

/** Saves text as a file through a temporary object URL. */
function saveFile(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function TransferSettingsPanel() {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const [bots, setBots] = useState<Bot[] | null>(null);
  const [scope, setScope] = useState<"space" | "mico">("space");
  const [botId, setBotId] = useState("");
  const [includeConversations, setIncludeConversations] = useState(true);
  const [credentials, setCredentials] = useState<Credential[]>([]);
  const [chosenSecrets, setChosenSecrets] = useState<Set<string>>(new Set());
  const [exportPassphrase, setExportPassphrase] = useState("");
  const [exportRepeat, setExportRepeat] = useState("");
  const [exportState, setExportState] = useState<{
    busy: boolean;
    error: string | null;
    done: TransferSummary | null;
  }>({ busy: false, error: null, done: null });

  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [importPassphrase, setImportPassphrase] = useState("");
  const [preview, setPreview] = useState<TransferPreviewOutput | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [importState, setImportState] = useState<{
    busy: "preview" | "import" | null;
    error: string | null;
    done: string | null;
  }>({ busy: null, error: null, done: null });

  useEffect(() => {
    const abort = new AbortController();
    void rpc.bots
      .list(undefined, { signal: abort.signal })
      .then((rows) => {
        if (abort.signal.aborted) return;
        setBots(rows.map((row) => ({ id: row.id, name: row.name })));
        setBotId((current) => current || rows[0]?.id || "");
      })
      .catch(() => {
        if (!abort.signal.aborted) setBots([]);
      });
    return () => abort.abort();
  }, [rpc]);

  // Credentials are offered one by one, and only for a single-Mico export.
  useEffect(() => {
    setCredentials([]);
    setChosenSecrets(new Set());
    if (scope !== "mico" || !botId) return;
    const abort = new AbortController();
    void rpc.botSecrets
      .list({ botId }, { signal: abort.signal })
      .then((rows) => {
        if (!abort.signal.aborted)
          setCredentials(rows.map((row) => ({ name: row.name, origin: row.origin })));
      })
      .catch(() => undefined);
    return () => abort.abort();
  }, [rpc, scope, botId]);

  function describe(error: unknown): string {
    switch (transferErrorReason(error)) {
      case "wrong_passphrase":
        return t`The passphrase does not open this file, or the file was changed.`;
      case "unreadable":
        return t`This is not a Mycellios transfer file, or it is damaged.`;
      case "unsupported_version":
        return t`This file comes from a newer Mycellios. Update this server first.`;
      case "too_large":
        return t`This transfer is too large.`;
      case "confirmation_mismatch":
        return t`The file changed after you reviewed it. Review it again.`;
      case "not_found":
        return t`That Mico or credential no longer exists.`;
      default:
        return t`Something went wrong. Try again.`;
    }
  }

  const passphraseShort = exportPassphrase.length < TRANSFER_PASSPHRASE_MIN_LENGTH;
  const passphraseMismatch = exportRepeat.length > 0 && exportRepeat !== exportPassphrase;

  async function runExport(event: FormEvent) {
    event.preventDefault();
    if (exportState.busy || passphraseShort || exportRepeat !== exportPassphrase) return;
    setExportState({ busy: true, error: null, done: null });
    try {
      const result = await rpc.transfer.export({
        scope,
        ...(scope === "mico" ? { botId } : {}),
        passphrase: exportPassphrase,
        includeConversations,
        includeSecrets: scope === "mico" ? [...chosenSecrets].map((name) => ({ botId, name })) : [],
      });
      if (!live.current) return;
      saveFile(result.fileName, result.envelope);
      setExportPassphrase("");
      setExportRepeat("");
      setExportState({ busy: false, error: null, done: result.summary });
    } catch (error) {
      if (live.current) setExportState({ busy: false, error: describe(error), done: null });
    }
  }

  async function chooseFile(selected: File | undefined) {
    setPreview(null);
    setImportState({ busy: null, error: null, done: null });
    if (!selected) {
      setFile(null);
      return;
    }
    setFile({ name: selected.name, text: await selected.text() });
  }

  async function runPreview(event: FormEvent) {
    event.preventDefault();
    if (!file || importState.busy) return;
    setImportState({ busy: "preview", error: null, done: null });
    try {
      const result = await rpc.transfer.preview({
        envelope: file.text,
        passphrase: importPassphrase,
      });
      if (!live.current) return;
      setPreview(result);
      setImportState({ busy: null, error: null, done: null });
    } catch (error) {
      if (live.current) setImportState({ busy: null, error: describe(error), done: null });
    }
  }

  async function runImport() {
    if (!file || !preview || importState.busy) return;
    setImportState({ busy: "import", error: null, done: null });
    try {
      const result = await rpc.transfer.import({
        envelope: file.text,
        passphrase: importPassphrase,
        confirmation: preview.confirmation,
      });
      if (!live.current) return;
      const fresh = result.imported.filter((item) => !item.replayed).length;
      const skipped = result.secretsSkipped.length;
      setConfirming(false);
      setPreview(null);
      setImportPassphrase("");
      setImportState({
        busy: null,
        error: null,
        done:
          (fresh ? t`Imported ${fresh} Micos.` : t`Everything in this file was already here.`) +
          (skipped
            ? ` ${t`${skipped} credentials could not be saved; add them again in each Mico.`}`
            : ""),
      });
    } catch (error) {
      if (live.current) {
        setConfirming(false);
        setImportState({ busy: null, error: describe(error), done: null });
      }
    }
  }

  const summaryLine = (summary: TransferSummary) =>
    t`${summary.micos.length} Micos, ${summary.conversations} conversations, ${summary.messages} messages, ${summary.memoryNotes} memory notes, ${summary.skills} skills, ${summary.artifacts} file records, ${summary.secrets} credentials`;

  return (
    <div className="rk-general-settings space-y-6" data-testid="transfer-settings">
      <p className="px-1 text-sm text-muted-foreground">
        {t`Move your Micos to another Mycellios server, such as your own self-hosted one. The file is encrypted with a passphrase you choose. Files, tool results and connections stay on this server; credentials travel only if you pick them.`}
      </p>

      <SettingsGroup title={t`Export`}>
        <form className="divide-y divide-border" onSubmit={(event) => void runExport(event)}>
          <SettingsRow
            label={t`What to export`}
            control={
              <NativeSelect
                value={scope}
                onChange={(event) => setScope(event.target.value as "space" | "mico")}
                aria-label={t`What to export`}
              >
                <NativeSelectOption value="space">{t`All my Micos here`}</NativeSelectOption>
                <NativeSelectOption value="mico">{t`One Mico`}</NativeSelectOption>
              </NativeSelect>
            }
          />
          {scope === "mico" ? (
            <SettingsRow
              label={t`Mico`}
              control={
                <NativeSelect
                  value={botId}
                  onChange={(event) => setBotId(event.target.value)}
                  aria-label={t`Mico`}
                  disabled={!bots?.length}
                >
                  {(bots ?? []).map((bot) => (
                    <NativeSelectOption key={bot.id} value={bot.id}>
                      {bot.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              }
            />
          ) : null}
          <SettingsRow
            layout="inline"
            label={t`Include conversations`}
            description={t`The text of each chat and side conversation. Tool steps are left out.`}
            control={
              <Checkbox
                checked={includeConversations}
                onCheckedChange={(value) => setIncludeConversations(value === true)}
                aria-label={t`Include conversations`}
              />
            }
          />
          {scope === "mico" && credentials.length ? (
            <SettingsRow
              label={t`Credentials to include`}
              description={t`None are included unless you choose them. Anyone with the file and its passphrase can read them.`}
            >
              <ul className="space-y-2">
                {credentials.map((credential) => (
                  <li key={credential.name} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={chosenSecrets.has(credential.name)}
                      aria-label={t`Include ${credential.name}`}
                      onCheckedChange={(value) =>
                        setChosenSecrets((current) => {
                          const next = new Set(current);
                          if (value === true) next.add(credential.name);
                          else next.delete(credential.name);
                          return next;
                        })
                      }
                    />
                    <span className="break-all">
                      {credential.name}
                      {credential.origin ? ` · ${credential.origin}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            </SettingsRow>
          ) : null}
          <div className="space-y-3 py-4">
            <div className="grid gap-2 sm:grid-cols-2">
              <Input
                type="password"
                autoComplete="new-password"
                value={exportPassphrase}
                onChange={(event) => setExportPassphrase(event.target.value)}
                aria-label={t`Passphrase`}
                placeholder={t`Passphrase (at least ${TRANSFER_PASSPHRASE_MIN_LENGTH} characters)`}
              />
              <Input
                type="password"
                autoComplete="new-password"
                value={exportRepeat}
                onChange={(event) => setExportRepeat(event.target.value)}
                aria-label={t`Repeat passphrase`}
                placeholder={t`Repeat passphrase`}
                aria-invalid={passphraseMismatch || undefined}
              />
            </div>
            {passphraseMismatch ? (
              <p className="text-sm text-destructive">{t`The passphrases do not match.`}</p>
            ) : null}
            <p className="text-xs text-muted-foreground">{t`Keep the passphrase safe. Without it, nobody (not even Mycellios) can open the file.`}</p>
            <Button
              type="submit"
              size="sm"
              disabled={
                exportState.busy ||
                passphraseShort ||
                exportRepeat !== exportPassphrase ||
                (scope === "mico" && !botId)
              }
            >
              <Download aria-hidden size={14} />
              {exportState.busy ? t`Exporting…` : t`Export file`}
            </Button>
            {exportState.error ? (
              <p role="alert" className="text-sm text-destructive">
                {exportState.error}
              </p>
            ) : null}
            {exportState.done ? (
              <p
                role="status"
                className="text-sm text-muted-foreground"
              >{t`Saved: ${summaryLine(exportState.done)}.`}</p>
            ) : null}
          </div>
        </form>
      </SettingsGroup>

      <SettingsGroup title={t`Import`}>
        <form className="space-y-3 py-4" onSubmit={(event) => void runPreview(event)}>
          <div className="flex min-w-0 items-center gap-3">
            <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={() => fileInput.current?.click()}>
              <FileUp aria-hidden size={14} />
              {t`Choose file`}
            </Button>
            <span className="min-w-0 truncate text-sm text-muted-foreground" title={file?.name}>
              {file?.name ?? t`No file chosen`}
            </span>
            <input
              ref={fileInput}
              type="file"
              tabIndex={-1}
              accept=".mycellios-transfer,application/json"
              aria-label={t`Transfer file`}
              className="hidden"
              onChange={(event) => void chooseFile(event.target.files?.[0])}
            />
          </div>
          <Input
            type="password"
            autoComplete="off"
            value={importPassphrase}
            onChange={(event) => {
              setImportPassphrase(event.target.value);
              setPreview(null);
            }}
            aria-label={t`File passphrase`}
            placeholder={t`File passphrase`}
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={
              !file ||
              importPassphrase.length < TRANSFER_PASSPHRASE_MIN_LENGTH ||
              importState.busy !== null
            }
          >
            {importState.busy === "preview" ? t`Opening…` : t`Review file`}
          </Button>
        </form>
        {preview ? (
          <section
            role="status"
            className="space-y-2 border-t border-border py-4 text-sm"
            aria-label={t`Transfer contents`}
          >
            <p className="font-medium">{t`From ${preview.source.server || "another server"} (${preview.source.spaceName}), exported ${preview.source.exportedAt.slice(0, 10)}`}</p>
            <p>{summaryLine(preview.summary)}</p>
            {preview.summary.micos.length ? (
              <p>{preview.summary.micos.map((mico) => mico.name).join(", ")}</p>
            ) : null}
            {preview.alreadyImported.length ? (
              <p>{t`${preview.alreadyImported.length} of these Micos were already imported from this file and will not be duplicated.`}</p>
            ) : null}
            {preview.renamedSkills.length ? (
              <p>{t`Skills renamed to avoid a clash: ${preview.renamedSkills.map((item) => `${item.from} → ${item.to}`).join(", ")}`}</p>
            ) : null}
            {preview.modelsToChoose.length ? (
              <p>{t`${preview.modelsToChoose.length} Micos use a model this server cannot use; they start on the default model.`}</p>
            ) : null}
            <p className="text-muted-foreground">{t`New Micos are created; nothing here is overwritten. Everything is encrypted with the key for this destination.`}</p>
            <Button
              type="button"
              size="sm"
              onClick={() => setConfirming(true)}
              disabled={importState.busy !== null}
            >
              <Upload aria-hidden size={14} />
              {t`Import here`}
            </Button>
          </section>
        ) : null}
        {importState.error ? (
          <p role="alert" className="pb-4 text-sm text-destructive">
            {importState.error}
          </p>
        ) : null}
        {importState.done ? (
          <p role="status" className="pb-4 text-sm text-muted-foreground">
            {importState.done}
          </p>
        ) : null}
      </SettingsGroup>

      <AlertDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open && importState.busy !== "import") setConfirming(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t`Import ${preview?.summary.micos.length ?? 0} Micos?`}</AlertDialogTitle>
            <AlertDialogDescription>{t`They are added here with their conversations, memory and skills. You can delete them afterwards like any other Mico.`}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              disabled={importState.busy === "import"}
            >{t`Cancel`}</AlertDialogCancel>
            <AlertDialogAction
              disabled={importState.busy === "import"}
              onClick={(event) => {
                event.preventDefault();
                void runImport();
              }}
            >
              {importState.busy === "import" ? t`Importing…` : t`Import`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
