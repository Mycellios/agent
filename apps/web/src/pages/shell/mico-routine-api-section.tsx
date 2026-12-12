import { useLingui } from "@lingui/react/macro";
import {
  MICO_ROUTINE_EXPIRY_DAY_CHOICES,
  MICO_ROUTINE_EXPIRY_DAYS_DEFAULT,
  MICO_ROUTINE_MAX_ROUTINES_DEFAULT,
  MICO_ROUTINE_MIN_INTERVAL_CHOICES,
  MICO_ROUTINE_MIN_INTERVAL_DEFAULT,
  MICO_ROUTINE_TOKENS_MAX,
} from "@mycellios/contracts";
import { Button, Input, NativeSelect, NativeSelectOption, Switch } from "@mycellios/ui-web";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";
import { useCopyText } from "../../lib/copy-text";
import { useBoundSpaceId, useSpaceRpc } from "../../lib/space-rpc";
import { errorText } from "../../lib/user-error";

const MAX_ROUTINE_CHOICES = [1, 3, 5, 10, 25] as const;

/** Owner controls for specs/mico-routine-api: issue, limit, revoke and pause routine manager tokens. */
export function MicoRoutineApiSection({ botId, picker }: { botId: string; picker?: ReactNode }) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const spaceId = useBoundSpaceId();
  const state = useQuery({
    queryKey: ["mico-routine-api", spaceId, botId],
    queryFn: () => rpc.micoRoutineApi.get({ botId }),
    retry: false,
  });
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [maxRoutines, setMaxRoutines] = useState<number>(MICO_ROUTINE_MAX_ROUTINES_DEFAULT);
  const [namePrefix, setNamePrefix] = useState("");
  const [minInterval, setMinInterval] = useState<number>(MICO_ROUTINE_MIN_INTERVAL_DEFAULT);
  const [allowWatch, setAllowWatch] = useState(false);
  const [expiresInDays, setExpiresInDays] = useState<number>(MICO_ROUTINE_EXPIRY_DAYS_DEFAULT);
  const [copied, copy] = useCopyText();
  if (!state.data || state.error) return null;
  const { tokens } = state.data;

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    setSecret(null);
    try {
      await action();
      await state.refetch();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsGroup title={t`Routine tokens`}>
      <p className="px-3 py-2 text-sm text-muted-foreground">
        {t`A routine token lets a script or agent create and manage timed routines of one Mico, within the limits below. It can only change the routines it created, and each token expires. Approvals and credentials stay with you.`}
      </p>
      {picker}
      {tokens.length < MICO_ROUTINE_TOKENS_MAX ? (
        <>
          <SettingsRow
            label={t`Token name`}
            control={
              <Input
                value={name}
                maxLength={60}
                disabled={busy}
                aria-label={t`Token name`}
                onChange={(event) => setName(event.target.value)}
              />
            }
          />
          <SettingsRow
            label={t`Routines it may own`}
            control={
              <NativeSelect
                size="sm"
                value={maxRoutines}
                disabled={busy}
                aria-label={t`Routines it may own`}
                onChange={(event) => setMaxRoutines(Number(event.target.value))}
              >
                {MAX_ROUTINE_CHOICES.map((value) => (
                  <NativeSelectOption key={value} value={value}>
                    {value}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            }
          />
          <SettingsRow
            label={t`Required name prefix`}
            description={t`Optional. Names that do not start with it are refused.`}
            control={
              <Input
                value={namePrefix}
                maxLength={40}
                disabled={busy}
                aria-label={t`Required name prefix`}
                onChange={(event) => setNamePrefix(event.target.value)}
              />
            }
          />
          <SettingsRow
            label={t`Shortest repeat (minutes)`}
            control={
              <NativeSelect
                size="sm"
                value={minInterval}
                disabled={busy}
                aria-label={t`Shortest repeat (minutes)`}
                onChange={(event) => setMinInterval(Number(event.target.value))}
              >
                {MICO_ROUTINE_MIN_INTERVAL_CHOICES.map((value) => (
                  <NativeSelectOption key={value} value={value}>
                    {value}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            }
          />
          <SettingsRow
            label={t`Allow change watches`}
            description={t`Watches that run commands always need your approval in Mycellios.`}
            control={
              <Switch
                checked={allowWatch}
                disabled={busy}
                aria-label={t`Allow change watches`}
                onCheckedChange={setAllowWatch}
              />
            }
          />
          <SettingsRow
            label={t`Expires in (days)`}
            control={
              <NativeSelect
                size="sm"
                value={expiresInDays}
                disabled={busy}
                aria-label={t`Expires in (days)`}
                onChange={(event) => setExpiresInDays(Number(event.target.value))}
              >
                {MICO_ROUTINE_EXPIRY_DAY_CHOICES.map((value) => (
                  <NativeSelectOption key={value} value={value}>
                    {value}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            }
          />
          <SettingsRow
            label={t`New token`}
            control={
              <Button
                size="sm"
                disabled={busy || !name.trim()}
                onClick={() =>
                  void run(async () => {
                    const issued = await rpc.micoRoutineApi.issue({
                      botId,
                      limits: {
                        name: name.trim(),
                        maxRoutines,
                        namePrefix: namePrefix.trim() || null,
                        minIntervalMinutes: minInterval,
                        allowWatch,
                        expiresInDays,
                      },
                    });
                    setSecret(issued.token);
                    setName("");
                  })
                }
              >{t`Create token`}</Button>
            }
          />
        </>
      ) : null}
      {secret ? (
        <div className="space-y-2 p-3">
          <p className="text-sm">{t`Copy this token now. It is shown only once.`}</p>
          <div className="flex flex-wrap gap-2">
            <Input
              readOnly
              autoComplete="off"
              spellCheck={false}
              value={secret}
              aria-label={t`New routine token`}
            />
            <Button size="sm" onClick={() => void copy(secret)}>
              {copied ? t`Copied` : t`Copy token`}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setSecret(null)}
            >{t`Hide token`}</Button>
          </div>
        </div>
      ) : null}
      {tokens.map((token) => (
        <SettingsRow
          key={token.id}
          label={`${token.name} · ${token.hint}`}
          description={t`${token.routines} of ${token.maxRoutines} routines · expires ${new Date(token.expiresAt).toLocaleDateString()}`}
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const result = await rpc.micoRoutineApi.revoke({ botId, tokenId: token.id });
                  setNotice(t`Token revoked. ${result.paused} routines paused.`);
                })
              }
            >{t`Revoke`}</Button>
          }
        />
      ))}
      {tokens.length ? (
        <SettingsRow
          label={t`Pause all routines made by tokens`}
          description={t`Pauses them now without revoking any token.`}
          control={
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const result = await rpc.micoRoutineApi.pauseAll({ botId });
                  setNotice(t`${result.paused} routines paused.`);
                })
              }
            >{t`Pause all`}</Button>
          }
        />
      ) : null}
      {notice ? (
        <p role="status" className="p-3 text-sm">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="p-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </SettingsGroup>
  );
}

/** Account-level home of routine tokens: pick the Mico a token will manage, then set its limits. */
export function MicoRoutineTokens({ bots }: { bots: ReadonlyArray<{ id: string; name: string }> }) {
  const { t } = useLingui();
  const [chosen, setChosen] = useState<string | null>(null);
  const botId = bots.find((bot) => bot.id === chosen)?.id ?? bots[0]?.id;
  if (!botId) return null;
  return (
    <MicoRoutineApiSection
      key={botId}
      botId={botId}
      picker={
        <SettingsRow
          label={t`Mico`}
          description={t`The token will only manage routines of this Mico.`}
          control={
            <NativeSelect
              size="sm"
              value={botId}
              aria-label={t`Mico`}
              onChange={(event) => setChosen(event.target.value)}
            >
              {bots.map((bot) => (
                <NativeSelectOption key={bot.id} value={bot.id}>
                  {bot.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          }
        />
      }
    />
  );
}
