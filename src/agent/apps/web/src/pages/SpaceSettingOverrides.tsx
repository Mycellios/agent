import { useLingui } from "@lingui/react/macro";
import type { SpaceSetting } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import type { QueryKey } from "@tanstack/react-query";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useState } from "react";
import { ApprovalRulesSettings } from "../components/ApprovalRulesSettings";
import { SettingsGroup, SettingsRow } from "../components/SettingsRows";
import { useSpaceQueries, writeSaved } from "../lib/query";
import { useSpaceRpc } from "../lib/space-rpc";
import { errorText } from "../lib/user-error";
import { ModelSettingsOverlay } from "./ModelSettingsOverlay";
import { VoiceSettingsOverlay } from "./VoiceSettingsOverlay";

/**
 * An account setting, unless the personal Space kept its own copy of it from when Spaces could
 * customize them. That copy is the one in effect, so it is edited here until the person drops it.
 */
export function SpaceSettingOverrides({
  setting,
  children,
  onClose,
  onBusyChange,
  onFormStateChange,
  onRequestLeave,
}: {
  setting: SpaceSetting;
  /** The account's own panel for this setting. */
  children: ReactNode;
  onClose: () => void;
  onBusyChange?: (busy: boolean) => void;
  onFormStateChange?: (state: { busy: boolean; dirty: boolean }) => void;
  onRequestLeave: (next: () => void) => void;
}) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const overrides = useQuery(queries.spaceSettings.overrides.queryOptions());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function restoreAccountDefaults() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const next = await rpc.spaceSettings.setOverride({ setting, enabled: false });
      await writeSaved(queryClient, queries.spaceSettings.overrides.queryKey(), () => next);
      // Reads that omit a scope get whichever copy applies, so they change with the override.
      const affected: Record<SpaceSetting, QueryKey[]> = {
        models: [queries.models.key(), queries.me.key()],
        voice: [queries.voice.key()],
        confirmations: [queries.approvalRules.key(), queries.autoReview.key()],
      };
      for (const queryKey of affected[setting]) void queryClient.invalidateQueries({ queryKey });
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setPending(false);
    }
  }

  // Which copy is in effect is unknown until this answers, so neither is offered for editing.
  if (!overrides.data) {
    return overrides.isError ? (
      <div className="space-y-2">
        <p role="alert" className="text-[12.5px] text-destructive">{errorText(overrides.error)}</p>
        <Button variant="outline" size="sm" onClick={() => void overrides.refetch()}>{t`Retry`}</Button>
      </div>
    ) : null;
  }
  if (!overrides.data.includes(setting)) return children;
  return (
    <div className="space-y-4" data-testid={`space-setting-${setting}`}>
      <SettingsGroup>
        <SettingsRow
          label={t`Customized settings`}
          description={t`Your Micos use these settings instead of your account defaults.`}
          control={
            <Button variant="outline" size="sm" disabled={pending} onClick={() => onRequestLeave(() => void restoreAccountDefaults())}>
              {t`Use account defaults`}
            </Button>
          }
        />
      </SettingsGroup>
      {error ? <p role="alert" className="text-[12.5px] text-destructive">{error}</p> : null}
      {setting === "models" ? (
        <ModelSettingsOverlay embedded scope="space" onClose={onClose} onFormStateChange={onFormStateChange} onRequestLeave={onRequestLeave} />
      ) : setting === "voice" ? (
        <VoiceSettingsOverlay embedded scope="space" onClose={onClose} onBusyChange={onBusyChange} onFormStateChange={onFormStateChange} />
      ) : (
        <ApprovalRulesSettings scope="space" />
      )}
    </div>
  );
}
