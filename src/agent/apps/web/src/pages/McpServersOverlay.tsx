import { t } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { McpRemoteEndpointSchema, type McpServer, type McpTransport } from "@mycellios/contracts";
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
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { LoadingSkeleton } from "../components/LoadingSkeleton";
import { McpServerHealthLine } from "../components/McpServerHealthLine";
import { connectMcpOauth, MCP_OAUTH_CHANNEL, mcpOAuthRedirectUri } from "../lib/mcp-connect";
import { grantNewMcpServerAccess } from "../lib/mcp-grant-access";
import { fetchFresh, useSpaceQueries, writeSaved } from "../lib/query";
import { useSpaceRpc } from "../lib/space-rpc";
import { useServerMicoAccess } from "../lib/use-mico-access";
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

function publicEndpoint(value: string) {
  if (!/^https:\/\/[^/]/i.test(value) || /[\s\\?#"{}]/.test(value)) return null;
  return McpRemoteEndpointSchema.safeParse(value).success ? new URL(value) : null;
}

function manualEndpoint(value: string) {
  return !/[\s"{}]/.test(value) && McpRemoteEndpointSchema.safeParse(value).success;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Import only the declarative HTTP subset. Never put the raw clipboard in form state. */
function parseServerPaste(text: string) {
  if (text.length > 32768) return null;
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(root) || Object.keys(root).length !== 1 || !isObject(root.mcpServers)) return null;
  const entries = Object.entries(root.mcpServers);
  const entry = entries[0];
  if (entries.length !== 1 || !entry) return null;
  const [name, server] = entry;
  if (!/^[a-z0-9][a-z0-9_. -]{0,119}$/i.test(name) || !isObject(server)) return null;
  if (Object.keys(server).some((key) => !["url", "type", "headers"].includes(key))) return null;
  if (server.type !== undefined && server.type !== "http") return null;
  if (typeof server.url !== "string" || !publicEndpoint(server.url)) return null;
  const headers = server.headers === undefined ? {} : server.headers;
  if (!isObject(headers) || Object.keys(headers).length > 1) return null;
  // JSON.parse silently overwrites duplicate keys. Count members outside strings before accepting.
  const members = text.replace(/"(?:[^"\\]|\\.)*"/g, "").split(":").length - 1;
  if (members !== 2 + Object.keys(server).length + Object.keys(headers).length) return null;
  const header = Object.entries(headers)[0];
  if (!header) return { name, url: server.url, token: "" };
  const [key, value] = header;
  if (key.toLowerCase() !== "authorization" || typeof value !== "string") return null;
  const token = /^Bearer +([a-z0-9._~+/-]+=*)$/i.exec(value)?.[1];
  if (!token || token.length > 16384 || name.includes(token) || server.url.includes(token))
    return null;
  return { name, url: server.url, token };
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

/** Keep reading and keyboard order in sync with the layout in both hosts. */
function ServerLayout({
  embedded,
  form,
  children,
}: {
  embedded: boolean;
  form: ReactNode;
  children: ReactNode;
}) {
  return embedded ? (
    <div className="grid min-w-0 grid-cols-1 gap-6">
      {children}
      {form}
    </div>
  ) : (
    <div className="rk-scroll grid min-h-0 auto-rows-max grid-cols-1 gap-5 overflow-y-auto p-6 lg:grid-cols-2">
      {form}
      {children}
    </div>
  );
}

export function McpServersOverlay({
  onClose,
  editServerId,
  onFormStateChange,
  onRequestLeave,
  embedded = false,
}: {
  onClose: () => void;
  /** Opens with this server's form, as an import's setup checklist does. */
  editServerId?: string;
  onFormStateChange?: (state: { busy: boolean; dirty: boolean }) => void;
  onRequestLeave?: (next: () => void) => void;
  embedded?: boolean;
}) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const [editing, setEditing] = useState<McpServer | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<Pick<
    McpServer,
    "id" | "revision"
  > | null>(null);
  const deleting = (server: McpServer) =>
    confirmingDelete?.id === server.id && confirmingDelete.revision === server.revision;
  const [selectedBotIds, setSelectedBotIds] = useState<string[]>([]);
  // A new connector is shared with every Mico unless the person limits it.
  const [shareWithAll, setShareWithAll] = useState(true);
  const [transport, setTransport] = useState<McpTransport>("streamable_http");
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [importedToken, setImportedToken] = useState(false);
  const [tokenRevision, setTokenRevision] = useState(0);
  const [invalidPaste, setInvalidPaste] = useState(false);
  const savePending = useRef(false);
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
  const [committing, setCommitting] = useState(false);
  const [saving, setSaving] = useState(false);
  const oauthInFlight = useRef(new Set<string>());
  const [oauthPending, setOauthPending] = useState<ReadonlySet<string>>(() => new Set());
  const [testingIds, setTestingIds] = useState<Set<string>>(() => new Set());
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const networksQuery = useQuery({
    queryKey: [...queries.bots.list.key(), "tailscale-connections"],
    queryFn: () => rpc.tailscale.list(),
  });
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
  const access = useServerMicoAccess(serversQuery);
  const bots = access.micos;
  const assignmentsReady = access.ready && access.busyKey === null;
  const servers = serversQuery.data ?? [];
  // A private-network server is never shared: it needs its own assignment and network grant.
  const sharing = shareWithAll && !networkId;
  const quickAdd = !editing && transport === "streamable_http" && !networkId;
  const suggestedName = quickAdd
    ? publicEndpoint(endpoint.trim())?.hostname.slice(0, 120)
    : undefined;
  // Keep manual HTTP setups (e.g. self-hosted loopback) on their original save-only path.
  const manual = quickAdd && !suggestedName && manualEndpoint(endpoint.trim());
  const autoConnect = quickAdd && !manual && !headerValue.trim() && !oauthClientId.trim();
  const shownError = invalidPaste
    ? t`Paste an HTTPS URL without credentials or query parameters, or JSON for one HTTP server with an optional Bearer token.`
    : (error ?? access.error);

  function clearImportedToken() {
    if (!importedToken) return;
    setSecret("");
    setImportedToken(false);
  }

  function changeEndpoint(value: string) {
    if (value !== endpoint) clearImportedToken();
    if (quickAdd && (!name || name === suggestedName)) {
      setName(publicEndpoint(value.trim())?.hostname.slice(0, 120) ?? "");
    }
    setEndpoint(value);
    setInvalidPaste(false);
    setError(null);
  }

  function pasteEndpoint(text: string) {
    const value = text.trim();
    const validUrl = publicEndpoint(value) || ((!quickAdd || advanced) && manualEndpoint(value));
    if (validUrl) {
      changeEndpoint(value);
      return;
    }
    const parsed = quickAdd && parseServerPaste(value);
    if (
      !parsed ||
      headerValue ||
      oauthClientId ||
      oauthClientSecret ||
      (secret && !importedToken)
    ) {
      setInvalidPaste(true);
      return;
    }
    changeEndpoint(parsed.url);
    setName(parsed.name);
    setSecret(parsed.token);
    setImportedToken(Boolean(parsed.token));
    setTokenRevision((revision) => revision + 1);
  }

  /** Reads everything again with requests sent after a change. */
  async function refresh() {
    await Promise.all([
      fetchFresh(queryClient, serversOptions),
      fetchFresh(queryClient, queries.bots.list.queryOptions()),
      fetchFresh(queryClient, queries.mcp.assignments.all.queryOptions()),
    ]);
  }

  // Compare to the visible, non-secret edit defaults. A stored secret is never loaded.
  const dirty = Boolean(
    name !== (editing?.name ?? "") ||
      endpoint !== (editing?.endpoint ?? "") ||
      networkId !== (editing?.networkId ?? null) ||
      networkOAuthOrigins !== (editing?.networkOAuthOrigins ?? []).join("\n") ||
      headerName !== (editing?.headerKeys[0] ?? "Authorization") ||
      secret ||
      headerValue ||
      oauthClientId ||
      oauthClientSecret ||
      oauthAuthorizationServer ||
      oauthScope ||
      oauthParams ||
      command !== (editing?.command ?? "") ||
      args !== (editing?.args.join(" ") ?? "") ||
      (editing && transport !== editing.transport) ||
      selectedBotIds.length ||
      !shareWithAll ||
      envRows.some((row) => row.value) ||
      envRows
        .filter((row) => row.name && !row.file)
        .map((row) => row.name)
        .join("\n") !== (editing?.envKeys ?? []).join("\n") ||
      envRows
        .filter((row) => row.name && row.file)
        .map((row) => row.name)
        .join("\n") !== (editing?.fileKeys ?? []).join("\n"),
  );
  useEffect(() => {
    onFormStateChange?.({ busy: committing, dirty });
  }, [committing, dirty, onFormStateChange]);
  useEffect(() => () => onFormStateChange?.({ busy: false, dirty: false }), [onFormStateChange]);

  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (embedded && editing) nameInput.current?.focus();
  }, [embedded, editing]);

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
      // Another window may have finished. Only our own request can release its button.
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
    setTransport("streamable_http");
    setAdvanced(false);
    setImportedToken(false);
    setInvalidPaste(false);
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
    if (savePending.current || invalidPaste) return;
    if (transport === "stdio" && duplicateNames.size > 0) return;
    if (!editing && !sharing && selectedBotIds.length > 0 && !assignmentsReady) return;
    setError(null);
    if (quickAdd && !suggestedName && !manual) {
      setError(t`Add an HTTPS server URL.`);
      return;
    }
    const serverName = name.trim() || suggestedName;
    if (!serverName) {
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
    savePending.current = true;
    setSaving(true);
    setCommitting(true);
    let saved = false;
    try {
      const slug = deriveMcpSlug(serverName);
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
              name: serverName,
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
              name: serverName,
              transport,
              endpoint: endpoint.trim(),
              networkId,
              networkOAuthOrigins: networkId
                ? networkOAuthOrigins
                    .split(/\s+/)
                    .filter(Boolean)
                    .map((value) => new URL(value).origin)
                : [],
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
      // Commit the confirmed creation before any fallible follow-up or browser navigation.
      saved = true;
      resetForm();
      await writeSaved(queryClient, serversOptions.queryKey, (current) => [
        ...(current ?? []).filter((item) => item.id !== created.id),
        created,
      ]);
      const failed = sharing ? [] : await grantNewMcpServerAccess(rpc, created.id, selectedBotIds);
      // Keep duplicate submissions disabled, but allow navigation during OAuth and probes.
      setCommitting(false);
      let shouldTest = autoConnect && Boolean(secret);
      if (autoConnect && !secret && beginOAuthAction(created.id)) {
        try {
          const result = await connectMcpOauth(created.id, rpc);
          shouldTest = result === "connected" || result === "authorization_not_requested";
        } catch {
          setError(t`Could not start OAuth`);
        } finally {
          endOAuthAction(created.id);
        }
      }
      const refreshed = await refresh().then(
        () => true,
        () => false,
      );
      if (shouldTest) await testServer(created);
      if (!refreshed) setError(t`Server saved. Could not refresh the list.`);
      if (failed.length > 0) setError(t`Could not update agent access`);
    } catch (err) {
      const fallback = editing ? t`Could not save` : t`Could not add MCP server`;
      if (saved) setError(t`Server saved. Could not refresh the list.`);
      else
        setError(secret || headerValue || oauthClientSecret ? fallback : errorText(err, fallback));
    } finally {
      savePending.current = false;
      setCommitting(false);
      setSaving(false);
    }
  }

  function updateEnvRow(id: number, patch: Partial<EnvRow>) {
    setEnvRows((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }

  function beginOAuthAction(id: string) {
    if (oauthInFlight.current.has(id)) return false;
    oauthInFlight.current.add(id);
    setOauthPending(new Set(oauthInFlight.current));
    return true;
  }

  function endOAuthAction(id: string) {
    oauthInFlight.current.delete(id);
    setOauthPending(new Set(oauthInFlight.current));
  }

  async function connectOAuth(server: McpServer) {
    if (!beginOAuthAction(server.id)) return;
    setError(null);
    try {
      const result = await connectMcpOauth(server.id, rpc);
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
    } catch (err) {
      setError(errorText(err, t`Could not start OAuth`));
    } finally {
      endOAuthAction(server.id);
    }
  }

  async function deleteServer(server: McpServer) {
    if (!deleting(server)) {
      setConfirmingDelete({ id: server.id, revision: server.revision });
      return;
    }
    setConfirmingDelete(null);
    setError(null);
    try {
      await rpc.mcp.servers.remove({ id: server.id, revision: server.revision });
      if (editing?.id === server.id) resetForm();
      await refresh();
    } catch (err) {
      setError(errorText(err, t`Could not delete MCP server`));
      await refresh().catch(() => undefined);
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
      setError(
        server.hasSecret || secret
          ? t`Could not test MCP server`
          : errorText(err, t`Could not test MCP server`),
      );
    } finally {
      setTestingIds((current) => {
        const next = new Set(current);
        next.delete(server.id);
        return next;
      });
    }
  }

  async function disconnectOAuth(server: McpServer) {
    if (!beginOAuthAction(server.id)) return;
    setError(null);
    try {
      await rpc.mcp.oauth.disconnect({ serverId: server.id });
      await refresh();
    } catch (err) {
      setError(errorText(err, t`Could not disconnect OAuth`));
    } finally {
      endOAuthAction(server.id);
    }
  }

  const content = (
    <>
      {shownError ? (
        <p
          role="alert"
          className={
            embedded
              ? "mb-4 wrap-anywhere text-sm text-destructive"
              : "mx-6 mt-5 rounded-xl border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive"
          }
        >
          {shownError}
        </p>
      ) : null}
      <ServerLayout
        embedded={embedded}
        form={
          <Card
            className={
              embedded
                ? "@container min-w-0 gap-0 overflow-visible rounded-none bg-transparent py-0 ring-0"
                : "min-w-0 self-start"
            }
          >
            {embedded ? (
              <h2 className="rk-settings-heading wrap-anywhere">
                {editing ? editing.name : <Trans>Add server</Trans>}
              </h2>
            ) : (
              <CardHeader>
                <CardTitle>{editing ? editing.name : <Trans>Add server</Trans>}</CardTitle>
              </CardHeader>
            )}
            <CardContent className={embedded ? "px-0" : undefined}>
              <FieldGroup className="gap-4">
                {transport !== "stdio" ? (
                  <Field>
                    <FieldLabel htmlFor="mcp-endpoint">
                      <Trans>Server URL</Trans>
                    </FieldLabel>
                    <Input
                      id="mcp-endpoint"
                      type="url"
                      autoComplete="off"
                      value={endpoint}
                      onChange={(e) => {
                        const value = e.target.value;
                        if (/^\s*(?:\{|\[)/.test(value)) pasteEndpoint(value);
                        else changeEndpoint(value);
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        pasteEndpoint(event.dataTransfer.getData("text/plain"));
                      }}
                      onPaste={(event) => {
                        event.preventDefault();
                        pasteEndpoint(event.clipboardData.getData("text/plain"));
                      }}
                      aria-invalid={invalidPaste}
                      placeholder={
                        quickAdd ? t`Paste an HTTPS URL or MCP JSON` : "https://example.org/mcp"
                      }
                    />
                  </Field>
                ) : null}
                <Field>
                  <FieldLabel htmlFor="mcp-name">
                    <Trans>Server name</Trans>
                  </FieldLabel>
                  <Input
                    ref={nameInput}
                    id="mcp-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={suggestedName || t`Server name`}
                  />
                </Field>
                <Disclosure
                  collapsibleInSettings={!editing}
                  open={advanced}
                  onOpenChange={setAdvanced}
                  className="group rounded-xl border border-border"
                  summary={
                    importedToken && secret ? (
                      <Trans>Advanced · Access token included</Trans>
                    ) : (
                      <Trans>Advanced</Trans>
                    )
                  }
                  summaryClassName="w-full flex items-center justify-between px-3 py-2.5 text-sm text-foreground"
                >
                  <div className="space-y-4 border-t border-border p-3">
                    <Tabs
                      value={transport}
                      onValueChange={(value) => {
                        clearImportedToken();
                        setInvalidPaste(false);
                        setTransport(value as McpTransport);
                      }}
                    >
                      <TabsList
                        aria-label={t`Connection`}
                        className={
                          embedded
                            ? "rk-mcp-transport w-full group-data-horizontal/tabs:h-auto"
                            : "w-full"
                        }
                      >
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
                    ) : null}
                    {transport !== "stdio" ? (
                      <Field>
                        <FieldLabel>
                          <Trans>Network</Trans>
                        </FieldLabel>
                        <fieldset
                          className="flex min-w-0 flex-wrap gap-2"
                          aria-label={t`MCP network`}
                        >
                          <Toggle
                            pressed={networkId === null}
                            onPressedChange={() => setNetworkId(null)}
                          >
                            <Trans>Server default</Trans>
                          </Toggle>
                          {(networksQuery.data?.connections ?? []).map((network) => (
                            <Toggle
                              key={network.id}
                              pressed={networkId === network.id}
                              onPressedChange={() => {
                                clearImportedToken();
                                setNetworkId(network.id);
                              }}
                            >
                              {network.name}
                            </Toggle>
                          ))}
                        </fieldset>
                        <p className="text-sm text-muted-foreground">
                          <Trans>
                            A Tailscale MCP must use its full server.tailnet.ts.net URL. Its Micos
                            need permission for both the network and the MCP.
                          </Trans>
                        </p>
                        {networkId &&
                        !networksQuery.data?.connections.some(
                          (network) => network.id === networkId,
                        ) ? (
                          <p role="status" className="text-sm">
                            <Trans>
                              The saved private network is unavailable. Its binding is preserved.
                            </Trans>
                          </p>
                        ) : null}
                      </Field>
                    ) : null}
                    {networkId ? (
                      <Field>
                        <FieldLabel htmlFor="mcp-private-oauth">
                          <Trans>Additional private OAuth origins</Trans>
                        </FieldLabel>
                        <Textarea
                          id="mcp-private-oauth"
                          value={networkOAuthOrigins}
                          onChange={(event) => setNetworkOAuthOrigins(event.target.value)}
                          placeholder="https://login.tail123.ts.net"
                        />
                        <p className="text-sm text-muted-foreground">
                          <Trans>
                            Optional. One origin per line, only when this MCP uses a separate
                            sign-in server inside the same tailnet.
                          </Trans>
                        </p>
                      </Field>
                    ) : null}
                    <Field>
                      <FieldLabel htmlFor="mcp-secret">
                        <Trans>Access token (optional)</Trans>
                      </FieldLabel>
                      <Input
                        key={tokenRevision}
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
                            className={
                              embedded
                                ? "grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-2 @max-[560px]:[&>:not(button)]:col-span-full @min-[560px]:grid-cols-[minmax(0,.7fr)_minmax(0,1fr)_auto_auto]"
                                : "grid grid-cols-[.7fr_1fr_auto_auto] items-start gap-2"
                            }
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
                          className="min-w-0 self-start"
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
                      <div
                        className={
                          embedded
                            ? "grid grid-cols-1 gap-3 @min-[560px]:grid-cols-2"
                            : "grid gap-2"
                        }
                      >
                        <div className="grid min-w-0 gap-2">
                          {embedded && (
                            <FieldLabel htmlFor="mcp-header-name">{t`Header name`}</FieldLabel>
                          )}
                          <Input
                            id="mcp-header-name"
                            aria-label={t`Header name`}
                            value={headerName}
                            onChange={(e) => setHeaderName(e.target.value)}
                          />
                        </div>
                        <div className="grid min-w-0 gap-2">
                          {embedded && (
                            <FieldLabel htmlFor="mcp-header-value">{t`Header value`}</FieldLabel>
                          )}
                          <Input
                            id="mcp-header-value"
                            aria-label={t`Header value`}
                            type="password"
                            autoComplete="new-password"
                            value={headerValue}
                            onChange={(e) => setHeaderValue(e.target.value)}
                            placeholder={t`Optional header value`}
                          />
                        </div>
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
                {!editing && (!networkId || bots.length > 0) ? (
                  <Field>
                    <FieldTitle>
                      <Trans>Micos:</Trans>
                    </FieldTitle>
                    {networkId ? null : (
                      <label
                        htmlFor="mcp-share-all"
                        className="flex items-center justify-between gap-3 text-sm"
                      >
                        <span>
                          <Trans>All Micos</Trans>
                          <span className="block text-xs text-muted-foreground">
                            <Trans>
                              Every Mico can use this server. Turn it off to choose which ones.
                            </Trans>
                          </span>
                        </span>
                        <Switch
                          id="mcp-share-all"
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
                className="mt-5 w-full pointer-coarse:min-h-11"
                disabled={
                  saving ||
                  invalidPaste ||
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
                ) : autoConnect ? (
                  <Trans>Add and connect</Trans>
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
        }
      >
        <div className="min-w-0">
          <h2 className="rk-settings-heading text-[15px] font-medium text-foreground">
            <Trans>Configured servers</Trans>
          </h2>
          <div
            data-slot={embedded ? "settings-group-content" : undefined}
            className={embedded ? "divide-y divide-border" : "mt-3 space-y-2"}
          >
            {embedded && serversQuery.isPending ? (
              <LoadingSkeleton rows={1} layout="settings" className="py-3" />
            ) : embedded && !serversQuery.data ? null : servers.length === 0 ? (
              <p
                className={
                  embedded
                    ? "p-3 text-sm text-muted-foreground"
                    : "rounded-xl border border-dashed border-border p-5 text-sm text-muted-foreground"
                }
              >
                <Trans>No MCP servers yet.</Trans>
              </p>
            ) : (
              servers.map((server) => {
                const statusText = oauthStatusText(server);
                return (
                  <Card
                    key={server.id}
                    size="sm"
                    className={
                      embedded ? "rounded-none bg-transparent ring-0 wrap-anywhere" : undefined
                    }
                  >
                    <CardContent className={embedded ? "px-0" : undefined}>
                      <div
                        className={
                          embedded
                            ? "flex flex-wrap items-center justify-between gap-2"
                            : "flex items-center justify-between"
                        }
                      >
                        <span className="min-w-0 break-all font-medium text-foreground">
                          {server.name}
                        </span>
                        <Badge variant="secondary" className="uppercase">
                          {server.transport === "streamable_http" ? "HTTP" : server.transport}
                        </Badge>
                      </div>
                      <p className="mt-1 break-all text-xs text-muted-foreground">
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
                          <label
                            htmlFor={`mcp-share-${server.id}`}
                            className="flex min-h-11 items-center justify-between gap-3 text-sm"
                          >
                            <span className="min-w-0">
                              <Trans>All Micos by default</Trans>
                              {server.allMicos && bots.length > 0 ? (
                                <span className="block text-xs text-muted-foreground">
                                  <Trans>
                                    Exceptions apply only to the listed Micos. They do not affect
                                    other projects or new Micos.
                                  </Trans>
                                </span>
                              ) : null}
                            </span>
                            <Switch
                              id={`mcp-share-${server.id}`}
                              size="sm"
                              aria-label={`${t`All Micos by default`} · ${server.name}`}
                              checked={server.allMicos}
                              disabled={
                                !assignmentsReady || (!server.enabled && !server.allMicos) || saving
                              }
                              onCheckedChange={(checked) => {
                                setError(null);
                                access.setShared(server.id, checked);
                              }}
                            />
                          </label>
                        )}
                        {bots.length > 0 ? (
                          <fieldset
                            aria-label={server.name}
                            className="flex flex-wrap items-center gap-1.5"
                          >
                            <span className="text-[11px] text-muted-foreground">
                              <Trans>Micos:</Trans>
                            </span>
                            {bots.map((bot) => {
                              const permission = access.accessFor(bot.id, server.id);
                              const allowed = permission !== "none";
                              return (
                                <Button
                                  key={bot.id}
                                  type="button"
                                  variant={allowed ? "default" : "outline"}
                                  size="xs"
                                  className={
                                    embedded
                                      ? "h-auto min-h-9 max-w-full whitespace-normal wrap-anywhere py-1"
                                      : "h-auto min-h-8 max-w-full whitespace-normal py-1"
                                  }
                                  aria-pressed={allowed}
                                  aria-busy={access.busyKey === `${bot.id}:${server.id}`}
                                  disabled={
                                    !assignmentsReady || (!server.enabled && !allowed) || saving
                                  }
                                  onClick={() => {
                                    setError(null);
                                    access.setAllowed(bot.id, server.id, !allowed);
                                  }}
                                >
                                  {allowed ? <Check aria-hidden="true" /> : null}
                                  <span className="min-w-0 break-words">
                                    {bot.name}
                                    {permission === "limited" ? (
                                      <>
                                        {" "}
                                        ·{" "}
                                        <Trans>
                                          Selected tools only. Turning access back on grants all
                                          tools.
                                        </Trans>
                                      </>
                                    ) : null}
                                  </span>
                                </Button>
                              );
                            })}
                          </fieldset>
                        ) : null}
                      </div>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {(server.transport !== "stdio" && !server.hasSecret) ||
                        server.oauthClientId ||
                        server.oauthStatus !== "none" ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              disabled={oauthPending.has(server.id)}
                              onClick={() => void connectOAuth(server)}
                            >
                              {oauthActionLabel(server, oauthPending.has(server.id))}
                            </Button>
                            {server.oauthStatus !== "none" ? (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={oauthPending.has(server.id)}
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
                          disabled={saving}
                          onClick={() =>
                            onRequestLeave
                              ? onRequestLeave(() => startEditing(server))
                              : startEditing(server)
                          }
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
                          variant={deleting(server) ? "destructive" : "outline"}
                          size="sm"
                          className="ms-auto"
                          onClick={() => void deleteServer(server)}
                        >
                          {deleting(server) ? <Trans>Confirm delete</Trans> : <Trans>Delete</Trans>}
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              })
            )}
          </div>
        </div>
      </ServerLayout>
    </>
  );
  if (embedded) return <ExpandedSettings>{content}</ExpandedSettings>;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[calc(100dvh-2rem)] w-[calc(100dvw-2rem)] max-w-[960px] flex-col gap-0 overflow-hidden rounded-2xl bg-card p-0 sm:max-w-[960px]"
      >
        <DialogHeader className="flex-row items-center justify-between border-b border-border px-6 py-5">
          <DialogTitle className="text-heading2 text-foreground">
            <Trans>MCP servers</Trans>
          </DialogTitle>
          <DialogClose
            render={<Button variant="ghost" size="icon-sm" aria-label={t`Close MCP servers`} />}
          >
            <X />
          </DialogClose>
        </DialogHeader>
        <ExpandedSettings>{content}</ExpandedSettings>
      </DialogContent>
    </Dialog>
  );
}
