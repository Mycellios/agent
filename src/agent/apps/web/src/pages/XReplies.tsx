import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot } from "@mycellios/contracts";
import { Badge, Button } from "@mycellios/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { CHROME_EXTENSION_URL } from "../components/ChromeExtensionCard";
import { useBrowserXStatus } from "../lib/browser-x-status";
import { useSpaceQueries } from "../lib/query";
import { useSpaceRpc } from "../lib/space-rpc";
import { errorText } from "../lib/user-error";
import { pickXAgent, X_AGENT_SPAWN_PREFIX } from "../../../../../contracts/browser-x";
import { MICO_TEMPLATES, templateInstructions } from "./marketplace/catalog";

/** The person's X Mico: the oldest active one made from the X template, the same one the server picks. */
export const findXMico = (bots: readonly Bot[] | undefined) => pickXAgent(bots);

export function XReplies({ onUseOwnComposio }: { onUseOwnComposio?: () => void } = {}) {
  const scope = useSpaceQueries();
  return <ScopedXReplies key={JSON.stringify(scope.bots.list.key())} onUseOwnComposio={onUseOwnComposio} />;
}

function ScopedXReplies({ onUseOwnComposio }: { onUseOwnComposio?: () => void }) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const queries = useSpaceQueries();
  const cache = useQueryClient();
  const bots = useQuery(queries.bots.list.queryOptions());
  const extension = useBrowserXStatus();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One retry key per attempt series, so a double click or a retry never makes a second X Mico.
  const retryKey = useRef<string | null>(null);
  const mico = findXMico(bots.data);
  const template = MICO_TEMPLATES.find((item) => item.id === "x-replies")!;

  async function addMico() {
    if (busy || mico) return;
    setBusy(true);
    setError(null);
    retryKey.current ??= crypto.randomUUID();
    try {
      await rpc.bots.create({
        name: template.name,
        description: template.description,
        title: template.description,
        instructions: templateInstructions(template),
        notifyOnFinish: true,
        computerMode: "isolated",
        spawnKey: `${X_AGENT_SPAWN_PREFIX}${retryKey.current}`,
      });
      retryKey.current = null;
      await cache.invalidateQueries({ queryKey: queries.bots.list.key() });
    } catch (cause) {
      setError(errorText(cause, t`Could not create Mico`));
    } finally {
      setBusy(false);
    }
  }

  const chip = (() => {
    if (extension.kind === "ready") return { ready: true, label: t`Ready` };
    if (extension.kind === "blocked") {
      if (extension.reason === "signed-out") return { ready: false, label: t`Sign in to Mycellios` };
      if (extension.reason === "no-x-agent") return { ready: false, label: t`Add the X Mico` };
      if (extension.reason === "no-model") return { ready: false, label: t`Choose a model` };
      return { ready: false, label: t`Unreachable` };
    }
    if (extension.kind === "needs-access") return { ready: false, label: t`Allow x.com` };
    return { ready: false, label: mico ? t`Open in the extension` : t`Not set up` };
  })();
  // One next step at a time: add the Mico, then allow x.com in the extension.
  const next = !mico ? "mico" : chip.ready ? null : "extension";
  return (
    <section className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-border p-4" aria-label="X" data-testid="x-replies">
      <div className="min-w-0 flex-1 basis-64">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-medium">X</h2>
          <Badge variant={chip.ready ? "default" : "secondary"} data-testid="x-replies-status">{chip.label}</Badge>
        </div>
        <p className="mt-0.5 text-sm text-muted-foreground">
          <Trans>Mention @mycellios in a reply on x.com to send that post to your X Mico. It only reads; it never posts for you.</Trans>
        </p>
        {error ? <p role="alert" className="mt-1 text-sm text-destructive">{error}</p> : null}
        {onUseOwnComposio ? (
          <button type="button" className="mt-1 text-start max-md:min-h-11 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground" onClick={onUseOwnComposio}>
            <Trans>Other apps: connect your own Composio</Trans>
          </button>
        ) : null}
      </div>
      {next === "mico" ? (
        <Button size="sm" className="max-md:min-h-11" data-step="mico" disabled={busy || bots.isPending} onClick={() => void addMico()}>
          {busy ? t`Adding…` : t`Add X Mico`}
        </Button>
      ) : next === "extension" ? (
        <Button size="sm" className="max-md:min-h-11" data-step="extension" onClick={() => window.open(CHROME_EXTENSION_URL, "_blank", "noopener,noreferrer")}>
          <Trans>Allow x.com in the extension</Trans>
        </Button>
      ) : null}
    </section>
  );
}
