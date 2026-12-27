import { useLingui } from "@lingui/react/macro";
import {
  MICO_ROUTINE_EXPIRY_DAY_CHOICES,
  MICO_ROUTINE_MIN_INTERVAL_CHOICES,
  MICO_SCRIPT_REQUESTS_PER_HOUR_CHOICES,
  type MicoApiKeyCreateInput,
  type MicoApiKeyPermission,
} from "@mycellios/contracts";
import {
  Button,
  Checkbox,
  Input,
  NativeSelect,
  NativeSelectOption,
  Switch,
} from "@mycellios/ui-web";
import { Plus } from "lucide-react";
import { type FormEvent, useEffect, useId, useState } from "react";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";

const MAX_ROUTINE_CHOICES = [1, 3, 5, 10, 25] as const;
const ACCOUNT_KEY = "models";
type Choice = "allMicos" | typeof ACCOUNT_KEY | MicoApiKeyPermission;

type Props = {
  /** The signed-in Mycellios account, when keys for models can be created. */
  accountId: string | undefined;
  accountWideAvailable: boolean;
  /** Permissions for Micos this server can issue. */
  available: ReadonlyArray<MicoApiKeyPermission>;
  bots: ReadonlyArray<{ id: string; name: string }>;
  busy: boolean;
  creating: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onCreateAccountKey: (name: string, allMicos: boolean) => Promise<boolean>;
  onCreateMicoKey: (input: MicoApiKeyCreateInput) => Promise<boolean>;
};

/** One create flow: the owner names the key and ticks what it may do (specs/scoped-api-keys). */
export function ApiKeyCreateForm({
  accountId,
  accountWideAvailable,
  available,
  bots,
  busy,
  creating,
  onDirtyChange,
  onCreateAccountKey,
  onCreateMicoKey,
}: Props) {
  const { t } = useLingui();
  const groupId = useId();
  const canMico = bots.length > 0 && available.length > 0;
  const [name, setName] = useState("");
  const [choices, setChoices] = useState<ReadonlyArray<Choice>>(() =>
    accountId !== undefined ? [ACCOUNT_KEY] : available.slice(0, 1),
  );
  const [chosenBot, setChosenBot] = useState<string | null>(null);
  const [expiresInDays, setExpiresInDays] = useState<number>(90);
  const [requestsPerHour, setRequestsPerHour] = useState<number>(
    MICO_SCRIPT_REQUESTS_PER_HOUR_CHOICES[0],
  );
  const [maxRoutines, setMaxRoutines] = useState<number>(5);
  const [namePrefix, setNamePrefix] = useState("");
  const [minIntervalMinutes, setMinIntervalMinutes] = useState<number>(60);
  const [allowWatch, setAllowWatch] = useState(false);

  const [savedPrefix, setSavedPrefix] = useState("");
  const dirty = name.trim() !== "" || namePrefix !== savedPrefix;
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

  // The panel already explains how to recover access when no permission can be granted.
  if (accountId === undefined && !canMico) return null;

  const botId = bots.find((bot) => bot.id === chosenBot)?.id ?? bots[0]?.id;
  const canUnify = accountId !== undefined && accountWideAvailable === true;
  const allMicos = choices.includes("allMicos");
  const forModels = allMicos || choices.includes(ACCOUNT_KEY);
  const message = choices.includes("micos.message");
  const routines = choices.includes("micos.routines");
  const ready = (!allMicos || (canUnify && name.trim().length <= 60)) && name.trim().length > 0 && choices.length > 0 && (forModels || botId !== undefined);

  // Broader access requires an explicit selection, never infer it from separate ticks.
  function toggle(choice: Choice, on: boolean) {
    setChoices((current) => {
      if (!on) return current.filter((item) => item !== choice);
      if (choice === ACCOUNT_KEY || choice === "allMicos") return [choice];
      return [...current.filter((item) => item !== ACCOUNT_KEY && item !== "allMicos"), choice];
    });
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!ready || busy) return;
    const created = forModels
      ? await onCreateAccountKey(trimmed, allMicos)
      : await onCreateMicoKey({
          botId: botId!,
          name: trimmed,
          permissions: choices.filter((item): item is MicoApiKeyPermission => item !== ACCOUNT_KEY && item !== "allMicos"),
          expiresInDays,
          ...(message ? { requestsPerHour } : {}),
          ...(routines
            ? {
                routines: {
                  maxRoutines,
                  namePrefix: namePrefix.trim() || null,
                  minIntervalMinutes,
                  allowWatch,
                },
              }
            : {}),
        });
    if (created) {
      setName("");
      setSavedPrefix(namePrefix);
    }
  }

  const option = (choice: Choice, label: string, description: string, show: boolean) =>
    show ? (
      <label
        key={choice}
        htmlFor={`${groupId}-${choice}`}
        className="flex min-h-11 items-start gap-3 py-2"
      >
        <Checkbox
          id={`${groupId}-${choice}`}
          checked={choices.includes(choice)}
          disabled={busy}
          onCheckedChange={(checked) => toggle(choice, checked === true)}
        />
        <span className="min-w-0 text-sm">
          <span className="block font-medium">{label}</span>
          <span className="mt-0.5 block text-[13px] leading-relaxed text-muted-foreground">{description}</span>
        </span>
      </label>
    ) : null;

  return (
    <form className="space-y-4" onSubmit={(event) => void submit(event)} aria-label={t`Create key`}>
      <SettingsGroup title={t`Create a key`}>
        <SettingsRow
          label={t`Key name`}
          control={
            <Input
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={allMicos ? 60 : 80}
              placeholder={t`For example My app`}
              aria-label={t`Key name`}
              disabled={busy}
            />
          }
        />
        <fieldset className="m-0 min-w-0 border-0 px-0 py-1">
          <legend className="sr-only">{t`Permissions`}</legend>
          {option(
            ACCOUNT_KEY,
            t`Use models`,
            t`Call Mycellios models with this account's Credits from any OpenAI-compatible client.`,
            accountId !== undefined,
          )}
          {option(
            "micos.message",
            t`Message a Mico`,
            t`Send messages to one Mico, run its routines and read the answers.`,
            canMico && available.includes("micos.message"),
          )}
          {option(
            "micos.routines",
            t`Manage routines`,
            t`Create and manage timed routines of one Mico. It only reaches the routines it created.`,
            canMico && available.includes("micos.routines"),
          )}
          {option(
            "allMicos",
            t`Models and all my Micos`,
            t`Use account Credits for models. For 90 days, send messages to your current and future Micos across all your Spaces and manage routines created by this key. Micos with 10 active keys need a free slot first. Disabled messaging stays off.`,
            canUnify,
          )}
        </fieldset>
        {!forModels && canMico ? (
          <>
            <SettingsRow
              label={t`Mico`}
              description={t`The key only works for this Mico.`}
              control={
                <NativeSelect
                  size="sm"
                  value={botId ?? ""}
                  disabled={busy}
                  aria-label={t`Mico`}
                  onChange={(event) => setChosenBot(event.target.value)}
                >
                  {bots.map((bot) => (
                    <NativeSelectOption key={bot.id} value={bot.id}>
                      {bot.name}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              }
            />
            {message ? (
              <SettingsRow
                label={t`Messages per hour`}
                description={t`Shared by every key of this Mico.`}
                control={
                  <NativeSelect
                    size="sm"
                    value={requestsPerHour}
                    disabled={busy}
                    aria-label={t`Messages per hour`}
                    onChange={(event) => setRequestsPerHour(Number(event.target.value))}
                  >
                    {MICO_SCRIPT_REQUESTS_PER_HOUR_CHOICES.map((value) => (
                      <NativeSelectOption key={value} value={value}>
                        {value}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                }
              />
            ) : null}
            {routines ? (
              <>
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
                      value={minIntervalMinutes}
                      disabled={busy}
                      aria-label={t`Shortest repeat (minutes)`}
                      onChange={(event) => setMinIntervalMinutes(Number(event.target.value))}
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
              </>
            ) : null}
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
          </>
        ) : null}
        <SettingsRow
          label={t`New key`}
          control={
            <Button type="submit" size="sm" disabled={!ready || busy}>
              <Plus aria-hidden size={14} />
              {creating ? t`Creating…` : t`Create key`}
            </Button>
          }
        />
      </SettingsGroup>
    </form>
  );
}
