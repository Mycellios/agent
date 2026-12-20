import { t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type { BotMcpServer, McpServer, McpTransport } from "@mycellios/contracts";
import { deriveMcpSlug, isRetryableError } from "@mycellios/core";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldTitle,
  Input,
  Switch,
  Tabs,
  TabsList,
  TabsTrigger,
  Textarea,
  Toggle,
  toast,
} from "@mycellios/ui-web";
import { Disclosure, ExpandedSettings } from "@mycellios/ui-web/components/ui/disclosure";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, LoaderCircle, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { McpServerHealthLine } from "../components/McpServerHealthLine";
import { connectMcpOauth, MCP_OAUTH_CHANNEL, mcpOAuthRedirectUri } from "../lib/mcp-connect";
import { grantNewMcpServerAccess } from "../lib/mcp-grant-access";
import { setMcpServerShared } from "../lib/mcp-share";
import { fetchFresh, useSpaceQueries, writeSaved } from "../lib/query";
import { useSpaceRpc } from "../lib/space-rpc";
import { errorText } from "../lib/user-error";

/** How often the list is re-read while a server installs its package or is being tested. */
const INSTALL_POLL_MS = 2500;

type EnvRow = { id: number; name: string; value: string; file: boolean };

/** How an env value asks Mycellios to inject the granted OAuth access token. */
const oauthEnvReference = "{{oauth.access_token}}";

let nextEnvRowId = 0;
const emptyEnvRow = (): EnvRow => ({
  id: nextEnvRowId++,
  name: "",
  value: "",
  file: false,
});

/** Environment variable names the server accepts: capitals, digits, and underscores. */
function envName(value: string): string {
  return value
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, "_")
    .replace(/^(?=[0-9])/, "_");
}

function oauthStatusText(server: McpServer): string | null {
  if (server.oauthStatus === "connected") return t`OAuth connected`;
  if (server.oauthStatus === "reconnect") return t`OAuth expired`;
  return server.hasSecret ? t`Credential saved` : null;
}

function oauthActionLabel(server: McpServer, pending: boolean): string {
  if (pending) return t`Connecting…`;
  return server.oauthStatus === "none" ? t`Connect OAuth` : t`Reconnect OAuth`;
}

export function McpServersOverlay({
  onClose,
  editServerId,
  embedded = false,
  account = false,
  inherited = [],
  onManageAccount,
}: {
  onClose: () => void;
  /** Opens with this server's form, as an import's setup checklist does. */
  editServerId?: string;
  embedded?: boolean;
  account?: boolean;
  inherited?: readonly McpServer[];
  onManageAccount?: () => void;
}) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const [editing, setEditing] = useState<McpServer | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [selectedBotIds, setSelectedBotIds] = useState<string[]>([]);
  // A new connector is shared with every Mico unless the person limits it.
  const [shareWithAll, setShareWithAll] = useState(true);
  const [sharingId, setSharingId] = useState<string | null>(null);
  const [transport, setTransport] = useState<McpTransport>("streamable_http");
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [networkId, setNetworkId] = useState<string | null>(null);
  const [networkOAuthOrigins, setNetworkOAuthOrigins] = useState("");
  const [secret, setSecret] = useState("");
  const [headerName, setHeaderName] = useState("Authorization");
  const [headerValue, setHeaderValue] = useState("");
  const [oauthClientId, setOauthClientId] = useState("");
  const [oauthClientSecret, setOauthClientSecret] = useState("");
  const [oauthAuthorizationServer, setOauthAuthorizationServer] = useState("");
  const [oauthScope, setOauthScope] = useState("");
  const [oauthParams, setOauthParams] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [envRows, setEnvRows] = useState<EnvRow[]>(() => [emptyEnvRow()]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [oauthPending, setOauthPending] = useState<string | null>(null);
  const [testingIds, setTestingIds] = useState<Set<string>>(() => new Set());
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const networksQuery = useQuery({ queryKey: [...queries.bots.list.key(), "tailscale-connections"], queryFn: () => rpc.tailscale.list() });
  const serversOptions = queries.mcp.servers.list.queryOptions();
  const serversQuery = useQuery({
    ...serversOptions,
    // A freshly saved stdio server installs its package in the background, so its health
    // moves installing -> ok/error on its own, and a test can spend minutes installing.
    // Re-read the list while either is true so the card follows along; a refused request
    // stops it.
    refetchInterval: (query) => {
      const error = query.state.error;
      if (error && !isRetryableError(error)) return false;
      const installing = query.state.data?.some((server) => server.health.status === "installing");
      return testingIds.size > 0 || installing ? INSTALL_POLL_MS : false;
    },
  });
  const botsOptions = queries.bots.list.queryOptions();
  const botsQuery = useQuery(botsOptions);
  const assignmentsOptions = queries.mcp.assignments.all.queryOptions();
  const assignmentsQuery = useQuery(assignmentsOptions);
  const servers = serversQuery.data ?? [];
  const shared = inherited.filter(server => server.enabled && server.accountWide && server.allMicos &&
    !server.networkId && server.transport !== "stdio");
  const bots = useMemo(
    () => (botsQuery.data ?? []).filter((bot) => !bot.archivedAt),
    [botsQuery.data],
  );
  const botAssignments = useMemo(() => {
    const assignments = assignmentsQuery.data ?? [];
    return Object.fromEntries(
      bots.map((bot) => [bot.id, assignments.filter((assignment) => assignment.botId === bot.id)]),
    ) as Record<string, BotMcpServer[]>;
  }, [bots, assignmentsQuery.data]);
  // replace() overwrites a bot's whole list, so changes wait for a read of every assignment.
  const assignmentsReady = assignmentsQuery.isSuccess && !assignmentsQuery.isFetching;
  const loadFailed = serversQuery.isError || botsQuery.isError || assignmentsQuery.isError;
  // A private-network server is never shared: it needs its own assignment and network grant.
  const sharing = shareWithAll && !networkId;
  const shownError = error ?? (loadFailed ? t`Could not load MCP servers` : null);

  /** Reads everything again with requests sent after a change. */
  async function refresh() {
    await Promise.all([
      fetchFresh(queryClient, serversOptions),
      fetchFresh(queryClient, botsOptions),
      fetchFresh(queryClient, assignmentsOptions),
    ]);
  }

  const openedEditServer = useRef(false);
  useEffect(() => {
    if (!editServerId || openedEditServer.current) return;
    const server = servers.find((item) => item.id === editServerId);
    if (!server) return;
    openedEditServer.current = true;
    startEditing(server);
  }, [editServerId, servers]);

  useEffect(() => {
    // BroadcastChannel instead of window.opener messaging: provider login
    // pages with COOP sever the opener link, but the channel is origin-scoped
    // and unaffected.
    const channel = new BroadcastChannel(MCP_OAUTH_CHANNEL);
    channel.onmessage = (event: MessageEvent) => {
      if ((event.data as { type?: string } | null)?.type !== "mcp-oauth-complete") return;
      setOauthPending(null);
      void refresh().catch(() => undefined);
    };
    return () => channel.close();
  }, [queries]);

  function toggleBot(id: string) {
    setSelectedBotIds((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  }

  const duplicateNames = new Set(
    envRows
      .filter(
        (row, index) =>
          row.name &&
          envRows.some(
            (other, otherIndex) =>
              otherIndex !== index && envName(other.name) === envName(row.name),
          ),
      )
      .map((row) => row.name),
  );

  function resetForm() {
    setEditing(null);
    setName("");
    setEndpoint("");
    setNetworkId(null);
    setNetworkOAuthOrigins("");
    setSecret("");
    setHeaderName("Authorization");
    setHeaderValue("");
    setOauthClientId("");
    setOauthClientSecret("");
    setOauthAuthorizationServer("");
    setOauthScope("");
    setOauthParams("");
    setCommand("");
    setArgs("");
    setEnvRows([emptyEnvRow()]);
    setSelectedBotIds([]);
    setShareWithAll(true);
  }

  /** Stored values are never sent back to the client, so a blank one keeps what is stored. */
  function startEditing(server: McpServer) {
    resetForm();
    setError(null);
    setEditing(server);
    setName(server.name);
    setTransport(server.transport);
    setEndpoint(server.endpoint ?? "");
    setNetworkId(server.networkId ?? null);
    setNetworkOAuthOrigins((server.networkOAuthOrigins ?? []).join("\n"));
    setCommand(server.command ?? "");
    setArgs(server.args.join(" "));
    setHeaderName(server.headerKeys[0] ?? "Authorization");
    const rows = [
      ...server.envKeys.map((name) => ({ ...emptyEnvRow(), name })),
      ...server.fileKeys.map((name) => ({ ...emptyEnvRow(), name, file: true })),
    ];
    if (rows.length > 0) setEnvRows(rows);
  }

  async function saveServer() {
    if (transport === "stdio" && duplicateNames.size > 0) return;
    if (!editing && !sharing && selectedBotIds.length > 0 && !assignmentsReady) return;
    setError(null);
    if (!name.trim()) {
      setError(t`Add a server name.`);
      return;
    }
    if (transport !== "stdio" && !endpoint.trim()) {
      setError(t`Add an HTTPS server URL.`);
      return;
    }
    if (transport === "stdio" && !command.trim()) {
      setError(t`Add a stdio command.`);
      return;
    }
    setSaving(true);
    try {
      const slug = deriveMcpSlug(name);
      const headers = {
        ...Object.fromEntries((editing?.headerKeys ?? []).map((key) => [key, ""])),
        ...(headerValue.trim()
          ? { [headerName.trim() || "Authorization"]: headerValue.trim() }
          : {}),
      };
      const oauthBase = oauthClientId.trim()
        ? {
            clientId: oauthClientId.trim(),
            clientSecret: oauthClientSecret || undefined,
            scope: oauthScope.trim() || undefined,
            authorizationParams: oauthParams.trim() || undefined,
          }
        : undefined;
      const envEntries = (file: boolean) =>
        Object.fromEntries(
          envRows
            .filter((row) => row.name && row.file === file)
            .map((row) => [row.name, row.value]),
        );
      const config =
        transport === "stdio"
          ? {
              slug,
              name: name.trim(),
              transport,
              command: command.trim(),
              // Untouched arguments keep their boundaries, spaces included.
              args:
                editing && args === editing.args.join(" ")
                  ? editing.args
                  : args.split(/\s+/).filter(Boolean),
              env: envEntries(false),
              files: envEntries(true),
              secret: secret || undefined,
              oauthClient: oauthBase
                ? {
                    ...oauthBase,
                    authorizationServer: oauthAuthorizationServer.trim(),
                  }
                : undefined,
              enabled: true,
            }
          : {
              slug,
              name: name.trim(),
              transport,
              endpoint: endpoint.trim(),
              networkId,
              networkOAuthOrigins: networkId ? networkOAuthOrigins.split(/\s+/).filter(Boolean).map(value => new URL(value).origin) : [],
              headers,
              secret: secret || undefined,
              oauthClient: oauthBase,
              enabled: true,
            };
      if (editing) {
        await rpc.mcp.servers.update({
          id: editing.id,
          config: {
            ...config,
            slug: editing.slug,
            description: editing.description,
            enabled: editing.enabled,
          },
        });
        await refresh();
        resetForm();
        return;
      }
      const created = await rpc.mcp.servers.create({ ...config, allMicos: sharing });
      // One upsert per agent: never rewrite an agent's other servers from a stale snapshot.
      const failed = sharing ? [] : await grantNewMcpServerAccess(rpc, created.id, selectedBotIds);
      await refresh();
      // The server exists now; keep the form from creating it a second time.
      resetForm();
      if (failed.length > 0) setError(t`Could not update agent access`);
    } catch (err) {
      setError(errorText(err, editing ? t`Could not save` : t`Could not add MCP server`));
    } finally {
      setSaving(false);
    }
  }

  function updateEnvRow(id: number, patch: Partial<EnvRow>) {
    setEnvRows((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }

  async function connectOAuth(server: McpServer) {
    setError(null);
    setOauthPending(server.id);
    try {
      const result = await connectMcpOauth(server.id, rpc);
      if (result !== "cancelled") setOauthPending(null);
      await refresh();
      if (result === "connected") return;
      if (result === "already_connected") {
        setError(t`This server is already connected. Disconnect it first to authorize again.`);
        return;
      }
      if (result === "authorization_not_requested") {
        setError(t`This server did not request browser authorization.`);
        return;
      }
      setOauthPending((current) => (current === server.id ? null : current));
    } catch (err) {
      setError(errorText(err, t`Could not start OAuth`));
      setOauthPending(null);
    }
  }

  async function toggleAssignment(server: McpServer, botId: string) {
    if (!assignmentsReady) return;
    setError(null);
    const current = botAssignments[botId] ?? [];
    const assigned = current.some((entry) => entry.serverId === server.id);
    const next = assigned
      ? current.filter((entry) => entry.serverId !== server.id)
      : [...current, { serverId: server.id, allowAllTools: true, allowedTools: [] }];
    try {
      const updated = await rpc.mcp.assignments.replace({
        botId,
        assignments: next,
      });
      await writeSaved(queryClient, assignmentsOptions.queryKey, (all) => [
        ...(all ?? []).filter((entry) => entry.botId !== botId),
        ...updated,
      ]);
    } catch (err) {
      setError(errorText(err, t`Could not update agent access`));
    }
  }

  async function shareServer(server: McpServer, allMicos: boolean) {
    if (!assignmentsReady || sharingId) return;
    setError(null);
    setSharingId(server.id);
    try {
      const assigned = new Set(
        Object.entries(botAssignments)
          .filter(([, list]) => list.some((entry) => entry.serverId === server.id))
          .map(([botId]) => botId),
      );
      const { failed } = await setMcpServerShared(rpc, server.id, allMicos, assigned, bots.map((bot) => bot.id));
      await refresh();
      if (failed.length > 0) setError(t`Could not update agent access`);
    } catch (err) {
      setError(errorText(err, t`Could not update agent access`));
    } finally {
      setSharingId(null);
    }
  }

  async function shareWithProjects(server: McpServer, accountWide: boolean) {
    if (!account || !server.allMicos || sharingId) return;
    setSharingId(server.id);
    setError(null);
    try {
      await rpc.mcp.servers.share({ id: server.id, allMicos: true, accountWide, revision: server.revision });
      await refresh();
    } catch (reason) {
      setError(errorText(reason, t`Could not update agent access`));
    } finally {
      setSharingId(null);
    }
  }

  async function deleteServer(server: McpServer) {
    if (confirmingDelete !== server.id) {
      setConfirmingDelete(server.id);
      return;
    }
    setConfirmingDelete(null);
    setError(null);
    try {
      await rpc.mcp.servers.remove({ id: server.id });
      if (editing?.id === server.id) resetForm();
      await refresh();
    } catch (err) {
      setError(errorText(err, t`Could not delete MCP server`));
    }
  }

  async function testServer(server: McpServer) {
    setError(null);
    setTestingIds((current) => new Set(current).add(server.id));
    try {
      const updated = await rpc.mcp.servers.test({ id: server.id });
      await writeSaved(queryClient, serversOptions.queryKey, (current) =>
        (current ?? []).map((item) => (item.id === updated.id ? updated : item)),
      );
      if (updated.health.status === "ok") {
        toast.success(t`${updated.name} is running`);
      } else if (updated.health.status === "error") {
        toast.error(t`${updated.name} is not working`);
      }
    } catch (err) {
      setError(errorText(err, t`Could not test MCP server`));
    } finally {
      setTestingIds((current) => {
        const next = new Set(current);
        next.delete(server.id);
        return next;
      });
    }
  }

  async function disconnectOAuth(server: McpServer) {
    setError(null);
    try {
      setOauthPending(server.id);
      await rpc.mcp.oauth.disconnect({ serverId: server.id });
      await refresh();
    } catch (err) {
      setError(errorText(err, t`Could not disconnect OAuth`));
    } finally {
      setOauthPending(null);
    }
  }

  const content = (
    <>
        {shownError ? (
          <p
            role="alert"
            className="mx-6 mt-5 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
          >
            {shownError}
          </p>
        ) : null}
        <div className={`grid min-h-0 grid-cols-1 gap-5 lg:grid-cols-2 ${embedded ? "" : "rk-scroll overflow-y-auto p-6"}`}>
          <Card className="self-start">
            <CardHeader>
              <CardTitle>{editing ? editing.name : <Trans>Add server</Trans>}</CardTitle>
            </CardHeader>
            <CardContent>
              <FieldGroup className="gap-4">
                <Field>
                  <FieldLabel htmlFor="mcp-name">
                    <Trans>Server name</Trans>
                  </FieldLabel>
                  <Input
                    id="mcp-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Mobbin"
                  />
                </Field>
                <Tabs
                  value={transport}
                  onValueChange={(value) => setTransport(value as McpTransport)}
                >
                  <TabsList className="w-full">
                    <TabsTrigger value="streamable_http">HTTP</TabsTrigger>
                    <TabsTrigger value="sse">SSE</TabsTrigger>
                    <TabsTrigger value="stdio">STDIO</TabsTrigger>
                  </TabsList>
                </Tabs>
                {transport === "stdio" ? (
                  <>
                    <Field>
                      <FieldLabel htmlFor="mcp-command">
                        <Trans>Command</Trans>
                      </FieldLabel>
                      <Input
                        id="mcp-command"
                        value={command}
                        onChange={(e) => setCommand(e.target.value)}
                        placeholder="/opt/mcp-server"
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="mcp-args">
                        <Trans>Arguments</Trans>
                      </FieldLabel>
                      <Input
                        id="mcp-args"
                        value={args}
                        onChange={(e) => setArgs(e.target.value)}
                        placeholder="--stdio"
                      />
                    </Field>
                  </>
                ) : (
                  <Field>
                    <FieldLabel htmlFor="mcp-endpoint">
                      <Trans>Server URL</Trans>
                    </FieldLabel>
                    <Input
                      id="mcp-endpoint"
                      type="url"
                      autoComplete="off"
                      value={endpoint}
                      onChange={(e) => setEndpoint(e.target.value)}
                      placeholder="https://api.mobbin.com/mcp"
                    />
                  </Field>
                )}
                {transport !== "stdio" ? <Field>
                  <FieldLabel><Trans>Network</Trans></FieldLabel>
                  <div className="flex flex-wrap gap-2" role="group" aria-label={t`MCP network`}>
                    <Toggle pressed={networkId === null} onPressedChange={() => setNetworkId(null)}><Trans>Server default</Trans></Toggle>
                    {(networksQuery.data?.connections ?? []).map(network => <Toggle key={network.id}
                      pressed={networkId === network.id} onPressedChange={() => setNetworkId(network.id)}>{network.name}</Toggle>)}
                  </div>
                  <p className="text-sm text-muted-foreground"><Trans>A Tailscale MCP must use its full server.tailnet.ts.net URL. Its Micos need permission for both the network and the MCP.</Trans></p>
                  {networkId && !networksQuery.data?.connections.some(network => network.id === networkId) ? <p role="status" className="text-sm"><Trans>The saved private network is unavailable. Its binding is preserved.</Trans></p> : null}
                </Field> : null}
                <Disclosure
                  className="group rounded-xl border border-border"
                  summary={<Trans>Advanced</Trans>}
                  summaryClassName="w-full flex items-center justify-between px-3 py-2.5 text-sm text-foreground"
                >
                  <div className="space-y-4 border-t border-border p-3">
                    {networkId ? <Field>
                      <FieldLabel htmlFor="mcp-private-oauth"><Trans>Additional private OAuth origins</Trans></FieldLabel>
                      <Textarea id="mcp-private-oauth" value={networkOAuthOrigins} onChange={event => setNetworkOAuthOrigins(event.target.value)} placeholder="https://login.tail123.ts.net" />
                      <p className="text-sm text-muted-foreground"><Trans>Optional. One origin per line, only when this MCP uses a separate sign-in server inside the same tailnet.</Trans></p>
                    </Field> : null}
                    <Field>
                      <FieldLabel htmlFor="mcp-secret">
                        <Trans>Access token (optional)</Trans>
                      </FieldLabel>
                      <Input
                        id="mcp-secret"
                        type="password"
                        autoComplete="new-password"
                        value={secret}
                        onChange={(e) => setSecret(e.target.value)}
                        placeholder={t`Stored encrypted`}
                      />
                    </Field>
                    {transport === "stdio" ? (
                      <Field>
                        <FieldTitle>
                          <Trans>Environment variables</Trans>
                        </FieldTitle>
                        {envRows.map((row) => (
                          <Field
                            key={row.id}
                            orientation="horizontal"
                            data-invalid={duplicateNames.has(row.name) || undefined}
                            className="grid grid-cols-[.7fr_1fr_auto_auto] items-start gap-2"
                          >
                            <Input
                              aria-label={t`Name`}
                              aria-invalid={duplicateNames.has(row.name) || undefined}
                              aria-describedby={
                                duplicateNames.has(row.name) ? `mcp-env-error-${row.id}` : undefined
                              }
                              autoComplete="off"
                              className={row.file ? "col-span-2" : undefined}
                              value={row.name}
                              onChange={(e) =>
                                updateEnvRow(row.id, {
                                  name: envName(e.target.value),
                                })
                              }
                              placeholder="API_KEY"
                            />
                            {row.file ? null : (
                              <Input
                                aria-label={t`Value`}
                                type={row.value.includes("{{oauth.") ? "text" : "password"}
                                autoComplete={
                                  row.value.includes("{{oauth.") ? "off" : "new-password"
                                }
                                value={row.value}
                                onChange={(e) =>
                                  updateEnvRow(row.id, {
                                    value: e.target.value,
                                  })
                                }
                                placeholder={t`Stored encrypted`}
                              />
                            )}
                            <Toggle
                              variant="outline"
                              size="sm"
                              pressed={row.file}
                              onPressedChange={(file) => updateEnvRow(row.id, { file })}
                            >
                              <Trans>File</Trans>
                            </Toggle>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              aria-label={t`Remove`}
                              onClick={() =>
                                setEnvRows((rows) =>
                                  rows.length > 1
                                    ? rows.filter((item) => item.id !== row.id)
                                    : [emptyEnvRow()],
                                )
                              }
                            >
                              <X />
                            </Button>
                            {row.file ? (
                              <Textarea
                                aria-label={t`Value`}
                                autoComplete="off"
                                spellCheck={false}
                                className="col-span-full min-h-24 font-mono text-xs"
                                value={row.value}
                                onChange={(e) =>
                                  updateEnvRow(row.id, {
                                    value: e.target.value,
                                  })
                                }
                              />
                            ) : null}
                            {duplicateNames.has(row.name) ? (
                              <FieldError id={`mcp-env-error-${row.id}`} className="col-span-full">
                                <Trans>Each name can be used once.</Trans>
                              </FieldError>
                            ) : null}
                          </Field>
                        ))}
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          className="self-start"
                          onClick={() => setEnvRows((rows) => [...rows, emptyEnvRow()])}
                        >
                          <Trans>Add</Trans>
                        </Button>
                        {oauthClientId.trim() ? (
                          <p className="text-xs text-muted-foreground">
                            <Trans>Use {oauthEnvReference} for the access token.</Trans>
                          </p>
                        ) : null}
                      </Field>
                    ) : (
                      <div className="grid grid-cols-[.7fr_1fr] gap-2">
                        <Input
                          aria-label={t`Header name`}
                          value={headerName}
                          onChange={(e) => setHeaderName(e.target.value)}
                        />
                        <Input
                          aria-label={t`Header value`}
                          type="password"
                          autoComplete="new-password"
                          value={headerValue}
                          onChange={(e) => setHeaderValue(e.target.value)}
                          placeholder={t`Optional header value`}
                        />
                      </div>
                    )}
                    <Field>
                      <FieldLabel htmlFor="mcp-oauth-client-id">
                        <Trans>OAuth client ID (optional)</Trans>
                      </FieldLabel>
                      <Input
                        id="mcp-oauth-client-id"
                        autoComplete="off"
                        value={oauthClientId}
                        onChange={(e) => setOauthClientId(e.target.value)}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="mcp-oauth-client-secret">
                        <Trans>OAuth client secret (optional)</Trans>
                      </FieldLabel>
                      <Input
                        id="mcp-oauth-client-secret"
                        type="password"
                        autoComplete="new-password"
                        value={oauthClientSecret}
                        onChange={(e) => setOauthClientSecret(e.target.value)}
                        placeholder={t`Stored encrypted`}
                      />
                    </Field>
                    {oauthClientId.trim() ? (
                      <>
                        {transport === "stdio" ? (
                          <Field>
                            <FieldLabel htmlFor="mcp-oauth-authorization-server">
                              <Trans>Authorization server</Trans>
                            </FieldLabel>
                            <Input
                              id="mcp-oauth-authorization-server"
                              type="url"
                              autoComplete="off"
                              value={oauthAuthorizationServer}
                              onChange={(e) => setOauthAuthorizationServer(e.target.value)}
                              placeholder="https://accounts.google.com"
                            />
                          </Field>
                        ) : null}
                        <Field>
                          <FieldLabel htmlFor="mcp-oauth-scope">
                            <Trans>Scopes (optional)</Trans>
                          </FieldLabel>
                          <Input
                            id="mcp-oauth-scope"
                            autoComplete="off"
                            value={oauthScope}
                            onChange={(e) => setOauthScope(e.target.value)}
                            placeholder="openid email"
                          />
                        </Field>
                        <Field>
                          <FieldLabel htmlFor="mcp-oauth-params">
                            <Trans>Authorization parameters (optional)</Trans>
                          </FieldLabel>
                          <Input
                            id="mcp-oauth-params"
                            autoComplete="off"
                            value={oauthParams}
                            onChange={(e) => setOauthParams(e.target.value)}
                            placeholder="access_type=offline&prompt=consent"
                          />
                        </Field>
                        <Field>
                          <FieldLabel htmlFor="mcp-oauth-redirect-uri">
                            <Trans>Redirect URI</Trans>
                          </FieldLabel>
                          <Input
                            id="mcp-oauth-redirect-uri"
                            readOnly
                            value={mcpOAuthRedirectUri()}
                            onFocus={(e) => e.target.select()}
                          />
                        </Field>
                      </>
                    ) : null}
                  </div>
                </Disclosure>
                {bots.length > 0 && !editing ? (
                  <Field>
                    <FieldTitle>
                      <Trans>Micos:</Trans>
                    </FieldTitle>
                    {networkId ? null : (
                      <label className="flex items-center justify-between gap-3 text-sm">
                        <span>
                          <Trans>All Micos</Trans>
                          <span className="block text-xs text-muted-foreground">
                            <Trans>Every Mico can use this server. Turn it off to choose which ones.</Trans>
                          </span>
                        </span>
                        <Switch
                          aria-label={t`All Micos`}
                          checked={shareWithAll}
                          onCheckedChange={setShareWithAll}
                        />
                      </label>
                    )}
                    {sharing ? null : (
                      <div className="flex flex-wrap gap-1.5">
                        {bots.map((bot) => {
                          const selected = selectedBotIds.includes(bot.id);
                          return (
                            <Button
                              key={bot.id}
                              type="button"
                              variant={selected ? "default" : "outline"}
                              size="xs"
                              aria-pressed={selected}
                              disabled={!assignmentsReady}
                              onClick={() => toggleBot(bot.id)}
                            >
                              {selected ? <Check aria-hidden="true" /> : null}
                              {bot.name}
                            </Button>
                          );
                        })}
                      </div>
                    )}
                  </Field>
                ) : null}
              </FieldGroup>
              <Button
                type="button"
                className="mt-5 w-full"
                disabled={
                  saving ||
                  (transport === "stdio" && duplicateNames.size > 0) ||
                  (!editing && !sharing && selectedBotIds.length > 0 && !assignmentsReady)
                }
                onClick={() => void saveServer()}
              >
                {editing ? (
                  saving ? (
                    <Trans>Saving…</Trans>
                  ) : (
                    <Trans>Save</Trans>
                  )
                ) : saving ? (
                  <Trans>Adding…</Trans>
                ) : (
                  <Trans>Add server</Trans>
                )}
              </Button>
              {editing ? (
                <Button
                  type="button"
                  variant="outline"
                  className="mt-2 w-full"
                  disabled={saving}
                  onClick={resetForm}
                >
                  <Trans>Cancel</Trans>
                </Button>
              ) : null}
            </CardContent>
          </Card>
          <div>
            {onManageAccount && (
              <section className="mb-5 rounded-xl bg-muted/50 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-medium">{t`Account connections`}</h2>
                  <Button variant="ghost" size="sm" onClick={onManageAccount}>{t`Manage in Account`}</Button>
                </div>
                {shared.length ? shared.map(server => (
                  <div key={server.id} className="mt-2 flex flex-wrap items-baseline justify-between gap-1 text-sm">
                    <span className="min-w-0 break-words font-medium">{server.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {servers.some(local => local.slug === server.slug)
                        ? t`The project connection takes priority.`
                        : t`Shared from Account`}
                    </span>
                  </div>
                )) : <p className="mt-1 text-xs text-muted-foreground">{t`Share a connection from Account to use it in all your projects.`}</p>}
              </section>
            )}
            <h2 className="text-[15px] font-medium text-foreground">
              <Trans>Configured servers</Trans>
            </h2>
            <div className="mt-3 space-y-2">
              {servers.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border p-5 text-sm text-muted-foreground">
                  <Trans>No MCP servers yet.</Trans>
                </p>
              ) : (
                servers.map((server) => {
                  const statusText = oauthStatusText(server);
                  return (
                    <Card key={server.id} size="sm">
                      <CardContent>
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-foreground">{server.name}</span>
                          <Badge variant="secondary" className="uppercase">
                            {server.transport.replace("_", " ")}
                          </Badge>
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {server.endpoint ?? server.command ?? server.slug}
                        </p>
                        <McpServerHealthLine
                          health={server.health}
                          checking={testingIds.has(server.id)}
                        />
                        {statusText ? (
                          <p
                            className={`mt-1.5 text-[11px] ${server.oauthStatus === "reconnect" ? "text-warning" : "text-muted-foreground"}`}
                          >
                            {statusText}
                          </p>
                        ) : null}
                        <div className="mt-3 space-y-2">
                          {server.networkId ? null : (
                          <label className="flex items-center justify-between gap-3 text-sm">
                            <span>
                              <Trans>All Micos</Trans>
                              {server.allMicos ? (
                                <span className="block text-xs text-muted-foreground">
                                  {account ? t`Available to your Micos in Account.` : t`Available to all your Micos here.`}
                                </span>
                              ) : null}
                            </span>
                            <Switch
                              size="sm"
                              aria-label={t`All Micos`}
                              checked={server.allMicos}
                              disabled={!assignmentsReady || sharingId === server.id}
                              onCheckedChange={(checked) => void shareServer(server, checked)}
                            />
                          </label>
                          )}
                          {account && server.allMicos && !server.networkId && server.transport !== "stdio" ? (
                            <label className="flex min-h-11 items-center justify-between gap-3 rounded-lg bg-muted/50 p-3 text-sm">
                              <span className="min-w-0">
                                <span className="font-medium">{t`Include all my projects`}</span>
                                <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                                  {t`My Micos in current and future projects can use these tools. A project connection with the same ID takes priority.`}
                                </span>
                              </span>
                              <Switch size="sm" aria-label={t`Include all my projects`} checked={server.accountWide === true}
                                disabled={sharingId !== null} onCheckedChange={checked => void shareWithProjects(server, checked)} />
                            </label>
                          ) : null}
                          {server.allMicos ? null : (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[11px] text-muted-foreground">
                                <Trans>Micos:</Trans>
                              </span>
                              {bots.map((bot) => {
                                const assigned = (botAssignments[bot.id] ?? []).some(
                                  (entry) => entry.serverId === server.id,
                                );
                                return (
                                  <Button
                                    key={bot.id}
                                    type="button"
                                    variant={assigned ? "default" : "outline"}
                                    size="xs"
                                    aria-pressed={assigned}
                                    disabled={!assignmentsReady}
                                    onClick={() => void toggleAssignment(server, bot.id)}
                                  >
                                    {assigned ? <Check aria-hidden="true" /> : null}
                                    {bot.name}
                                  </Button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                        <div className="mt-3 flex flex-wrap gap-2">
                          {server.transport !== "stdio" || server.oauthClientId ? (
                            <>
                              <Button
                                type="button"
                                size="sm"
                                disabled={oauthPending === server.id}
                                onClick={() => void connectOAuth(server)}
                              >
                                {oauthActionLabel(server, oauthPending === server.id)}
                              </Button>
                              {server.oauthStatus !== "none" ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  disabled={oauthPending === server.id}
                                  onClick={() => void disconnectOAuth(server)}
                                >
                                  <Trans>Disconnect</Trans>
                                </Button>
                              ) : null}
                            </>
                          ) : null}
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => startEditing(server)}
                          >
                            <Trans>Edit</Trans>
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={
                              testingIds.has(server.id) || server.health.status === "installing"
                            }
                            onClick={() => void testServer(server)}
                          >
                            {testingIds.has(server.id) ? (
                              <>
                                <LoaderCircle aria-hidden="true" className="animate-spin" />
                                <Trans>Testing…</Trans>
                              </>
                            ) : (
                              <Trans>Test connection</Trans>
                            )}
                          </Button>
                          <Button
                            type="button"
                            variant={confirmingDelete === server.id ? "destructive" : "outline"}
                            size="sm"
                            className="ms-auto"
                            onClick={() => void deleteServer(server)}
                          >
                            {confirmingDelete === server.id ? (
                              <Trans>Confirm delete</Trans>
                            ) : (
                              <Trans>Delete</Trans>
                            )}
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })
              )}
            </div>
          </div>
        </div>
    </>
  );
  if (embedded) return <ExpandedSettings>{content}</ExpandedSettings>;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[calc(100dvh-2rem)] w-[calc(100dvw-2rem)] max-w-[960px] flex-col gap-0 overflow-hidden rounded-2xl bg-card p-0 sm:max-w-[960px]"
      >
        <DialogHeader className="flex-row items-center justify-between border-b border-border px-6 py-5">
          <DialogTitle className="text-heading2 text-foreground">
            <Trans>MCP servers</Trans>
          </DialogTitle>
          <DialogClose render={<Button variant="ghost" size="icon-sm" aria-label={t`Close MCP servers`} />}>
            <X />
          </DialogClose>
        </DialogHeader>
        <ExpandedSettings>{content}</ExpandedSettings>
      </DialogContent>
    </Dialog>
  );
}
