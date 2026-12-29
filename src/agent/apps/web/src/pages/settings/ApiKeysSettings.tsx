import { useLingui } from "@lingui/react/macro";
import type {
  MicoApiKeyCreateInput,
  MicoApiKeyList,
  MicoApiKeyPermission,
  MicoApiKeyView,
  MycelliosApiKey,
} from "@mycellios/contracts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  Button,
  Input,
} from "@mycellios/ui-web";
import { KeyRound, Pause, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CopyButton } from "../../components/CopyButton";
import { LoadingSkeleton } from "../../components/LoadingSkeleton";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";
import { downloadArtifactBytes } from "../../lib/artifact-open";
import { createSpaceRpc } from "../../lib/rpc";
import { useSpaceRpc } from "../../lib/space-rpc";
import { errorText } from "../../lib/user-error";
import { ApiKeyCreateForm } from "./ApiKeyCreateForm";

type Created = { id: string; name: string; secret: string; micos?: Array<{ id: string; name: string }> };

function fullMico(error: unknown) {
  if (errorCode(error) !== "CONFLICT" || !error || typeof error !== "object" || !("data" in error)) return null;
  const data = error.data;
  if (!data || typeof data !== "object" || !("micoName" in data) || !("micoId" in data)) return null;
  return typeof data.micoName === "string" && typeof data.micoId === "string"
    ? `${data.micoName} (${data.micoId})` : null;
}
type Row =
  | { origin: "account"; id: string; createdAt: string; key: MycelliosApiKey }
  | { origin: "mico"; id: string; createdAt: string; key: MicoApiKeyView };

function errorCode(error: unknown): string | undefined {
  return error && typeof error === "object" && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

// Only a rejected Space read uses this sentinel. An empty response is a successful read.
const MICO_KEYS_UNAVAILABLE: MicoApiKeyList = { available: [], keys: [] };

/** Settings → API keys: one list and one create flow for every key (specs/scoped-api-keys). */
export function ApiKeysSettingsPanel({
  accountId,
  bots = [],
  onFormStateChange,
}: {
  accountId?: string;
  bots?: ReadonlyArray<{ id: string; name: string }>;
  onFormStateChange?: (state: { busy: boolean; dirty: boolean; oneTimeKey: boolean }) => void;
}) {
  const { t, i18n } = useLingui();
  const rpc = useSpaceRpc();
  const [accountRpc] = useState(() => createSpaceRpc(null));
  const [accountWideAvailable, setAccountWideAvailable] = useState(false);
  const [keys, setKeys] = useState<MycelliosApiKey[] | null>(null);
  const [micoKeys, setMicoKeys] = useState<MicoApiKeyList | null>(null);
  const [apiBaseUrl, setApiBaseUrl] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<"create" | "revoke" | "pause" | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [revoking, setRevoking] = useState<Row | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const secretInput = useRef<HTMLInputElement>(null);
  const oneTimeKey = created !== null;
  useEffect(() => {
    onFormStateChange?.({ busy: busy !== null, dirty, oneTimeKey });
  }, [busy, dirty, oneTimeKey, onFormStateChange]);
  useEffect(() => () => onFormStateChange?.({ busy: false, dirty: false, oneTimeKey: false }), [onFormStateChange]);
  useEffect(() => {
    if (created) secretInput.current?.focus();
  }, [created]);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  function describe(error: unknown, action: "load" | "create" | "revoke"): string {
    switch (errorCode(error)) {
      case "UNAUTHORIZED": return t`Your Mycellios session expired. Sign in again to manage API keys.`;
      case "PRECONDITION_FAILED": return t`API keys are available when you sign in with your Mycellios account.`;
      case "CONFLICT": return t`You have reached the limit of active keys. Revoke one before creating another.`;
      case "FORBIDDEN": return action === "revoke"
        ? t`Mycellios Agent uses this key for your Credits, so it cannot be revoked here.`
        : t`This account cannot manage API keys.`;
      case "TOO_MANY_REQUESTS": return t`Too many requests. Wait a moment and try again.`;
      default: return action === "load"
        ? t`Could not load your API keys. Try again.`
        : action === "create" ? t`Could not create the key. Try again.` : t`Could not revoke the key. Try again.`;
    }
  }

  useEffect(() => {
    setKeys(null); setLoadError(null); setMicoKeys(null);
    const abort = new AbortController();
    void rpc.micoApiKeys.list(undefined, { signal: abort.signal })
      .then((result) => { if (!abort.signal.aborted) setMicoKeys(result); })
      .catch(() => { if (!abort.signal.aborted) setMicoKeys(MICO_KEYS_UNAVAILABLE); });
    if (!accountId) {
      setLoadError(t`API keys are available when you sign in with your Mycellios account.`);
      setKeys([]);
    } else {
      void accountRpc.mycelliosApiKeys.list({ expectedUserId: accountId }, { signal: abort.signal })
        .then((result) => { if (abort.signal.aborted) return; setAccountWideAvailable(result.accountWideAvailable === true); setKeys(result.keys); setApiBaseUrl(result.apiBaseUrl); })
        .catch((error: unknown) => {
          if (abort.signal.aborted) return;
          setLoadError(describe(error, "load"));
          setKeys([]);
        });
    }
    return () => abort.abort();
    // `describe` reads only translated copy; the lists follow account and retries.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, accountRpc, rpc, attempt]);

  async function createAccountKey(name: string, allMicos: boolean): Promise<boolean> {
    if (!accountId || busy) return false;
    setBusy("create"); setActionError(null); setCreated(null); setNotice(null);
    try {
      const result = await accountRpc.mycelliosApiKeys.create({ expectedUserId: accountId, name, ...(allMicos ? { accountWide: true } : {}) });
      if (!live.current) return false;
      setCreated({ id: result.key.id, name: result.key.name, secret: result.secret, micos: result.micos });
      setKeys((current) => [result.key, ...(current ?? []).filter((key) => key.id !== result.key.id)]);
      return true;
    } catch (error) {
      const mico = allMicos && fullMico(error);
      if (live.current && mico) setActionError(t`${mico} already has 10 keys. Revoke one of its keys and try again.`);
      else if (live.current) setActionError(allMicos && errorCode(error) === "PRECONDITION_FAILED"
        ? t`This key requires both the messaging and routine APIs to be enabled.`
        : describe(error, "create"));
      return false;
    } finally {
      if (live.current) setBusy(null);
    }
  }

  async function createMicoKey(input: MicoApiKeyCreateInput): Promise<boolean> {
    if (busy) return false;
    setBusy("create"); setActionError(null); setCreated(null); setNotice(null);
    try {
      const result = await rpc.micoApiKeys.create(input);
      if (!live.current) return false;
      setCreated({ id: result.key.id, name: result.key.name, secret: result.secret });
      setMicoKeys((current) => ({
        available: current?.available ?? [],
        keys: [result.key, ...(current?.keys ?? []).filter((key) => key.id !== result.key.id)],
      }));
      return true;
    } catch (error) {
      if (live.current) setActionError(describe(error, "create"));
      return false;
    } finally {
      if (live.current) setBusy(null);
    }
  }

  async function revoke(row: Row) {
    if (busy || (row.origin === "account" && row.key.usedByAgent)) return;
    setBusy("revoke"); setActionError(null); setNotice(null);
    try {
      if (row.origin === "account") {
        if (!accountId) return;
        await accountRpc.mycelliosApiKeys.revoke({ expectedUserId: accountId, keyId: row.id });
        if (!live.current) return;
        setKeys((current) => (current ?? []).filter((entry) => entry.id !== row.id));
      } else {
        await rpc.micoApiKeys.revoke({ kind: row.key.kind, botId: row.key.botId, keyId: row.id });
        if (!live.current) return;
        setMicoKeys((current) => current && { ...current, keys: current.keys.filter((entry) => entry.id !== row.id) });
      }
      setCreated((current) => (current?.id === row.id ? null : current));
      setRevoking(null);
    } catch (error) {
      if (live.current) { setActionError(describe(error, "revoke")); setRevoking(null); }
    } finally {
      if (live.current) setBusy(null);
    }
  }

  async function pauseRoutines(row: Row) {
    if (busy || (row.origin === "account" && !accountId)) return;
    const { key } = row;
    setBusy("pause"); setActionError(null); setNotice(null);
    try {
      const result = row.origin === "account"
        ? await accountRpc.mycelliosApiKeys.pauseRoutines({ expectedUserId: accountId!, keyId: row.id })
        : await rpc.micoApiKeys.pauseRoutines({ kind: row.key.kind, botId: row.key.botId, keyId: row.id });
      if (live.current) setNotice(t`Paused ${result.paused} routines created by ${key.name}.`);
    } catch (error) {
      if (live.current) setActionError(errorText(error));
    } finally {
      if (live.current) setBusy(null);
    }
  }

  const pauseButton = (row: Row) => (row.key.routines ?? 0) > 0 ? (
    <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => void pauseRoutines(row)} aria-label={t`Pause routines of ${row.key.name}`}>
      <Pause aria-hidden size={14} />{t`Pause routines`}
    </Button>
  ) : null;

  const date = (value: string | null) => {
    if (!value) return null;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toLocaleDateString(i18n.locale, { dateStyle: "medium" });
  };
  const botName = (id: string) => bots.find((bot) => bot.id === id)?.name ?? t`A Mico`;
  const permissionLabel = (permission: MicoApiKeyPermission) =>
    permission === "micos.message" ? t`Message a Mico` : t`Manage routines`;
  const rows: Row[] = [
    ...(keys ?? []).filter((key) => !key.revokedAt)
      .map((key): Row => ({ origin: "account", id: key.id, createdAt: key.createdAt, key })),
    ...(micoKeys?.keys ?? []).map((key): Row => ({ origin: "mico", id: key.id, createdAt: key.createdAt, key })),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const micoLoadFailed = micoKeys === MICO_KEYS_UNAVAILABLE;
  const empty = !loadError && micoKeys !== null && !micoLoadFailed && rows.length === 0;
  const ready = keys !== null && (Boolean(accountId && !loadError) || micoKeys !== null);

  return (
    <div className="rk-general-settings space-y-6" data-testid="api-keys-settings">
      <p className="px-1 text-sm text-muted-foreground">
        {t`Keys let your own apps, scripts and agents reach Mycellios. Choose what each key may do when you create it; it cannot be widened later.`}
      </p>
      {loadError || micoLoadFailed ? (
        <div role="alert" className="space-y-2 px-1 text-sm text-destructive">
          <p>{loadError ?? t`Could not load your API keys. Try again.`}</p>
          {accountId || micoLoadFailed ? <Button variant="outline" size="sm" onClick={() => setAttempt((value) => value + 1)}>{t`Retry`}</Button> : null}
        </div>
      ) : null}
      {!ready ? (
        <LoadingSkeleton layout="settings" rows={3} label={t`Loading API keys…`} />
      ) : (
        <>
          {created ? (
            <section role="status" className="space-y-3 rounded-xl border border-border bg-muted p-4" aria-label={t`New key`}>
              <p className="text-sm font-medium">{t`Copy your new key now. You will not be able to see it again.`}</p>
              <Input ref={secretInput} readOnly value={created.secret} aria-label={t`New key for ${created.name}`} className="font-mono text-xs" onFocus={(event) => event.currentTarget.select()} />
              <div className="flex flex-wrap gap-2">
                <CopyButton value={created.secret} label={t`Copy key`} />
                <Button type="button" variant="ghost" size="sm" onClick={() => setCreated(null)}>{t`Done`}</Button>
              </div>
              {created.micos?.length ? (
                <details>
                  <summary className="cursor-pointer text-sm">{t`Mico IDs and Agent API URLs`}</summary>
                  <p className="my-2 text-sm">{t`Append /messages to send a message or /routines to list routines. Use the same key as a Bearer token.`}</p>
                  {created.micos.map(({ id, name }) => {
                    const url = `https://www.mycellios.com/agent/api/v1/micos/${encodeURIComponent(id)}`;
                    return (
                      <SettingsRow key={id} label={name}
                        description={<code className="break-all text-[13px]">{url}</code>}
                        control={<span className="inline-flex flex-wrap gap-2">
                          <CopyButton value={id} label={t`Copy ID`} />
                          <CopyButton value={url} label={t`Copy URL`} />
                        </span>}
                      />
                    );
                  })}
                </details>
              ) : null}
            </section>
          ) : null}
          {actionError ? <p role="alert" className="px-1 text-sm text-destructive">{actionError}</p> : null}
          {notice ? <p role="status" className="px-1 text-sm text-muted-foreground">{notice}</p> : null}
          {empty ? (
            <p className="px-1 text-sm text-muted-foreground">{t`You have no API keys yet.`}</p>
          ) : rows.length > 0 ? (
            <SettingsGroup title={t`Your keys`}>
              {rows.map((row) => {
                const createdOn = date(row.createdAt);
                const usedOn = date(row.key.lastUsedAt);
                if (row.origin === "account") {
                  const { key } = row;
                  return (
                    <SettingsRow
                      key={`account-${row.id}`}
                      label={<span className="inline-flex min-w-0 flex-wrap items-center gap-2"><KeyRound aria-hidden size={14} className="shrink-0 text-muted-foreground" /><span className="break-words">{key.name}</span><Badge variant="secondary">{key.accountWide ? t`Models and all my Micos` : key.allMicos ? t`Models and selected Micos` : t`Use models`}</Badge>{key.usedByAgent ? <Badge variant="secondary">{t`Used by Mycellios Agent`}</Badge> : null}</span>}
                      description={<>
                        <code className="text-[12px]">{key.prefix}…</code>
                        {" · "}{createdOn ? t`Created ${createdOn}` : t`Creation date unavailable`}
                        {" · "}{usedOn ? t`Last used ${usedOn}` : t`Never used`}
                        {key.allMicos || key.accountWide ? <span className="block">{t`Each Mico can have up to ten keys. Mico access expires 90 days after creation.`}</span> : null}
                        {key.routines !== undefined ? <span className="block">{t`Routines created: ${key.routines}. Revoking this key pauses them.`}</span> : null}
                        {key.usedByAgent ? <span className="block">{t`Mycellios Agent uses this key to pay for your Micos with Credits. It cannot be revoked here.`}</span> : null}
                      </>}
                      control={<span className="inline-flex flex-wrap justify-end gap-2">
                        {pauseButton(row)}
                        {key.usedByAgent ? null : (
                          <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => setRevoking(row)} aria-label={t`Revoke ${key.name}`}>
                            <Trash2 aria-hidden size={14} />{t`Revoke`}
                          </Button>
                        )}
                      </span>}
                    />
                  );
                }
                const { key } = row;
                const expiresOn = date(key.expiresAt);
                return (
                  <SettingsRow
                    key={`mico-${key.kind}-${row.id}`}
                    label={<span className="inline-flex min-w-0 flex-wrap items-center gap-2"><KeyRound aria-hidden size={14} className="shrink-0 text-muted-foreground" /><span className="break-words">{key.name}</span>{key.permissions.map((permission) => <Badge key={permission} variant="secondary">{permissionLabel(permission)}</Badge>)}</span>}
                    description={<>
                      <code className="text-[12px]">{key.hint}…</code>
                      {" · "}{botName(key.botId)}
                      {" · "}{createdOn ? t`Created ${createdOn}` : t`Creation date unavailable`}
                      {" · "}{usedOn ? t`Last used ${usedOn}` : t`Never used`}
                      {" · "}{expiresOn ? t`Expires ${expiresOn}` : t`Does not expire`}
                      {key.permissions.includes("micos.routines") ? <span className="block">{t`Routines created: ${key.routines}. Revoking this key pauses them.`}</span> : null}
                    </>}
                    control={<span className="inline-flex flex-wrap justify-end gap-2">
                      {key.permissions.includes("micos.routines") ? pauseButton(row) : null}
                      <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => setRevoking(row)} aria-label={t`Revoke ${key.name}`}>
                        <Trash2 aria-hidden size={14} />{t`Revoke`}
                      </Button>
                    </span>}
                  />
                );
              })}
            </SettingsGroup>
          ) : null}
          {apiBaseUrl ? (
            <SettingsGroup>
              <SettingsRow
                label={t`API base URL`}
                description={<code className="break-all text-[13px]">{apiBaseUrl}</code>}
                control={<CopyButton value={apiBaseUrl} label={t`Copy URL`} />}
              />
            </SettingsGroup>
          ) : null}
          <ApiKeyCreateForm
            onDirtyChange={setDirty}
            accountId={accountId && !loadError ? accountId : undefined}
            accountWideAvailable={accountWideAvailable}
            available={micoKeys?.available ?? []}
            bots={bots}
            busy={busy !== null || oneTimeKey}
            creating={busy === "create"}
            onCreateAccountKey={createAccountKey}
            onCreateMicoKey={createMicoKey}
          />
          {micoKeys && (micoKeys.keys.length > 0 || micoKeys.available.includes("micos.message")) ? (
            <SettingsGroup title={t`Command-line tool`}>
              <SettingsRow
                label={t`Mycellios CLI`}
                description={t`Needs Node.js 22 or later. Set MYCELLIOS_TOKEN (or MYCELLIOS_ROUTINE_TOKEN for routines) to a key, or the matching _FILE variable, before running it.`}
                control={<Button size="sm" variant="outline" onClick={() => {
                  void import("../../../../../scripts/mycellios-cli.mjs?raw").then(({ default: source }) => {
                    downloadArtifactBytes("mycellios-cli.mjs", "text/javascript", new TextEncoder().encode(source));
                  }).catch((cause) => setActionError(errorText(cause)));
                }}>{t`Download CLI`}</Button>}
              />
            </SettingsGroup>
          ) : null}
        </>
      )}
      <AlertDialog open={revoking !== null} onOpenChange={(open) => { if (!open && busy !== "revoke") setRevoking(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t`Revoke ${revoking?.key.name ?? ""}?`}</AlertDialogTitle>
            <AlertDialogDescription>{t`Apps that use this key will stop working immediately. This cannot be undone.`}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy === "revoke"}>{t`Cancel`}</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={busy === "revoke"} onClick={(event) => { event.preventDefault(); if (revoking) void revoke(revoking); }}>
              {busy === "revoke" ? t`Revoking…` : t`Revoke key`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
