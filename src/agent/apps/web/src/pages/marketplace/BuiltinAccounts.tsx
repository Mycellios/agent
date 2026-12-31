import { Trans, useLingui } from "@lingui/react/macro";
import type { McpServer } from "@mycellios/contracts";
import { Badge, Button, Input } from "@mycellios/ui-web";
import { Plus } from "lucide-react";
import { useState } from "react";
import { BUILTIN_ACCOUNT_LIMIT } from "../../lib/connect-builtin-integration";
import { focusInlineEditor } from "../../lib/focus-input";
import { builtinConnection, type BuiltinIntegration } from "./builtin-integrations";

/** The accounts registered for a built-in app: each one is its own server with its own sign-in or key, so it can be
 * labelled, signed in again, switched to another key or disconnected without touching the others. */
export function BuiltinAccounts({
  app,
  servers,
  busy,
  signingIn,
  confirming,
  setConfirming,
  onReconnect,
  onAdd,
  onRename,
  onDisconnect,
}: {
  app: BuiltinIntegration;
  servers: readonly McpServer[];
  /** A connection attempt, rename or removal is running. */
  busy: boolean;
  /** The running attempt is the browser sign-in. */
  signingIn: boolean;
  confirming: string | undefined;
  setConfirming: (id: string | null) => void;
  onReconnect: (server: McpServer) => void;
  onAdd: () => void;
  onRename: (server: McpServer, label: string) => void;
  onDisconnect: (server: McpServer) => void;
}) {
  const { t } = useLingui();
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const name = app.name;

  function describe(server: McpServer): string {
    const state = builtinConnection(app, server);
    if (state.status === "connected") return state.via === "key" ? t`An API key is saved for ${name}.` : t`Signed in with ${name}.`;
    if (state.status === "attention") {
      if (state.reason === "sign-in") return t`Your sign-in with ${name} has expired. Sign in again to keep using it.`;
      if (state.reason === "disabled") return t`${name} is switched off in MCP servers.`;
      return t`${name} did not answer the last check.`;
    }
    if (app.auth === "oauth") return t`Sign in with ${name} in your browser to connect it.`;
    if (app.auth === "key") return t`Add your ${name} API key to connect it.`;
    return t`Sign in with ${name}, or use an API key instead.`;
  }
  const save = (server: McpServer) => {
    const label = draft.trim();
    setEditing(null);
    if (label && label !== server.name) onRename(server, label);
  };

  return (
    <div className="space-y-3" data-testid="builtin-accounts">
      <ul className="divide-y divide-border rounded-xl border border-border bg-card">
        {servers.map(server => {
          const state = builtinConnection(app, server);
          const byKey = app.auth === "key" || state.via === "key";
          const own = server.id;
          return (
            <li key={own} className="space-y-2 p-3" data-testid={`builtin-account-${own}`}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1 space-y-1">
                  {editing === own ? (
                    <form className="flex items-center gap-2" onSubmit={event => { event.preventDefault(); save(server); }}>
                      <Input ref={focusInlineEditor} value={draft} maxLength={120} aria-label={t`Account name`} className="h-9"
                        onChange={event => setDraft(event.target.value)}
                        onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); setEditing(null); } }} />
                      <Button type="submit" size="sm" data-testid={`builtin-rename-save-${own}`} disabled={!draft.trim() || busy}><Trans>Save</Trans></Button>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(null)}><Trans>Cancel</Trans></Button>
                    </form>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="min-w-0 break-words text-sm font-medium" data-testid={`builtin-account-name-${own}`}>{server.name}</p>
                      {state.status === "attention" ? <Badge variant="destructive"><Trans>Needs attention</Trans></Badge> : null}
                    </div>
                  )}
                  <p className="text-sm text-muted-foreground">{describe(server)}</p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1">
                  <Button type="button" variant={state.status === "attention" ? "default" : "outline"} size="sm" data-testid={`builtin-reconnect-${own}`}
                    disabled={busy} onClick={() => onReconnect(server)}>
                    {busy && signingIn ? t`Connecting…` : byKey ? t`Change key` : t`Sign in again`}
                  </Button>
                  {editing !== own ? (
                    <Button type="button" variant="ghost" size="sm" data-testid={`builtin-rename-${own}`} disabled={busy}
                      onClick={() => { setDraft(server.name); setEditing(own); }}><Trans>Rename</Trans></Button>
                  ) : null}
                  {confirming === own ? (
                    <>
                      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setConfirming(null)}><Trans>Cancel</Trans></Button>
                      <Button type="button" variant="destructive" size="sm" data-testid={`builtin-disconnect-confirm-${own}`} disabled={busy}
                        onClick={() => { setConfirming(null); onDisconnect(server); }}><Trans>Confirm disconnect</Trans></Button>
                    </>
                  ) : (
                    <Button type="button" variant="ghost" size="sm" data-testid={`builtin-disconnect-${own}`} disabled={busy}
                      onClick={() => setConfirming(own)}><Trans>Disconnect</Trans></Button>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {servers.length < BUILTIN_ACCOUNT_LIMIT ? (
        <Button type="button" variant="ghost" size="sm" className="px-2 text-muted-foreground" data-testid="builtin-add-account" disabled={busy} onClick={onAdd}>
          <Plus aria-hidden="true" /><Trans>Connect another account</Trans>
        </Button>
      ) : null}
    </div>
  );
}
