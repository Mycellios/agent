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
  return (
    <section className="mb-6 space-y-3" aria-label="X" data-testid="x-replies">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-medium">X</h2>
          <p className="text-sm text-muted-foreground">
            <Trans>Send a post from x.com to your X Mico by mentioning @mycellios in your reply. It only reads the page; it never posts, likes or follows for you, and it does not use the X API.</Trans>
          </p>
        </div>
        <Badge variant={chip.ready ? "default" : "secondary"} data-testid="x-replies-status">{chip.label}</Badge>
      </div>
      <ol className="space-y-3 text-sm">
        <li className="flex flex-wrap items-center justify-between gap-2" data-step="extension">
          <span>
            <strong><Trans>1. Allow x.com in the extension</Trans></strong>
            <span className="block text-muted-foreground">
              <Trans>Install or open the Mycellios Chrome extension, then press “Allow x.com” in its side panel. Chrome asks you before anything is read.</Trans>
            </span>
          </span>
          <Button variant="secondary" size="sm" onClick={() => window.open(CHROME_EXTENSION_URL, "_blank", "noopener,noreferrer")}>
            <Trans>Open the extension</Trans>
          </Button>
        </li>
        <li className="flex flex-wrap items-center justify-between gap-2" data-step="mico">
          <span>
            <strong><Trans>2. Add the X Mico</Trans></strong>
            <span className="block text-muted-foreground">
              {mico ? <Trans>Added: {mico.name}. Each post you send opens its own conversation.</Trans> : <Trans>Created from the X template. Each post you send opens its own conversation.</Trans>}
            </span>
          </span>
          <Button size="sm" variant={mico ? "secondary" : "default"} disabled={busy || Boolean(mico) || bots.isPending} onClick={() => void addMico()}>
            {mico ? t`Added` : busy ? t`Adding…` : t`Add X Mico`}
          </Button>
        </li>
      </ol>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <p className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        <span><Trans>X is no longer offered through the shared Composio account. Use the extension above, or connect your own Composio account for other apps.</Trans></span>
        {onUseOwnComposio ? <Button variant="secondary" size="sm" onClick={onUseOwnComposio}><Trans>Connect your own Composio</Trans></Button> : null}
      </p>
    </section>
  );
}
