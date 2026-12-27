import { useLingui } from "@lingui/react/macro";
import { VAST_NOTICE } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { useQueryClient } from "@tanstack/react-query";
import { ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";
import { clearMycelliosCatalog } from "../../lib/mycellios-catalog-cache";
import { useSpaceRpc } from "../../lib/space-rpc";

type State = "loading" | "hidden" | "error" | "off" | "review" | "on";

export function VastModelSettings({ accountId, onChanged }: { accountId: string; onChanged: () => void }) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const queries = useQueryClient();
  const [state, setState] = useState<State>("loading");
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setState("loading");
    void rpc.mycelliosApiBilling.vastConsent({ expectedUserId: accountId }, { signal })
      .then(result => {
        if (!signal.aborted) setState(result.notice !== VAST_NOTICE ? "error" : result.accepted ? "on" : "off");
      })
      .catch(error => {
        if (!signal.aborted) setState(error?.code === "PRECONDITION_FAILED" ? "hidden" : "error");
      });
    return () => controller.abort();
  }, [accountId, rpc, retry]);

  async function save(accepted: boolean) {
    setBusy(true);
    try {
      const result = await rpc.mycelliosApiBilling.setVastConsent({ expectedUserId: accountId, notice: VAST_NOTICE, accepted });
      if (result.notice !== VAST_NOTICE || result.accepted !== accepted) throw new Error();
      setState(accepted ? "on" : "off");
      onChanged();
    } catch {
      // A lost response can follow a successful write. Read again before offering a new action.
      setState("error");
    } finally {
      clearMycelliosCatalog(accountId);
      void queries.invalidateQueries({ queryKey: ["mycellios-chat-catalog", accountId] });
      setBusy(false);
    }
  }

  if (state === "hidden") return null;
  return (
    <div className="my-5">
      <SettingsGroup title={t`Models with Credits`}>
        <SettingsRow
          label={<strong className="font-medium">{t`Muse Glimmer 1.5 30B · Qwen Image · MiniMax H3`}</strong>}
          description={state === "on" ? t`Enabled. Choose Muse in the chat header.` : t`External processing in multiple countries`}
          control={state === "loading" ? <span role="status">{t`Loading…`}</span>
            : state === "error" ? <Button size="sm" variant="outline" onClick={() => setRetry(n => n + 1)}>{t`Retry`}</Button>
            : state === "on" ? <Button size="sm" disabled={busy} variant="outline" onClick={() => void save(false)}>{t`Revoke access`}</Button>
            : state === "off" ? <Button size="sm" variant="outline" onClick={() => setState("review")}>{t`Review and enable`}</Button>
            : null}
        >
          {state === "error" ? <p role="alert" className="mt-2 text-sm text-destructive">{t`Could not verify your permission. Check again before using Muse.`}</p> : null}
          {state === "review" || state === "on" ? (
            <div className="mt-3 space-y-3 text-[13px] leading-5">
              <div className="flex gap-2 rounded-lg bg-muted p-3">
                <ShieldAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <p>{t`Muse runs on a rented server in China or on SaladCloud computers in different countries. Qwen Image and MiniMax H3 use SaladCloud. Hosts may see your messages, context, tool results and media. Avoid sensitive data.`}</p>
              </div>
              <div>
                <p className="font-medium">{t`Muse per million tokens · 0.05 Credits in · 0.20 out`}</p>
                <p className="text-muted-foreground">{t`Qwen Image · 0.01 Credits per image. MiniMax H3 · 0.05 per 5-second video. Fees included. Each request rounds up to the next microcredit.`}</p>
              </div>
              {state === "review" ? <>
                <p>{t`This applies to your account and API keys. Your default model stays the same.`}</p>
                <div className="flex flex-wrap justify-end gap-2">
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setState("off")}>{t`Cancel`}</Button>
                  <Button size="sm" disabled={busy} onClick={() => void save(true)}>{t`Accept and enable all three`}</Button>
                </div>
              </> : null}
            </div>
          ) : null}
        </SettingsRow>
      </SettingsGroup>
    </div>
  );
}
