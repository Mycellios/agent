import { useLingui } from "@lingui/react/macro";
import type { Bot, DesktopHomes, Me, ModelCatalogEntry } from "@mycellios/contracts";
import { isDeviceModelProvider } from "@mycellios/contracts";
import { SwitchField } from "@mycellios/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { generalChatModel, selectableCatalogEntry } from "../lib/model-catalog";
import { useSpaceQueries } from "../lib/query";

/** How often an open chat asks whether the Mico's PC is back. */
const HOMES_REFRESH_MS = 30_000;
/** The model list behind the backup's name is reused this long. */
const CATALOG_REUSE_MS = 60_000;
const NO_MODELS: ModelCatalogEntry[] = [];

type NoticeBot = Pick<Bot, "id" | "name" | "computerMode" | "agentEngine" | "modelProvider" | "modelId">;

function nativeEngine(bot: Pick<Bot, "agentEngine">): boolean {
  return Boolean(bot.agentEngine && bot.agentEngine !== "pi");
}

/**
 * Whether a This PC Mico's turns wait for its PC while it is away (specs/pc-away-work phase 5):
 * a CLI on the PC or a model on the PC. A Pi Mico whose model the server serves answers at once.
 */
export function waitsForAwayPc(bot: Pick<Bot, "computerMode" | "agentEngine" | "modelProvider">): boolean {
  return bot.computerMode === "dedicated" && (nativeEngine(bot) || isDeviceModelProvider(bot.modelProvider));
}

/**
 * The away PC, judged as the server judges a person's turn, or null while the PC is here. Without
 * a saved PC only "none of the owner's PCs is online" counts: several online PCs ask for a choice.
 */
export function awayPc(homes: DesktopHomes | undefined): { name: string | null } | null {
  if (!homes || homes.bound) return null;
  if (homes.home) {
    const home = homes.devices.find(device => device.deviceKey === homes.home);
    return home?.online ? null : { name: home?.name?.trim() || null };
  }
  return homes.devices.length > 0 && !homes.devices.some(device => device.online) ? { name: null } : null;
}

/**
 * The model a native Mico's turn answers with on the server while its PC is away: its own saved
 * model, else the account's main model, as the server's backup does. Null when there is none
 * (a model on the PC never stands in).
 */
export function pcAwayBackupLabel(
  bot: Pick<Bot, "agentEngine" | "modelProvider" | "modelId">,
  me: Me | null | undefined,
  catalog: ModelCatalogEntry[],
): string | null {
  if (!nativeEngine(bot) || isDeviceModelProvider(bot.modelProvider)) return null;
  if (bot.modelProvider && bot.modelId)
    return selectableCatalogEntry(catalog, bot.modelProvider, bot.modelId)?.label ?? bot.modelId;
  return generalChatModel(me, catalog)?.label ?? null;
}

/**
 * Above the composer of a This PC Mico whose PC is away: its messages wait for the PC, unless the
 * person answers this one message with the backup model (specs/pc-away-work phase 5).
 */
export function PcAwayNotice({ bot, me, backup, onBackupChange }: {
  bot: NoticeBot;
  me: Me | null | undefined;
  /** The person chose to answer the next message with the backup model. */
  backup: boolean;
  onBackupChange: (backup: boolean) => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const waits = waitsForAwayPc(bot);
  const homes = useQuery({
    ...queries.computer.homes.queryOptions({ input: { botId: bot.id } }),
    enabled: waits,
    refetchInterval: HOMES_REFRESH_MS,
  });
  const away = waits ? awayPc(homes.data) : null;
  const catalog = useQuery({
    ...queries.models.list.queryOptions(),
    enabled: Boolean(away && nativeEngine(bot) && me),
    staleTime: CATALOG_REUSE_MS,
  });
  const backupLabel = away ? pcAwayBackupLabel(bot, me, catalog.data ?? NO_MODELS) : null;
  // The choice belongs to this absence: a PC that came back answers normally.
  const offered = Boolean(backupLabel);
  useEffect(() => {
    if (backup && !offered) onBackupChange(false);
  }, [backup, offered, onBackupChange]);
  if (!away) return null;
  const mico = bot.name;
  const pcName = away.name;
  return (
    <div
      className="pointer-events-auto mx-auto flex w-full max-w-3xl flex-col items-center gap-1.5 bg-background px-6 pb-2 text-center text-[13px] text-muted-foreground"
      data-testid="pc-away-notice"
    >
      <p>
        {pcName
          ? t`${pcName} is away. ${mico} will answer when it is back.`
          : t`Its PC is away. ${mico} will answer when it is back.`}
      </p>
      {backupLabel ? (
        <SwitchField
          label={t`Answer with ${backupLabel} this time`}
          checked={backup}
          onCheckedChange={checked => onBackupChange(checked)}
          className="w-auto"
          data-testid="pc-away-backup"
        />
      ) : null}
    </div>
  );
}
