import { LoadingSkeleton } from "../components/LoadingSkeleton";
import { TailscaleConnections } from "./TailscaleConnections";
import { XReplies } from "./XReplies";
import { SharedComposioRetired } from "./SharedComposioRetired";
import {
  BUILTIN_CONNECTOR,
  BUILTIN_INTEGRATIONS,
  builtinConnection,
  builtinServers,
  integrationCatalog,
  type BuiltinIntegration,
} from "./marketplace/builtin-integrations";
import { BuiltinDetailConnected } from "./marketplace/BuiltinDetailConnected";
import { BuiltinConnectBody } from "./marketplace/BuiltinConnectBody";
import {
  connectBuiltinIntegration,
  removeBuiltinAccount,
  renameBuiltinAccount,
  type BuiltinConnectOptions,
} from "../lib/connect-builtin-integration";
import {
  appCategory,
  appDescription,
  appPriority,
  appSearchTerms,
  COMPOSIO_APPS,
  composioAppForQuery,
  groupByCategory,
  loadComposioApps,
  matches,
  providerGroup,
  searchComposioApps,
  type ComposioApp,
} from "./marketplace/catalog";
import { CategoryName, ConnectorIcon } from "./marketplace/parts";
import { focusInlineEditor } from "../lib/focus-input";
import { useSpaceRpc } from "../lib/space-rpc";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import type {
  CapabilityInstall,
  McpServer,
  Connection,
  ConnectionCatalogItem,
  IntegrationCatalogResult,
  IntegrationCatalogSurface,
} from "@mycellios/contracts";
import { CONNECTION_LABEL_MAX_LENGTH } from "@mycellios/contracts";
import {
  CONNECTION_CATALOG_PAGE_SIZE,
  catalogItemAccounts,
  type CatalogAttempt,
  catalogItemKey,
  connectCatalogItem,
  startCatalogAttempt,
  humanizeToolName,
  isCatalogItemConnected,
} from "@mycellios/core";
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
  Disclosure,
  Input,
  NativeSelect,
  NativeSelectOption,
} from "@mycellios/ui-web";
import { queryOptions, skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, Plus, Search } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { IntegrationSetup } from "../components/integrations/IntegrationSetup";
import { connectedAppMarks } from "../lib/connected-apps";
import { optionalCatalogFeedProbe } from "../lib/optional-catalog-feed";
import { fetchFresh, useSpaceQueries, writeSaved } from "../lib/query";

import { errorText } from "../lib/user-error";

type SourceKind = "treg" | "executor" | "mcp" | "api" | "graphql";

const NO_CATALOG: ConnectionCatalogItem[] = [];
const COMPOSIO_PAGE = 40;
const NO_MCP: import("@mycellios/contracts").McpServer[] = [];
const NO_CONNECTIONS: Connection[] = [];
const NO_SOURCES: CapabilityInstall[] = [];

/** "GMAIL_SEND_EMAIL" under Gmail reads as "Send email": the app is already the page title. */
function toolLabel(name: string, item: ConnectionCatalogItem) {
  const prefix = `${item.slug}_`;
  const bare = name.toLowerCase().startsWith(prefix.toLowerCase())
    ? name.slice(prefix.length)
    : name;
  return humanizeToolName(bare);
}

function markConnected(
  items: ConnectionCatalogItem[],
  connectorId: string,
  slug: string,
  connected: boolean,
) {
  return items.map((entry) =>
    entry.connectorId === connectorId && entry.slug === slug ? { ...entry, connected } : entry,
  );
}

/** The first read after completion can still omit the account or show it as pending.
 * Prefer fresh identity details and explicit revocations once the server has them. */
function withVerifiedAccount(
  rows: Connection[],
  verified: Connection,
  previous: readonly Connection[] = NO_CONNECTIONS,
) {
  if (rows.some((row) => row.id === verified.id && row.status !== "pending")) return rows;
  const existing = previous.filter(
    (row) =>
      row.connectorId === verified.connectorId &&
      row.provider === verified.provider &&
      row.status === "connected" &&
      row.id !== verified.id &&
      !rows.some((next) => next.id === row.id),
  );
  return [...rows.filter((row) => row.id !== verified.id), ...existing, verified];
}

function accountSignature(accounts: readonly Connection[]) {
  return JSON.stringify(
    accounts.map(({ id, status, identity, displayName, createdAt, revokeRevision }) => [
      id,
      revokeRevision,
      status,
      identity?.label,
      displayName,
      createdAt,
    ]),
  );
}

function DisconnectConfirmation({
  name,
  request,
  onCancel,
  onConfirm,
}: {
  name: string;
  request: { opener: HTMLButtonElement };
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  // A second pointer press can focus the opener again without remounting this panel.
  useLayoutEffect(() => {
    if (request.opener.isConnected) cancel.current?.focus();
  }, [request]);
  return (
    <fieldset
      className="rk-disconnect-confirm w-full min-w-0 space-y-2 pt-2 text-sm"
      data-testid="connection-disconnect-confirmation"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }}
    >
      <legend className="break-words font-medium">
        <Trans>Disconnect {name}</Trans>
      </legend>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" variant="ghost" ref={cancel} onClick={onCancel}>
          <Trans>Cancel</Trans>
        </Button>
        <Button type="button" size="sm" variant="destructive" onClick={onConfirm}>
          <Trans>Confirm disconnect</Trans>
        </Button>
      </div>
    </fieldset>
  );
}

export function PluginsOverlay({
  onConnectedAppsChange,
  onOpenMcp,
  onOpenWhatsAppLink,
  onStartChat,
  activeBotId,
  initialIntegration,
  onInitialIntegrationOpened,
}: {
  onConnectedAppsChange?: (apps: ReturnType<typeof connectedAppMarks>) => void;
  onClose: () => void;
  onOpenMcp?: () => void;
  /** Opens the WhatsApp linked-device settings (Messaging). */
  onOpenWhatsAppLink?: () => void;
  /** Starts a new conversation with an example request in the composer; omitted when no Mico is available. */
  onStartChat?: (prompt: string) => void;
  activeBotId?: string;
  /** Slug of the app whose page opens first (a link from the public integration guides). */
  initialIntegration?: string | undefined;
  /** Called once that page was opened (or the slug is not an app), so the link is not applied again. */
  onInitialIntegrationOpened?: (() => void) | undefined;
}) {
  const { t, i18n } = useLingui();
  const rpc = useSpaceRpc();
  const [keyApp, setKeyApp] = useState<BuiltinIntegration | null>(null);
  // Which account the key form is for: one already registered (replace its key) or a new one.
  const [keyTarget, setKeyTarget] = useState<BuiltinConnectOptions>({});
  const [appKey, setAppKey] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const discovery =
    initialIntegration === "discover-mail"
      ? t`Mail`
      : initialIntegration === "discover-calendar"
        ? t`Calendar`
        : "";
  const [query, setQuery] = useState(discovery);
  const [visibleCount, setVisibleCount] = useState(CONNECTION_CATALOG_PAGE_SIZE);
  // Only accounts whose label is being edited; the rest follow the saved name.
  const [labelDrafts, setLabelDrafts] = useState<Record<string, string>>({});
  const [sourceKind, setSourceKind] = useState<SourceKind | null>(null);
  const [sourceName, setSourceName] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [credential, setCredential] = useState("");
  const [authType, setAuthType] = useState<"none" | "bearer" | "header">("bearer");
  const [authName, setAuthName] = useState("x-api-key");
  const [pending, setPending] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [sourceHint, setSourceHint] = useState<string | null>(null);
  const [catalogFeedQuery, setCatalogFeedQuery] = useState("");
  const [catalogFeedResults, setCatalogFeedResults] = useState<IntegrationCatalogResult[]>([]);
  const [catalogFeedError, setCatalogFeedError] = useState<string | null>(null);
  const [catalogFeedPending, setCatalogFeedPending] = useState(false);
  const [catalogFeedSearched, setCatalogFeedSearched] = useState(false);
  const [detailKey, setDetailKey] = useState<{
    connectorId: string;
    slug: string;
  } | null>(null);
  const connectionAttempt = useRef<CatalogAttempt | null>(null);
  const [browserSignIn, setBrowserSignIn] = useState<{
    attempt: CatalogAttempt;
    id: string;
    revision?: string;
  } | null>(null);
  const builtinSignIn = useRef<AbortController | null>(null);
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const mcpOptions = queries.mcp.servers.list.queryOptions();
  const mcpQuery = useQuery(mcpOptions);
  const mcpServers = mcpQuery.data ?? NO_MCP;
  const mcpError = mcpQuery.error ? errorText(mcpQuery.error, t`Could not load MCP servers`) : null;
  async function loadIntegrations() {
    // The catalog call reconciles connection rows, so list them after it settles.
    const catalog = rpc.connections.catalog({});
    const [items, installs, rows, catalogFeed] = await Promise.all([
      catalog,
      rpc.capabilities.list(),
      catalog.catch(() => undefined).then(() => rpc.connections.list()),
      optionalCatalogFeedProbe(rpc.capabilities.catalogSearch({ query: "" })),
    ]);
    return {
      catalog: items,
      connections: rows,
      sources: installs.filter(
        (install) => install.kind === "mcp" || install.kind === "api" || install.kind === "graphql",
      ),
      catalogFeedEnabled: catalogFeed.enabled,
    };
  }
  const integrationsOptions = queryOptions({
    queryKey: [...queries.connections.catalog.queryKey({ input: {} }), "integrations"],
    queryFn: loadIntegrations,
  });
  const integrations = useQuery(integrationsOptions);
  const catalogLoaded = integrations.data !== undefined;
  const loading = !catalogLoaded && integrations.isFetching;
  const managedCatalog = integrations.data?.catalog ?? NO_CATALOG;
  const catalog = useMemo(() => integrationCatalog(managedCatalog, mcpServers), [managedCatalog, mcpServers]);
  const connections = integrations.data?.connections ?? NO_CONNECTIONS;
  const sources = integrations.data?.sources ?? NO_SOURCES;
  const catalogFeedEnabled = integrations.data?.catalogFeedEnabled ?? false;
  // A failed refresh is shown even over what was cached, so stale apps never pass as current.
  const loadError = integrations.error
    ? errorText(integrations.error, t`Could not load integrations`)
    : null;
  // Built-in apps are MCP servers, not managed connections: they have no account or tool queries.
  const managedDetailKey = detailKey && detailKey.connectorId !== BUILTIN_CONNECTOR ? detailKey : null;
  const toolsQuery = useQuery(
    queries.connections.tools.queryOptions({
      input: managedDetailKey
        ? { connectorId: managedDetailKey.connectorId, provider: managedDetailKey.slug }
        : skipToken,
    }),
  );
  const tools = (managedDetailKey && toolsQuery.data) || [];
  const accountsQuery = useQuery(
    queries.connections.accounts.queryOptions({
      input: managedDetailKey
        ? { connectorId: managedDetailKey.connectorId, provider: managedDetailKey.slug }
        : skipToken,
    }),
  );
  const detailAccounts = managedDetailKey
    ? catalogItemAccounts(accountsQuery.data ?? connections, managedDetailKey)
    : NO_CONNECTIONS;
  const signature = accountSignature(detailAccounts);
  const [removal, setRemoval] = useState<{
    detail: typeof managedDetailKey;
    owner: typeof rpc;
    signature: string;
    accountId: string | null;
    opener: HTMLButtonElement;
  } | null>(null);
  const revoking = useRef(false);
  const confirmation =
    removal &&
    removal.owner === rpc &&
    removal.detail === managedDetailKey &&
    removal.signature === signature &&
    !pending &&
    !editingAccountId &&
    !accountsQuery.isError
      ? removal
      : null;
  useEffect(() => {
    if (removal && !confirmation) setRemoval(null);
  }, [removal, confirmation]);
  const toolsLoading = managedDetailKey !== null && toolsQuery.isPending && toolsQuery.isFetching;

  function updateIntegrations(
    update: (
      current: NonNullable<typeof integrations.data>,
    ) => NonNullable<typeof integrations.data>,
  ) {
    return writeSaved(queryClient, integrationsOptions.queryKey, (current) =>
      update(
        current ?? {
          catalog: NO_CATALOG,
          connections: NO_CONNECTIONS,
          sources: NO_SOURCES,
          catalogFeedEnabled: false,
        },
      ),
    );
  }

  function accountOptions(row: Pick<Connection, "connectorId" | "provider">) {
    return queries.connections.accounts.queryOptions({
      input: { connectorId: row.connectorId, provider: row.provider },
    });
  }

  /** Reads integrations again with requests sent after a change. */
  async function refresh(verified?: Connection) {
    if (verified) {
      const { queryKey, queryFn } = accountOptions(verified);
      void fetchFresh(queryClient, {
        queryKey,
        queryFn: async (context) =>
          withVerifiedAccount(await queryFn(context), verified, queryClient.getQueryData(queryKey)),
      }).catch(() => undefined);
    } else {
      // A failed batch may already have removed some grants. Keep retry disabled
      // until the account list, not just the catalog, has caught up.
      const queryKey = queries.connections.accounts.key();
      await queryClient.cancelQueries({ queryKey });
      await queryClient.invalidateQueries({ queryKey });
    }
    void fetchFresh(queryClient, mcpOptions).catch(() => undefined);
    await fetchFresh(queryClient, {
      queryKey: integrationsOptions.queryKey,
      queryFn: async () => {
        const fresh = await loadIntegrations();
        if (!verified) return fresh;
        return {
          ...fresh,
          connections: withVerifiedAccount(fresh.connections, verified, connections),
        };
      },
    });
  }

  function refreshTools() {
    void queryClient.invalidateQueries({
      queryKey: queries.connections.tools.key(),
    });
  }

  useEffect(() => {
    return () => {
      connectionAttempt.current?.controller.abort();
      builtinSignIn.current?.abort();
    };
  }, [rpc, queries]);

  useEffect(() => {
    if (catalogLoaded) onConnectedAppsChange?.(connectedAppMarks(catalog, connections));
  }, [catalog, catalogLoaded, connections, onConnectedAppsChange]);

  const detailItem = useMemo(() => {
    if (!detailKey) return null;
    return (
      catalog.find(
        (entry) => entry.connectorId === detailKey.connectorId && entry.slug === detailKey.slug,
      ) ?? null
    );
  }, [catalog, detailKey]);

  const openedInitial = useRef<string | null>(null);
  useEffect(() => {
    if (!initialIntegration) {
      openedInitial.current = null;
      return;
    }
    if (openedInitial.current === initialIntegration || loading) return;
    openedInitial.current = initialIntegration;
    const target = catalog.find((entry) => entry.slug === initialIntegration);
    const search =
      discovery ||
      (initialIntegration === "gmail"
        ? "Gmail"
        : initialIntegration === "outlook"
          ? "Outlook"
          : initialIntegration === "googlecalendar"
            ? "Google Calendar"
            : "");
    if (!discovery && target) openDetail(target);
    else if (search) {
      closeDetail();
      setQuery(search);
    }
    onInitialIntegrationOpened?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialIntegration, loading, catalog, discovery]);

  const directoryQuery =
    query.trim() === t`Mail` ? "mail" : query.trim() === t`Calendar` ? "calendar" : query;
  const providers = useMemo(() => providerGroup(directoryQuery), [directoryQuery]);
  const visible = useMemo(
    () =>
      catalog.filter((item) =>
        providers
          ? providers.includes(item.slug)
          : matches(
              query,
              item.name,
              item.slug,
              item.connectorId,
              appDescription(item.slug),
              appSearchTerms(item.slug),
            ),
      ),
    [catalog, query, providers, i18n.locale],
  );
  // Apps that now come only through the person's own Composio account (the shared one is retired) point there.
  const composioItem = catalog.find((item) => item.slug === "composio-connect");
  // Every app Composio offers, read once when the Composio entry is on screen (its own small chunk).
  const [composioDirectory, setComposioDirectory] = useState<ComposioApp[]>([]);
  const [composioBrowse, setComposioBrowse] = useState(false);
  const [composioShown, setComposioShown] = useState(COMPOSIO_PAGE);
  const hasComposio = Boolean(composioItem);
  const [directoryFailed, setDirectoryFailed] = useState(false);
  const [retryDirectory, setRetryDirectory] = useState(0);
  useEffect(() => {
    if (!hasComposio) return;
    let live = true;
    setDirectoryFailed(false);
    void loadComposioApps()
      .then((apps) => {
        if (live) setComposioDirectory(apps);
      })
      .catch(() => {
        if (live) setDirectoryFailed(true);
      });
    return () => {
      live = false;
    };
  }, [hasComposio, retryDirectory]);
  useEffect(() => { setComposioShown(COMPOSIO_PAGE); }, [query, composioBrowse]);
  const composioMatches = useMemo(
    () => (directoryQuery.trim() ? searchComposioApps(composioDirectory, directoryQuery) : composioBrowse ? composioDirectory : []),
    [composioDirectory, directoryQuery, composioBrowse],
  );
  const composioReady = Boolean(composioItem && (composioItem.connected || itemConnected(composioItem)));
  const composioHint = useMemo(() => {
    const app = composioAppForQuery(directoryQuery);
    if (!app || !composioItem) return null;
    return visible.every((item) => item.slug === "composio-connect") ? app : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [catalog, directoryQuery, visible, connections]);
  // A focused app search replaces the generic Composio entry so the person sees one clear action.
  const listed = useMemo(
    () => (composioHint ? visible.filter((item) => item.slug !== "composio-connect") : visible),
    [visible, composioHint],
  );
  const matchingServers = mcpServers.filter(
    (server) =>
      !BUILTIN_INTEGRATIONS.some((app) => app.endpoint === server.endpoint) &&
      matches(query, server.name, server.description ?? ""),
  );
  const rendered = groupByCategory(listed, (item) => appCategory(item.slug))
    .flatMap((group) => [...group.items].sort((a, b) => appPriority(a.slug) - appPriority(b.slug)))
    .slice(0, visibleCount);

  function openDetail(item: ConnectionCatalogItem) {
    setCatalogError(null);
    setDetailKey({ connectorId: item.connectorId, slug: item.slug });
  }

  function closeDetail() {
    setDetailKey(null);
  }

  function itemConnected(item: ConnectionCatalogItem) {
    return isCatalogItemConnected(connections, item);
  }

  async function notifyAppConnected(item: ConnectionCatalogItem) {
    if (!activeBotId) return;
    await rpc.onboarding
      .appConnected({
        botId: activeBotId,
        provider: item.slug,
        connectorId: item.connectorId,
      })
      .catch(() => undefined);
  }

  async function setItemConnected(
    item: ConnectionCatalogItem,
    connected: boolean,
    verified?: Connection,
  ) {
    if (verified) {
      await writeSaved(queryClient, accountOptions(verified).queryKey, (current) =>
        withVerifiedAccount(current ?? NO_CONNECTIONS, verified, connections),
      );
    }
    return updateIntegrations((current) => ({
      ...current,
      catalog: markConnected(current.catalog, item.connectorId, item.slug, connected),
      connections: verified
        ? withVerifiedAccount(current.connections, verified)
        : current.connections,
    }));
  }

  /** Gives up a running browser sign-in (closes its window) so a key can be used instead. */
  function cancelBuiltinSignIn() { builtinSignIn.current?.abort(); }
  async function connectBuiltin(app: BuiltinIntegration, key?: string, options: BuiltinConnectOptions = {}) {
    if (pending || builtinSignIn.current || connectionAttempt.current) return;
    setPending(`${BUILTIN_CONNECTOR}:${app.slug}`);
    setSigningIn(key === undefined);
    setCatalogError(null);
    const controller = new AbortController();
    builtinSignIn.current = controller;
    try {
      const connected = await connectBuiltinIntegration(app, rpc, key, undefined, {
        ...options,
        signal: controller.signal,
      });
      if (!connected || controller.signal.aborted) return;
      setKeyApp(null); setKeyTarget({}); setAppKey("");
    } catch (err) {
      if (!controller.signal.aborted) setCatalogError(errorText(err, t`Could not connect`));
    } finally {
      if (builtinSignIn.current === controller) {
        builtinSignIn.current = null;
        setPending(null);
        setSigningIn(false);
        if (!controller.signal.aborted) void mcpQuery.refetch();
      }
    }
  }
  /** Removes one registered account, or every account of the app when none is given. Each removal drops that
   * account's saved sign-in or key, and any Mico's access to it. */
  async function disconnectBuiltin(app: BuiltinIntegration, account?: McpServer) {
    if (pending) return;
    const own = account ? [account] : builtinServers(app, mcpServers);
    if (!own.length) return;
    setPending(`uninstall:${BUILTIN_CONNECTOR}:${app.slug}`);
    setCatalogError(null);
    try { for (const server of own) await removeBuiltinAccount(rpc, server); }
    catch (err) { setCatalogError(errorText(err, t`Could not disconnect`)); }
    finally { setPending(null); void mcpQuery.refetch(); void queryClient.invalidateQueries({ queryKey: queries.mcp.assignments.all.key() }); }
  }
  async function renameBuiltin(app: BuiltinIntegration, account: McpServer, label: string) {
    if (pending) return;
    setPending(`rename:${BUILTIN_CONNECTOR}:${account.id}`);
    setCatalogError(null);
    try { await renameBuiltinAccount(app, rpc, account, label); }
    catch (err) { setCatalogError(errorText(err, t`Could not rename connection`)); }
    finally { setPending(null); void mcpQuery.refetch(); }
  }
  /** Signs in again to one account, or opens the key form for an account that is connected with a key. */
  function reconnectBuiltin(app: BuiltinIntegration, account: McpServer) {
    const { via } = builtinConnection(app, account);
    if (app.auth === "key" || via === "key") { setAppKey(""); setKeyTarget({ serverId: account.id }); setKeyApp(app); }
    else void connectBuiltin(app, undefined, { serverId: account.id });
  }
  /** Registers one more account for the app: the browser sign-in right away, or the key form for apps that take a key. */
  function addBuiltinAccount(app: BuiltinIntegration) {
    if (app.auth !== "oauth") { setAppKey(""); setKeyTarget({ addAccount: true }); setKeyApp(app); }
    else void connectBuiltin(app, undefined, { addAccount: true });
  }
  /** The request a Mico receives when someone picks an app that works through their own Composio account. */
  function askComposioApp(app: string) { return t`Connect ${app} through my Composio account.`; }
  /** An app of the Composio list: a Mico is asked to connect it, or the key dialog opens first when Composio is not connected. */
  function pickComposioApp(name: string) {
    if (composioReady) onStartChat?.(askComposioApp(name));
    else openOwnComposio();
  }
  function openOwnComposio() {
    const own = BUILTIN_INTEGRATIONS.find(app => app.slug === "composio-connect");
    if (own) { setAppKey(""); setKeyTarget({}); setKeyApp(own); }
  }

  async function connect(item: ConnectionCatalogItem) {
    if (revoking.current) return;
    if (item.connectorId === BUILTIN_CONNECTOR) {
      const app = BUILTIN_INTEGRATIONS.find(app => app.slug === item.slug)!;
      if (app.auth !== "oauth") { setAppKey(""); setKeyTarget({}); setKeyApp(app); }
      else await connectBuiltin(app);
      return;
    }
    if (builtinSignIn.current) return;
    const attempt = startCatalogAttempt(connectionAttempt.current, item);
    if (!attempt) return;
    connectionAttempt.current = attempt;
    setBrowserSignIn(null);
    const { controller, key } = attempt;
    setCatalogError(null);
    setPending(key);
    try {
      const result = await connectCatalogItem(item, connections, {
        begin: async (input) => {
          const started = await rpc.connections.begin(input, { signal: controller.signal });
          if (started.authorizationUrl && !controller.signal.aborted) {
            const grant = started.pending;
            setBrowserSignIn({
              attempt,
              id: started.connectionId,
              revision: grant?.revokeRevision,
            });
            const options = accountOptions(input);
            if (grant) {
              await writeSaved(queryClient, options.queryKey, (current) => {
                const rows = current ?? catalogItemAccounts(connections, item);
                if (controller.signal.aborted) return rows;
                return [...rows.filter((row) => row.id !== grant.id), grant];
              });
            } else {
              void fetchFresh(queryClient, options).catch(() => undefined);
            }
          }
          return started;
        },
        complete: (input) => rpc.connections.complete(input, { signal: controller.signal }),
        openUrl: (url) => window.open(url, "_blank", "noopener,noreferrer"),
        signal: controller.signal,
      });
      if (controller.signal.aborted || result.status === "aborted") return;
      if (result.status === "connected") {
        const { row } = result;
        if (row && (row.connectorId !== item.connectorId || row.provider !== item.slug)) return;
        await setItemConnected(item, true, row);
        if (controller.signal.aborted) return;
        void notifyAppConnected(item);
        await refresh(row).catch(() => undefined);
        refreshTools();
        return;
      }
      setCatalogError(
        t`Connection to ${item.name} is still pending. You can close this and check again.`,
      );
      await refresh().catch(() => undefined);
    } catch (err) {
      if (controller.signal.aborted) return;
      setCatalogError(errorText(err, t`Could not connect`));
    } finally {
      if (connectionAttempt.current === attempt) {
        connectionAttempt.current = null;
        setBrowserSignIn(null);
        setPending(null);
      }
    }
  }

  function activeSignIn(item: ConnectionCatalogItem, row?: Connection) {
    return browserSignIn &&
      row?.status === "pending" &&
      row.id === browserSignIn.id &&
      !browserSignIn.attempt.controller.signal.aborted &&
      browserSignIn.attempt.key === catalogItemKey(item) &&
      pending === browserSignIn.attempt.key
      ? browserSignIn.attempt
      : null;
  }

  async function disconnectAccounts(item: ConnectionCatalogItem, row?: Connection) {
    const live = activeSignIn(item, row);
    if (
      revoking.current ||
      builtinSignIn.current ||
      connectionAttempt.current !== live ||
      (pending && !live)
    )
      return;
    setRemoval(null);
    const first = detailAccounts[0];
    if (!first) return;
    // A cache refresh can arrive just before React paints the new accounts.
    const latest = queryClient.getQueryData(accountOptions(first).queryKey) ?? connections;
    if (accountSignature(catalogItemAccounts(latest, item)) !== signature) return;
    const targets = row ? [row] : detailAccounts;
    revoking.current = true;
    if (live) {
      // Its finally must not unlock the UI while cancellation is still in flight.
      connectionAttempt.current = null;
      setBrowserSignIn(null);
      live.controller.abort();
    }
    setCatalogError(null);
    setPending(row?.id ?? `uninstall:${catalogItemKey(item)}`);
    try {
      // A reused id must not turn Cancel into a revoke of a different sign-in.
      if (live && browserSignIn?.revision && browserSignIn.revision !== row?.revokeRevision)
        throw new Error("Accounts changed. Review them again.");
      const revisions = detailAccounts.flatMap((account) => account.revokeRevision ?? []);
      if (revisions.length && revisions.length !== detailAccounts.length)
        throw new Error("Accounts changed. Review them again.");
      for (const [index, target] of targets.entries()) {
        await rpc.connections.revoke({
          connectionId: target.id,
          ...(revisions.length ? { expectedRevisions: revisions.slice(index) } : {}),
        });
      }
      if (
        !row ||
        !detailAccounts.some((other) => other.id !== row.id && other.status === "connected")
      ) {
        await setItemConnected(item, false);
      }
      if (!row) setDetailKey((current) => (current === managedDetailKey ? null : current));
    } catch (err) {
      setCatalogError(errorText(err, t`Could not revoke connection`));
    } finally {
      // A partial failure can still have changed the accounts and available tools.
      await refresh().catch(() => undefined);
      refreshTools();
      revoking.current = false;
      setPending(null);
    }
  }

  async function renameAccount(row: Connection) {
    const displayName = (labelDrafts[row.id] ?? row.displayName).trim();
    const clearDraft = () => setLabelDrafts(({ [row.id]: _draft, ...rest }) => rest);
    if (!displayName || displayName === row.displayName) {
      clearDraft();
      setEditingAccountId(null);
      return;
    }
    setPending(`rename:${row.id}`);
    setCatalogError(null);
    try {
      const updated = await rpc.connections.rename({
        connectionId: row.id,
        displayName,
      });
      await updateIntegrations((current) => ({
        ...current,
        connections: current.connections.map((entry) =>
          entry.id === row.id ? { ...entry, displayName: updated.displayName } : entry,
        ),
      }));
      clearDraft();
      setEditingAccountId(null);
      void queryClient.invalidateQueries({ queryKey: queries.connections.accounts.key() });
    } catch (err) {
      setCatalogError(errorText(err, t`Could not rename connection`));
    } finally {
      setPending(null);
    }
  }

  function beginSource(kind: SourceKind) {
    setSourceKind(kind);
    setSourceError(null);
    setSourceHint(null);
    setSourceName(kind === "treg" ? "Treg" : kind === "executor" ? "Executor" : "");
    setSourceUrl(kind === "treg" ? "https://treg.to/mcp/" : "");
    setCredential("");
    setAuthType(kind === "treg" || kind === "executor" ? "bearer" : "none");
    setAuthName("x-api-key");
  }

  async function searchCatalogFeed() {
    setCatalogFeedError(null);
    setCatalogFeedPending(true);
    setCatalogFeedSearched(false);
    setCatalogFeedResults([]);
    try {
      const response = await rpc.capabilities.catalogSearch({
        query: catalogFeedQuery,
      });
      setCatalogFeedResults(response.results);
      setCatalogFeedSearched(true);
    } catch (err) {
      setCatalogFeedError(errorText(err, t`Could not search catalog`));
    } finally {
      setCatalogFeedPending(false);
    }
  }

  function beginCatalogSurface(
    result: IntegrationCatalogResult,
    surface: IntegrationCatalogSurface,
  ) {
    if (!surface.source || (surface.kind !== "mcp" && surface.kind !== "openapi")) return;
    setSourceKind(surface.kind === "mcp" ? "mcp" : "api");
    setSourceName(result.name);
    setSourceUrl(surface.source);
    setCredential("");
    setAuthType(surface.auth?.type ?? "none");
    setAuthName(surface.auth?.headerName ?? "x-api-key");
    setSourceHint(surface.auth?.note ?? null);
    setSourceError(null);
  }

  async function installSource() {
    if (!sourceKind) return;
    setSourceError(null);
    setPending("install-source");
    try {
      const auth = {
        type: authType,
        ...(authType === "header" ? { name: authName.trim() } : {}),
      };
      await rpc.capabilities.install({
        kind: sourceKind === "treg" || sourceKind === "executor" ? "mcp" : sourceKind,
        name:
          sourceName.trim() ||
          (sourceKind === "treg"
            ? "Treg"
            : sourceKind === "executor"
              ? "Executor"
              : sourceKind === "graphql"
                ? "GraphQL"
                : "Custom connector"),
        source: sourceUrl.trim(),
        credential: credential.trim() || undefined,
        config:
          sourceKind === "treg"
            ? { preset: "treg", auth: { type: "bearer" } }
            : sourceKind === "api"
              ? { openApi: true, auth }
              : sourceKind === "graphql"
                ? { auth }
                : {
                    preset: "custom",
                    auth: sourceKind === "executor" ? { type: "bearer" } : auth,
                  },
      });
      setCredential("");
      setSourceKind(null);
      await refresh();
    } catch (err) {
      setSourceError(errorText(err, t`Could not install connector`));
    } finally {
      setPending(null);
    }
  }

  async function removeSource(install: CapabilityInstall) {
    setPending(install.id);
    setSourceError(null);
    try {
      await rpc.capabilities.remove({ id: install.id });
      await updateIntegrations((current) => ({
        ...current,
        sources: current.sources.filter((source) => source.id !== install.id),
      }));
    } catch (err) {
      setSourceError(errorText(err, t`Could not remove connector`));
    } finally {
      setPending(null);
    }
  }

  function renderCatalogActions(item: ConnectionCatalogItem) {
    const key = catalogItemKey(item);
    const connected = itemConnected(item);
    const connecting = pending === key;
    if (connected) {
      return (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={connecting}
          onClick={(event) => {
            event.stopPropagation();
            openDetail(item);
          }}
        >
          {connecting ? <Trans>Adding…</Trans> : <Trans>Added</Trans>}
        </Button>
      );
    }
    return (
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={connecting}
        onClick={(event) => {
          event.stopPropagation();
          void connect(item);
        }}
      >
        {connecting ? <Trans>Connecting…</Trans> : <><Plus size={14} /><Trans>Connect</Trans></>}
      </Button>
    );
  }

  function renderCatalogTile(
    item: ConnectionCatalogItem,
    label: string,
    logo?: string | null,
    opts?: { tileTestId?: boolean },
  ) {
    const connected = itemConnected(item);
    const tileTestId = opts?.tileTestId !== false && connected;
    const icon = <ConnectorIcon name={label} logo={logo} />;
    const title = (
      <div className="min-w-0 flex-1 text-start">
        <div className="truncate text-[14px] font-medium text-foreground">{label}</div>
        <div className="line-clamp-2 text-[13px] leading-snug text-muted-foreground">{appDescription(item.slug) || <CategoryName category={appCategory(item.slug)} />}</div>
      </div>
    );
    return (
      <div
        key={catalogItemKey(item)}
        data-testid={tileTestId ? `connection-tile-${item.slug.toLowerCase()}` : undefined}
        className="flex min-w-0 items-center gap-3 rounded-xl px-2.5 py-2"
      >
        <button
          type="button"
          className="rk-integration-summary flex min-w-0 flex-1 items-center gap-3 rounded-xl text-start hover:bg-accent/60"
          onClick={() => openDetail(item)}
        >
          {icon}
          {title}
        </button>
        {renderCatalogActions(item)}
      </div>
    );
  }

  function renderBuiltinDetail(item: ConnectionCatalogItem) {
    const app = BUILTIN_INTEGRATIONS.find(entry => entry.slug === item.slug);
    if (!app) return null;
    return (
      <BuiltinDetailConnected
        app={app}
        servers={builtinServers(app, mcpServers)}
        busy={Boolean(pending)}
        signingIn={signingIn}
        activeBotId={activeBotId}
        onBack={closeDetail}
        onConnect={() => void connect(item)}
        onAddAccount={() => addBuiltinAccount(app)}
        onReconnect={account => reconnectBuiltin(app, account)}
        onRename={(account, label) => void renameBuiltin(app, account, label)}
        onDisconnect={account => void disconnectBuiltin(app, account)}
        onDisconnectAll={() => void disconnectBuiltin(app)}
        onOpenMcp={onOpenMcp}
        onStartChat={onStartChat}
      />
    );
  }

  function renderDetail(item: ConnectionCatalogItem) {
    if (item.connectorId === BUILTIN_CONNECTOR) return renderBuiltinDetail(item);
    const accounts = detailAccounts;
    const connectedAccounts = accounts.filter((row) => row.status === "connected");
    const pendingAccounts = accounts.filter((row) => row.status === "pending");
    const pendingCount = pendingAccounts.length;
    const key = catalogItemKey(item);
    const connecting = pending === key;
    const uninstalling = pending === `uninstall:${key}`;
    const toolCount = tools.length;
    const accountBusy = pending !== null || accountsQuery.isError;
    function askToDisconnect(opener: HTMLButtonElement, accountId: string | null) {
      setRemoval({ detail: managedDetailKey, owner: rpc, signature, accountId, opener });
    }
    function cancelDisconnect() {
      setRemoval(null);
      confirmation?.opener.focus();
    }

    function renderAccount(row: Connection) {
      const authorizing = row.status === "pending";
      const editing = editingAccountId === row.id;
      const identity = row.identity?.label;
      const createdAt = new Date(row.createdAt);
      const accountLabel = authorizing
        ? t`Authorization pending`
        : (identity ??
          (accountsQuery.isFetching && !accountsQuery.data
            ? t`Loading account…`
            : t`Account identity unavailable`));
      const customLabel = row.displayName !== item.name && row.displayName !== identity;
      return (
        <fieldset
          key={row.id}
          aria-label={accountLabel}
          className="flex min-w-0 flex-col gap-2 py-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-4"
        >
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <p className="min-w-0 break-all text-sm font-medium">{accountLabel}</p>
              {!authorizing ? (
                <span className="text-xs text-muted-foreground">
                  <Trans>Connected</Trans>
                </span>
              ) : null}
            </div>
            {authorizing && !Number.isNaN(createdAt.getTime()) ? (
              <time className="text-xs text-muted-foreground" dateTime={row.createdAt}>
                {new Intl.DateTimeFormat(i18n.locale, {
                  dateStyle: "medium",
                  timeStyle: "short",
                }).format(createdAt)}
              </time>
            ) : !editing && customLabel ? (
              <p className="break-words text-xs text-muted-foreground">{row.displayName}</p>
            ) : null}
            {editing ? (
              <Input
                ref={focusInlineEditor}
                value={labelDrafts[row.id] ?? row.displayName}
                aria-label={t`Account label`}
                maxLength={CONNECTION_LABEL_MAX_LENGTH}
                className="mt-2 h-9"
                onChange={(event) =>
                  setLabelDrafts((current) => ({ ...current, [row.id]: event.target.value }))
                }
                onBlur={() => {
                  void renameAccount(row);
                  setEditingAccountId(null);
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Enter") event.currentTarget.blur();
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setLabelDrafts(({ [row.id]: _draft, ...rest }) => rest);
                    setEditingAccountId(null);
                  }
                }}
              />
            ) : null}
          </div>
          <div className="rk-account-actions flex shrink-0 flex-wrap items-center gap-1 self-end sm:self-center">
            {!authorizing ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setEditingAccountId(row.id)}
                disabled={pending !== null}
              >
                <Trans>Rename</Trans>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={accountsQuery.isError || (pending !== null && !activeSignIn(item, row))}
              onClick={(event) => {
                if (authorizing) void disconnectAccounts(item, row);
                else askToDisconnect(event.currentTarget, row.id);
              }}
            >
              {pending === row.id ? (
                <Trans>Removing…</Trans>
              ) : authorizing ? (
                <Trans>Cancel</Trans>
              ) : (
                <Trans>Disconnect</Trans>
              )}
            </Button>
          </div>
          {confirmation?.accountId === row.id ? (
            <DisconnectConfirmation
              name={identity ?? row.displayName}
              request={confirmation}
              onCancel={cancelDisconnect}
              onConfirm={() => void disconnectAccounts(item, row)}
            />
          ) : null}
        </fieldset>
      );
    }

    return (
      <div data-testid="connection-detail" className="rk-integration-detail space-y-5">
        <div className="rk-integration-header flex items-center justify-between gap-3">
          <div className="rk-integration-identity flex min-w-0 items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="text-muted-foreground"
              aria-label={t`Back`}
              onClick={closeDetail}
            >
              <ChevronLeft />
            </Button>
            <ConnectorIcon name={item.name} logo={item.logo} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="truncate text-[17px] font-medium text-foreground">{item.name}</h1>
                <Badge variant={connectedAccounts.length ? "default" : "secondary"} data-testid="connection-status">
                  {connectedAccounts.length ? <Trans>Connected</Trans> : pendingCount ? <Trans>Authorization pending</Trans> : <Trans>Not connected</Trans>}
                </Badge>
              </div>
              {appDescription(item.slug) ? <p className="text-sm text-muted-foreground">{appDescription(item.slug)}</p> : null}
            </div>
          </div>
          {!accounts.length ? (
            <Button
              type="button"
              data-testid="connection-detail-connect"
              disabled={pending !== null}
              onClick={() => void connect(item)}
            >
              {connecting ? <Trans>Connecting…</Trans> : <Trans>Connect</Trans>}
            </Button>
          ) : null}
        </div>

        {accountsQuery.isError ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
            <p>
              <Trans>Could not load account identities.</Trans>
            </p>
            <Button variant="ghost" size="sm" onClick={() => void accountsQuery.refetch()}>
              <Trans>Retry</Trans>
            </Button>
          </div>
        ) : null}
        {onOpenWhatsAppLink && item.slug.toLowerCase() === "whatsapp" ? (
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <p className="text-muted-foreground">
              <Trans>Talk to a Mico from your own WhatsApp number through Mycellios Desktop.</Trans>
            </p>
            <Button type="button" variant="outline" size="sm" onClick={onOpenWhatsAppLink}>
              <Trans>Link WhatsApp</Trans>
            </Button>
          </div>
        ) : null}
        <section
          data-testid="connection-accounts"
          aria-label={t`Connected accounts`}
          className="space-y-1"
        >
          {connectedAccounts.map(renderAccount)}
          {!connectedAccounts.length ? (
            <p className="py-3 text-sm text-muted-foreground">
              <Trans>No connected accounts</Trans>
            </p>
          ) : null}
          {connectedAccounts.length ? (
            <Button
              type="button"
              variant="ghost"
              className="h-9 px-2 text-[14px] text-muted-foreground"
              size="sm"
              disabled={pending !== null}
              onClick={() => void connect(item)}
            >
              <Plus />
              {connecting ? <Trans>Adding…</Trans> : <Trans>Add another</Trans>}
            </Button>
          ) : null}
        </section>

        {pendingCount ? (
          <Disclosure
            data-testid="pending-connections"
            summary={
              <Plural
                value={pendingCount}
                one="# pending connection"
                other="# pending connections"
              />
            }
            summaryClassName="text-sm text-muted-foreground"
          >
            <div className="pt-2">{pendingAccounts.map(renderAccount)}</div>
          </Disclosure>
        ) : null}

        {accounts.length > 1 ? (
          <section className="space-y-2 text-sm" data-testid="connection-disconnect-all">
            <p className="text-muted-foreground">
              <Trans>Connected accounts</Trans> ({connectedAccounts.length})
              {pendingCount ? (
                <>
                  {" "}
                  ·{" "}
                  <Plural
                    value={pendingCount}
                    one="# pending connection"
                    other="# pending connections"
                  />
                </>
              ) : null}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={accountBusy}
              onClick={(event) => askToDisconnect(event.currentTarget, null)}
            >
              {uninstalling ? <Trans>Removing…</Trans> : <Trans>Disconnect all</Trans>}
            </Button>
            {confirmation?.accountId === null ? (
              <DisconnectConfirmation
                name={item.name}
                request={confirmation}
                onCancel={cancelDisconnect}
                onConfirm={() => void disconnectAccounts(item)}
              />
            ) : null}
          </section>
        ) : null}

        {toolsLoading || tools.length > 0 ? (
          <Disclosure
            data-testid="connection-tools"
            className="px-2"
            summaryClassName="text-[13px] text-muted-foreground"
            summary={
              toolsLoading ? (
                <Trans>Tools</Trans>
              ) : (
                <Plural value={toolCount} one="# tool" other="# tools" />
              )
            }
          >
            <div className="flex flex-wrap gap-1.5 pt-3">
              {tools.map((tool) => (
                <Badge
                  key={tool.name}
                  variant="secondary"
                  className="h-6 px-2.5 text-[12px] font-normal"
                  title={tool.description || undefined}
                >
                  {toolLabel(tool.name, item)}
                </Badge>
              ))}
            </div>
          </Disclosure>
        ) : null}

        <section className="space-y-2" aria-labelledby="connection-info-title" data-testid="connection-information">
          <h2 id="connection-info-title" className="text-sm font-medium"><Trans>Information</Trans></h2>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 rounded-xl border border-border bg-card p-3 text-sm">
            <dt className="text-muted-foreground"><Trans>Category</Trans></dt>
            <dd><CategoryName category={appCategory(item.slug)} /></dd>
          </dl>
        </section>
      </div>
    );
  }

  // Keep one mounted X connection (including a pending setup) while moving it
  // behind unrelated matches in both reading and keyboard order.
  const matchesX = /(?:^|\s)(?:x|twitter|@mycellios)(?:\s|$)|\b(?:x|twitter)\.com\b/i.test(query);
  const xFirst = !query.trim() || matchesX;
  const xReplies = !detailItem && !providers && <XReplies key="x-replies" onUseOwnComposio={openOwnComposio} />;

  return (
    <section className="rk-market-apps" data-testid="marketplace-apps">
      <Dialog open={keyApp !== null} onOpenChange={(open) => { if (!open && !pending) { setKeyApp(null); setKeyTarget({}); setAppKey(""); } }}>
        <DialogContent className="rk-scroll max-h-[85dvh] max-w-md overflow-y-auto">
          <DialogHeader><DialogTitle>{t`Connect`} {keyApp?.name}</DialogTitle></DialogHeader>
          {keyApp ? (
            <BuiltinConnectBody
              app={keyApp}
              busy={Boolean(pending)}
              signingIn={signingIn}
              appKey={appKey}
              error={catalogError}
              onKeyChange={setAppKey}
              onSignIn={() => void connectBuiltin(keyApp, undefined, keyTarget)}
              onCancelSignIn={cancelBuiltinSignIn}
              onSubmitKey={() => void connectBuiltin(keyApp, appKey, keyTarget)}
              onStartChat={onStartChat ? (prompt) => { setKeyApp(null); setKeyTarget({}); setAppKey(""); onStartChat(prompt); } : undefined}
              withGuide={detailItem?.connectorId !== BUILTIN_CONNECTOR}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      {!detailItem ? (
        <>
          <div className="rk-market-heading">
            <div>
              <h1>
                <Trans>Integrations</Trans>
              </h1>
              {!providers && <p>
                <Trans>Connect the tools and services your Micos work with.</Trans>
              </p>}
            </div>
          </div>
          <div className="rk-market-search">
            <div className="rk-market-search-field">
              <Search size={16} aria-hidden="true" />
              <Input
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setVisibleCount(CONNECTION_CATALOG_PAGE_SIZE);
                }}
                aria-label={t`Search`}
                placeholder={t`Search`}
              />
            </div>
            {!providers && <Button onClick={() => setAdvancedOpen(true)}>
              <Plus size={14} />
              <Trans>Add custom</Trans>
            </Button>}
          </div>
        </>
      ) : null}
      {loading ? (
        <LoadingSkeleton label={t`Loading integrations…`} className="min-h-0 flex-1 px-4 py-4" />
      ) : null}

      <div id="integration-list" hidden={loading} className="rk-market-app-list">
        {catalogError || loadError ? (
          <div className="mb-4 flex items-center gap-3">
            <p role="alert" className="text-sm text-destructive">
              {catalogError ?? loadError}
            </p>
            {!catalogLoaded || (loadError && !catalogError) ? (
              <Button variant="outline" size="sm" onClick={() => void integrations.refetch()}>
                <Trans>Retry</Trans>
              </Button>
            ) : null}
          </div>
        ) : null}

        {!detailItem ? <SharedComposioRetired rows={connections} onReconnect={openOwnComposio} /> : null}
        {xFirst ? xReplies : null}
        {!detailItem && !providers ? <TailscaleConnections onOpenMcp={onOpenMcp} /> : null}
        {!detailItem && (matchingServers.length > 0 || mcpError) ? (
          <section data-testid="registered-mcp-servers" className="mb-6">
            <div className="mb-2 flex items-center justify-between gap-3">
              <h2 className="text-sm font-medium">
                <Trans>MCP servers</Trans>
              </h2>
              {onOpenMcp ? (
                <Button variant="link" size="xs" onClick={onOpenMcp}>
                  <Trans>Manage MCP servers</Trans>
                </Button>
              ) : null}
            </div>
            {mcpError ? (
              <div role="alert" className="flex items-center gap-2 text-sm text-destructive">
                {mcpError}
                <Button variant="link" size="xs" onClick={() => void mcpQuery.refetch()}>
                  <Trans>Retry</Trans>
                </Button>
              </div>
            ) : null}
            {matchingServers.map((server) => (
                <div
                  key={server.id}
                  data-testid="registered-mcp-server"
                  className="flex min-w-0 items-center gap-3 rounded-xl px-2.5 py-2"
                >
                  <ConnectorIcon name={server.name} />
                  <span className="min-w-0 flex-1 truncate text-[15px] font-medium">
                    {server.name}
                  </span>
                  <span className="shrink-0 text-[12.5px] text-muted-foreground">
                    {!server.enabled ? (
                      <Trans>Disabled</Trans>
                    ) : server.oauthStatus === "reconnect" ? (
                      <Trans>OAuth expired</Trans>
                    ) : server.oauthStatus === "connected" ? (
                      <Trans>OAuth connected</Trans>
                    ) : server.hasSecret ? (
                      <Trans>Credential saved</Trans>
                    ) : (
                      <Trans>No auth</Trans>
                    )}
                  </span>
                </div>
              ))}
          </section>
        ) : null}

        {detailItem ? (
          renderDetail(detailItem)
        ) : (
          <>
            {composioHint && (!composioReady || composioMatches.length === 0) ? (
              <div className="rk-market-empty rk-market-hint" data-testid="composio-search-hint">
                {composioReady ? (
                  <>
                    <p><Trans>{composioHint} works through your Composio account. Ask a Mico and it will send you a link to approve it.</Trans></p>
                    {onStartChat ? <Button size="sm" onClick={() => onStartChat(askComposioApp(composioHint))} data-testid="composio-search-ask"><Trans>Ask a Mico to connect it</Trans></Button> : null}
                  </>
                ) : (
                  <>
                    <p><Trans>To use {composioHint}, connect your Composio account. Sign in once and your Micos can use it.</Trans></p>
                    <Button size="sm" onClick={openOwnComposio} data-testid="composio-search-connect"><Trans>Connect with Composio</Trans></Button>
                  </>
                )}
              </div>
            ) : null}
            {directoryFailed && hasComposio ? (
              <div role="alert" className="flex items-center justify-between gap-2">
                {t`Could not load integrations`}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setRetryDirectory((n) => n + 1)}
                >{t`Retry`}</Button>
              </div>
            ) : !loading &&
              !loadError &&
              !matchesX &&
              !composioHint &&
              !matchingServers.length &&
              !listed.length &&
              !composioMatches.length &&
              (!hasComposio || composioDirectory.length > 0) ? (
              <p className="rk-market-empty">
                <Trans>No apps match your search.</Trans>
              </p>
            ) : null}
            {groupByCategory(rendered, (item) => appCategory(item.slug)).map((group) => (
              <section className="rk-market-group" key={group.id}>
                <h2>
                  <CategoryName category={group.id} />
                  <span>{group.items.length}</span>
                </h2>
                <div className="rk-market-rows">
                  {group.items.map((item) =>
                    renderCatalogTile(item, item.name, item.logo, { tileTestId: true }),
                  )}
                </div>
              </section>
            ))}
            {composioItem && (!query.trim() || composioMatches.length > 0) && (!composioHint || composioReady) ? (
              <section className="rk-market-group" data-testid="composio-apps">
                <h2>
                  <Trans>Apps through Composio</Trans>
                  <span>
                    {query.trim()
                      ? composioMatches.length
                      : composioDirectory.length || COMPOSIO_APPS.length}
                  </span>
                </h2>
                <p className="mb-2 text-xs text-muted-foreground">
                  {composioReady ? <Trans>Click one and a Mico will send you a link to approve it.</Trans> : <Trans>Connect Composio first, then these apps work through it.</Trans>}
                </p>
                {!query.trim() && !composioBrowse ? (
                  <div className="flex flex-wrap items-center gap-2">
                    {[
                      "Gmail",
                      "Google Calendar",
                      "Outlook",
                      "Google Sheets",
                      "Slack",
                      "GitHub",
                    ].map((name) => (
                      <Button
                        key={name}
                        size="sm"
                        variant="outline"
                        data-testid="composio-app-chip"
                        disabled={composioReady && !onStartChat}
                        onClick={() => pickComposioApp(name)}>{name}</Button>
                    ))}
                    {composioDirectory.length > 0 ? (
                      <Button size="sm" variant="link" data-testid="composio-browse-all" onClick={() => setComposioBrowse(true)}>
                        <Trans>See all {composioDirectory.length} apps</Trans>
                      </Button>
                    ) : null}
                  </div>
                ) : (
                  <>
                    <div className="rk-market-rows" data-testid="composio-app-rows">
                      {composioMatches.slice(0, composioShown).map((app) => providers || composioHint ? (
                        <div key={app.slug} data-testid="composio-app-row" className="min-w-0">
                          <Button type="button" variant="ghost" className="h-11 w-full justify-between px-2"
                            disabled={composioReady && !onStartChat} onClick={() => pickComposioApp(app.name)}>
                            <span className="min-w-0 truncate font-medium">{app.name}</span>
                            <span className="text-sm text-muted-foreground"><Trans>Connect</Trans></span>
                          </Button>
                        </div>
                      ) : (
                        <div key={app.slug} data-testid="composio-app-row" className="flex min-w-0 items-center gap-3 rounded-xl px-2.5 py-2">
                          <ConnectorIcon name={app.name} logo={`https://logos.composio.dev/api/${app.slug}`} />
                          <div className="min-w-0 flex-1 truncate text-[14px] font-medium text-foreground">{app.name}</div>
                          <Button type="button" variant="secondary" size="sm" disabled={composioReady && !onStartChat}
                            onClick={() => pickComposioApp(app.name)}><Trans>Connect</Trans></Button>
                        </div>
                      ))}
                    </div>
                    {composioMatches.length > composioShown ? (
                      <Button variant="link" size="sm" data-testid="composio-show-more" onClick={() => setComposioShown((count) => count + COMPOSIO_PAGE)}>
                        <Trans>Show more</Trans>
                      </Button>
                    ) : null}
                    {!query.trim() ? (
                      <Button variant="link" size="sm" onClick={() => setComposioBrowse(false)}><Trans>Show fewer</Trans></Button>
                    ) : null}
                  </>
                )}
              </section>
            ) : null}
            {providers && (
              <Button
                variant="link"
                size="sm"
                className="min-h-11"
                onClick={() => setAdvancedOpen(true)}
              >
                <Trans>Add custom</Trans>
              </Button>
            )}
            {listed.length > rendered.length ? (
              <Button
                variant="ghost"
                onClick={() => setVisibleCount((count) => count + CONNECTION_CATALOG_PAGE_SIZE)}
              >
                <Trans>Show more</Trans>
              </Button>
            ) : null}
            <Dialog
              open={advancedOpen}
              onOpenChange={(open) => {
                setAdvancedOpen(open);
                if (!open) {
                  setSourceKind(null);
                  setSetupOpen(false);
                  setCredential("");
                  setSourceError(null);
                  setSourceHint(null);
                }
              }}
            >
              <DialogContent className="rk-scroll max-h-[85dvh] overflow-y-auto">
                <DialogHeader>
                  <DialogTitle>
                    <Trans>Add custom</Trans>
                  </DialogTitle>
                </DialogHeader>
                <div>
                  <div className="mt-4 space-y-4">
                    {catalogFeedEnabled ? (
                      <Card data-testid="integrations-catalog-feed">
                        <CardHeader>
                          <CardTitle>
                            <Trans>Search by domain</Trans>
                          </CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-3">
                          <form
                            className="flex flex-col gap-2 sm:flex-row"
                            onSubmit={(event) => {
                              event.preventDefault();
                              void searchCatalogFeed();
                            }}
                          >
                            <Input
                              value={catalogFeedQuery}
                              disabled={catalogFeedPending}
                              onChange={(event) => {
                                setCatalogFeedQuery(event.target.value);
                                setCatalogFeedResults([]);
                                setCatalogFeedError(null);
                                setCatalogFeedSearched(false);
                              }}
                              placeholder="github.com"
                              aria-label={t`Integration domain`}
                            />
                            <Button
                              type="submit"
                              variant="secondary"
                              size="sm"
                              disabled={!catalogFeedQuery.trim() || catalogFeedPending}
                            >
                              {catalogFeedPending ? (
                                <Trans>Searching…</Trans>
                              ) : (
                                <Trans>Search</Trans>
                              )}
                            </Button>
                          </form>
                          {catalogFeedError ? (
                            <p className="text-sm text-destructive">{catalogFeedError}</p>
                          ) : null}
                          {catalogFeedSearched &&
                          !catalogFeedPending &&
                          catalogFeedResults.length === 0 ? (
                            <p className="text-sm text-muted-foreground">
                              <Trans>No results</Trans>
                            </p>
                          ) : null}
                          {catalogFeedResults.map((result) => (
                            <div
                              key={`${result.domain}:${result.name}:${result.pageUrl ?? ""}`}
                              className="rounded-xl border border-border/70 p-3"
                            >
                              <div className="font-medium text-foreground">
                                {result.pageUrl ? (
                                  <a
                                    href={result.pageUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="hover:underline"
                                  >
                                    {result.name}
                                  </a>
                                ) : (
                                  result.name
                                )}
                              </div>
                              <div className="text-xs text-muted-foreground">{result.domain}</div>
                              {result.description ? (
                                <p className="mt-2 text-sm leading-5 text-muted-foreground">
                                  {result.description}
                                </p>
                              ) : null}
                              <div className="mt-3 flex flex-wrap gap-2">
                                {result.surfaces.map((surface) => {
                                  const canAdd =
                                    Boolean(surface.source) &&
                                    (surface.kind === "mcp" || surface.kind === "openapi");
                                  return (
                                    <Button
                                      key={`${result.domain}:${surface.slug}`}
                                      type="button"
                                      variant="secondary"
                                      size="sm"
                                      disabled={!canAdd}
                                      title={canAdd ? undefined : t`Manual setup required`}
                                      onClick={() => beginCatalogSurface(result, surface)}
                                    >
                                      <span>{surface.kind.toUpperCase()}</span>
                                      <span>{canAdd ? t`Add` : t`Manual`}</span>
                                    </Button>
                                  );
                                })}
                              </div>
                            </div>
                          ))}
                        </CardContent>
                      </Card>
                    ) : null}

                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      aria-expanded={setupOpen}
                      onClick={() => setSetupOpen((current) => !current)}
                    >
                      <Trans>Browse MCP servers</Trans>
                    </Button>
                    {setupOpen ? (
                      <IntegrationSetup
                        botId={activeBotId}
                        onDone={() => {
                          setSetupOpen(false);
                          void refresh().catch((err: unknown) =>
                            setCatalogError(errorText(err, t`Could not load integrations`)),
                          );
                        }}
                      />
                    ) : null}

                    <div data-testid="integrations-advanced-add" className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => beginSource("mcp")}
                      >
                        <Trans>Add MCP server</Trans>
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => beginSource("api")}
                      >
                        <Trans>Add OpenAPI</Trans>
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => beginSource("graphql")}
                      >
                        <Trans>Add GraphQL</Trans>
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => beginSource("executor")}
                      >
                        <Trans>Add Executor</Trans>
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => beginSource("treg")}
                      >
                        <Trans>Add Treg</Trans>
                      </Button>
                    </div>

                    {sourceError ? <p className="text-sm text-destructive">{sourceError}</p> : null}

                    {sourceKind ? (
                      <Card>
                        <CardHeader>
                          <CardTitle>
                            {sourceKind === "treg" ? (
                              <Trans>Connect Treg</Trans>
                            ) : sourceKind === "executor" ? (
                              <Trans>Connect Executor</Trans>
                            ) : sourceKind === "mcp" ? (
                              <Trans>Add remote MCP server</Trans>
                            ) : sourceKind === "graphql" ? (
                              <Trans>Add GraphQL endpoint</Trans>
                            ) : (
                              <Trans>Import OpenAPI JSON</Trans>
                            )}
                          </CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-3">
                          <Input
                            value={sourceName}
                            onChange={(event) => setSourceName(event.target.value)}
                            placeholder={t`Display name`}
                          />
                          {sourceKind !== "treg" ? (
                            <Input
                              value={sourceUrl}
                              onChange={(event) => setSourceUrl(event.target.value)}
                              placeholder={
                                sourceKind === "mcp"
                                  ? "https://example.com/mcp"
                                  : sourceKind === "executor"
                                    ? "https://executor.example/mcp"
                                    : sourceKind === "graphql"
                                      ? "https://example.com/graphql"
                                      : "https://example.com/openapi.json"
                              }
                            />
                          ) : null}
                          {sourceKind !== "treg" && sourceKind !== "executor" ? (
                            <NativeSelect
                              className="w-full"
                              value={authType}
                              onChange={(event) =>
                                setAuthType(event.target.value as typeof authType)
                              }
                            >
                              <NativeSelectOption value="none">
                                <Trans>No authentication</Trans>
                              </NativeSelectOption>
                              <NativeSelectOption value="bearer">
                                <Trans>Bearer token</Trans>
                              </NativeSelectOption>
                              <NativeSelectOption value="header">
                                <Trans>API key header</Trans>
                              </NativeSelectOption>
                            </NativeSelect>
                          ) : null}
                          {authType === "header" &&
                          sourceKind !== "treg" &&
                          sourceKind !== "executor" ? (
                            <Input
                              value={authName}
                              onChange={(event) => setAuthName(event.target.value)}
                              placeholder={t`Header name`}
                            />
                          ) : null}
                          {sourceKind === "treg" ||
                          sourceKind === "executor" ||
                          authType !== "none" ? (
                            <Input
                              type="password"
                              autoComplete="new-password"
                              value={credential}
                              onChange={(event) => setCredential(event.target.value)}
                              placeholder={
                                sourceKind === "treg"
                                  ? t`Treg token`
                                  : sourceKind === "executor"
                                    ? t`Executor token`
                                    : t`Credential`
                              }
                            />
                          ) : null}
                          <p className="text-xs leading-5 text-muted-foreground">
                            <Trans>Credentials are encrypted and never sent to the model.</Trans>
                          </p>
                          {sourceHint ? (
                            <p className="text-xs leading-5 text-muted-foreground">{sourceHint}</p>
                          ) : null}
                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={pending === "install-source"}
                              onClick={() => void installSource()}
                            >
                              {pending === "install-source" ? (
                                <Trans>Verifying…</Trans>
                              ) : (
                                <Trans>Verify and add</Trans>
                              )}
                            </Button>
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => setSourceKind(null)}
                            >
                              <Trans>Cancel</Trans>
                            </Button>
                          </div>
                        </CardContent>
                      </Card>
                    ) : null}

                    <div>
                      <div className="mb-3 text-sm font-medium text-foreground/75">
                        <Trans>Tool sources</Trans>
                      </div>
                      {sources.length === 0 && !sourceKind ? (
                        <p className="text-muted-foreground/80">
                          <Trans>No MCP or API tool sources installed yet.</Trans>
                        </p>
                      ) : null}
                      {sources.map((source) => (
                        <div
                          key={source.id}
                          className="flex items-center gap-4 rounded-xl px-3 py-2.5"
                        >
                          <div className="grid h-[42px] w-[42px] place-items-center rounded-xl bg-accent font-semibold uppercase text-foreground">
                            {source.kind === "mcp" ? "M" : source.kind === "graphql" ? "G" : "A"}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="text-[15.5px] font-medium text-foreground">
                              {source.name}
                            </div>
                            <div className="flex min-w-0 gap-2 text-[13.5px] text-muted-foreground/70">
                              <span className="shrink-0">{source.kind.toUpperCase()}</span>
                              <span className="truncate">{source.source}</span>
                              <span className="shrink-0">
                                {source.secretConfigured ? (
                                  <Trans>Credential saved</Trans>
                                ) : (
                                  <Trans>No auth</Trans>
                                )}
                              </span>
                            </div>
                          </div>
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={pending === source.id}
                            onClick={() => void removeSource(source)}
                          >
                            {pending === source.id ? (
                              <Trans>Removing…</Trans>
                            ) : (
                              <Trans>Remove</Trans>
                            )}
                          </Button>
                        </div>
                      ))}
                      {onOpenMcp && mcpServers.length === 0 && !mcpError ? (
                        <DialogClose
                          render={
                            <Button
                              type="button"
                              variant="link"
                              size="xs"
                              className="mt-2 px-0 text-muted-foreground"
                            />
                          }
                          onClick={onOpenMcp}
                        >
                          <Trans>Manage MCP servers</Trans>
                        </DialogClose>
                      ) : null}
                    </div>
                  </div>
                </div>
              </DialogContent>
            </Dialog>
          </>
        )}
        {!xFirst ? xReplies : null}
      </div>
    </section>
  );
}
