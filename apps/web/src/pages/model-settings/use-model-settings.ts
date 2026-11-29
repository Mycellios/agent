import { compatibleRoleCatalogKey } from "./use-compatible-role-catalog";
import { isMycelliosAntseedEndpoint } from "../../lib/hosted-antseed-gateway";
import { useLingui } from "@lingui/react/macro";
import type { Me, ModelHeaderRow, SettingsScope, ThinkingLevel } from "@mycellios/contracts";
import {
  ANTSEED_PROVIDER_ID,
  CLOUDFLARE_AI_GATEWAY_PROVIDER_ID,
  cloudflareModelRouting,
  compatibleConnectionName,
  connectionDisplayName,
  DEFAULT_MODEL_CONTEXT_WINDOW,
  isCloudflareModelProvider,
  isOpenAiCompatibleProvider,
  MAX_MODEL_CONTEXT_WINDOW,
  MAX_MODEL_MAX_TOKENS,
  ModelHeaderRowsSchema,
  modelHeadersInput,
  openAiCompatibleConnectReady,
  openAiCompatibleProbeSuccessMessage,
  parseModelContextWindow,
  parseModelMaxImagesPerPrompt,
  parseModelMaxTokens,
  savedCompatibleEndpointMatches,
} from "@mycellios/contracts";
import {
  COMPATIBLE_THINKING_LEVELS,
  clampCatalogThinkingLevel,
  compatibleModelRows,
  createModelProbe,
  initialModelProbeState,
  pickCatalogModelId,
  popularModelProvidersFirst,
  savedCompatibleModelIds,
} from "@mycellios/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useCopyText } from "../../lib/copy-text";
import { providerDisplayName } from "../../lib/localized-provider-hint";
import type { ModelCatalogEntry } from "../../lib/model-auth";
import type { RpcClient } from "../../lib/rpc";
import type { ModelPreflightFailure } from "../../lib/model-connection-preflight";
import {
  classifyModelConnectionFailure,
  loadStoredModelAuth,
  modelPreflightSuccessMessage,
  runModelConnectionPreflight,
} from "../../lib/model-connection-preflight";
import { fetchFresh, useSpaceQueries } from "../../lib/query";
import { useSpaceRpc } from "../../lib/space-rpc";
import { useModelOAuthSignIn } from "../../lib/use-model-oauth-signin";
import { errorText } from "../../lib/user-error";
import {
  type PromptCacheRetention,
  promptCacheCapabilities,
  promptCacheConfigurable,
  savedPromptCacheRetention,
} from "./prompt-cache";

const NO_CATALOG: ModelCatalogEntry[] = [];
const NO_CREDENTIALS: never[] = [];

function connectionMaxTokensField(stored: number | undefined): string {
  return stored !== undefined ? String(stored) : "";
}

export type ModelConnectIntent = {
  /** False keeps the current main model; the connection is for a fallback or another role. */
  makeDefault: boolean;
  onConnected?: (choice: {
    provider: string;
    modelId: string;
    credentialId?: string;
  }) => void | Promise<void>;
};

/** `scope` is where a connection made for an empty main model becomes that model. */
export function useModelSettings(onClose: () => void, scope: SettingsScope) {
  const rpc = useSpaceRpc();
  const intentRef = useRef<ModelConnectIntent | null>(null);
  // Sign-in finishes later; it keeps the slot it was started for even if the dialog closes.
  const oauthChoiceRef = useRef<{
    choice: { provider: string; modelId: string };
    intent: ModelConnectIntent | null;
  } | null>(null);
  const { t } = useLingui();
  // What the space has is cached, so a revisit paints at once and refreshes behind it.
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const catalogQuery = {
    queryKey: queries.models.list.queryKey(),
    queryFn: () => rpc.models.list(),
  };
  const credentialsQuery = {
    queryKey: queries.models.credentials.queryKey(),
    queryFn: () => rpc.models.credentials(),
  };
  const meQuery = { queryKey: queries.me.queryKey(), queryFn: () => rpc.me() };
  const catalogRead = useQuery(catalogQuery), credentialsRead = useQuery(credentialsQuery), meRead = useQuery(meQuery);
  const catalog = catalogRead.data ?? NO_CATALOG;
  const credentials = credentialsRead.data ?? NO_CREDENTIALS;
  const me: Me | null = meRead.data ?? null;
  const hasProviderData = catalogRead.data !== undefined && credentialsRead.data !== undefined;
  const [provider, setProvider] = useState("");
  // The connection the dialog edits; null connects a new one.
  const [credentialId, setCredentialIdState] = useState<string | null>(null);
  const credentialIdRef = useRef(credentialId);
  const setCredentialId = (next: string | null) => {
    credentialIdRef.current = next;
    setCredentialIdState(next);
  };
  const [modelId, setModelId] = useState("");
  const modelIdRef = useRef(modelId);
  modelIdRef.current = modelId;
  const [enabledModelIds, setEnabledModelIds] = useState<string[]>([]);
  const [apiKey, setApiKey] = useState("");
  const [accountId, setAccountId] = useState("");
  const [gatewayId, setGatewayId] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [headerRows, setHeaderRows] = useState<ModelHeaderRow[] | null>(null);
  const [reasoning, setReasoning] = useState(false);
  const [thinkingLevel, setThinkingLevel] = useState<ThinkingLevel | null>(null);
  const [maxTokens, setMaxTokens] = useState("");
  const [promptCache, setPromptCache] = useState<PromptCacheRetention>("short");
  const [contextWindow, setContextWindow] = useState(String(DEFAULT_MODEL_CONTEXT_WINDOW));
  const [supportsImages, setSupportsImages] = useState(false);
  const [maxImagesPerPrompt, setMaxImagesPerPrompt] = useState("");
  const [{ models: probeModels, probing }, setProbe] = useState(initialModelProbeState);
  const antseedCapabilities = useRef<Awaited<ReturnType<RpcClient["models"]["probeOpenAiCompatible"]>>["capabilities"]>(undefined);
  const [modelProbe] = useState(() => createModelProbe((state) => {
    if (!state.baseUrl) antseedCapabilities.current = undefined;
    setProbe(state);
  }));
  const resetOpenAiCompatibleProbe = modelProbe.reset;
  const [codeCopied, copyOAuthCode] = useCopyText();
  const [loading, setLoading] = useState(
    () =>
      queryClient.getQueryData(catalogQuery.queryKey) === undefined ||
      queryClient.getQueryData(credentialsQuery.queryKey) === undefined ||
      queryClient.getQueryData(meQuery.queryKey) === undefined,
  );
  const [pending, setPending] = useState<"connect" | "settings" | "disconnect" | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false), [reloadToken, setReloadToken] = useState(0);
  const retryLock = useRef(false), mounted = useRef(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [preflightTesting, setPreflightTesting] = useState(false);
  const [preflightTarget, setPreflightTarget] = useState<
    "api-key" | "sign-in" | "compatible" | null
  >(null);
  const [preflightSuccess, setPreflightSuccess] = useState<string | null>(null);
  const [preflightFailure, setPreflightFailure] = useState<ModelPreflightFailure | null>(null);
  const preflightRevisionRef = useRef(0);
  const refreshRevisionRef = useRef(0);
  const selectionRevisionRef = useRef(0);
  const formRevisionRef = useRef(0);
  const selectedLabelRef = useRef<string | undefined>(undefined);

  const {
    oauth,
    pasteCode,
    setPasteCode,
    oauthPending,
    popupBlocked,
    cancelOAuthAttempt,
    startSubscriptionSignIn,
    submitOAuthCode,
  } = useModelOAuthSignIn({
    onClearError: () => setError(null),
    onError: setError,
    onFinished: async (_controller, credentialId) => {
      // A new account's later saves update it rather than adding another.
      setCredentialId(credentialId);
      await refresh();
      const started = oauthChoiceRef.current;
      oauthChoiceRef.current = null;
      if (started) await started.intent?.onConnected?.({ ...started.choice, credentialId });
    },
  });

  /**
   * `keepForm` reloads the lists without resetting the open connection's fields. Every refresh but
   * the one on open follows a change, so by default it never reuses a read sent before that change.
   */
  async function refresh({
    keepForm = false,
    reuse = false,
  }: {
    keepForm?: boolean;
    reuse?: boolean;
  } = {}) {
    const refreshRevision = ++refreshRevisionRef.current;
    const selectionRevision = keepForm ? -1 : selectionRevisionRef.current;
    const [nextCatalog, nextCredentials, nextMe] = await Promise.all([
      fetchFresh(queryClient, catalogQuery, { reuse }),
      fetchFresh(queryClient, credentialsQuery, { reuse }),
      fetchFresh(queryClient, meQuery, { reuse }),
    ]);
    if (refreshRevision !== refreshRevisionRef.current) return undefined;
    setLoadError(null);
    applyLoaded(nextCatalog, nextCredentials, nextMe, selectionRevision);
    return nextCredentials;
  }

  /** Points the form at the saved choice, unless the user picked something since the load began. */
  function applyLoaded(
    nextCatalog: ModelCatalogEntry[],
    nextCredentials: typeof credentials,
    nextMe: Me,
    selectionRevision: number,
  ) {
    const nextProvider =
      provider && nextCatalog.some((entry) => entry.provider === provider)
        ? provider
        : (nextMe.defaultProvider ?? nextCatalog[0]?.provider ?? "");
    const nextCredential = credentialIdRef.current
      ? nextCredentials.find((entry) => entry.id === credentialIdRef.current)
      : undefined;
    // A connection removed elsewhere leaves the dialog connecting a new one.
    if (credentialIdRef.current && !nextCredential) setCredentialId(null);
    const nextModel =
      isOpenAiCompatibleProvider(nextProvider)
        ? (nextCredential?.modelId ??
          (nextMe.defaultProvider === nextProvider ? nextMe.defaultModel : "") ??
          "")
        : (nextCatalog.find((entry) => entry.provider === nextProvider && entry.id === modelId)
            ?.id ??
          pickCatalogModelId(
            nextCatalog,
            nextProvider,
            nextCredential?.modelId ??
              (nextProvider === nextMe.defaultProvider ? nextMe.defaultModel : null),
          ));
    if (selectionRevision === selectionRevisionRef.current) {
      invalidatePreflight();
      resetOpenAiCompatibleProbe();
      setProvider(nextProvider);
      setModelId(nextModel);
      setEnabledModelIds(nextCredential?.enabledModelIds ?? []);
      if (isOpenAiCompatibleProvider(nextProvider)) {
        setBaseUrl(nextCredential?.baseUrl ?? "");
        setHeaderRows(null);
        setReasoning(nextCredential?.reasoning ?? false);
        setThinkingLevel(
          clampCatalogThinkingLevel(
            nextCredential?.modelId === nextModel ? nextCredential?.thinkingLevel : null,
            nextCredential?.reasoning ? COMPATIBLE_THINKING_LEVELS : [],
          ) as ThinkingLevel | null,
        );
        setContextWindow(String(nextCredential?.contextWindow ?? DEFAULT_MODEL_CONTEXT_WINDOW));
        setSupportsImages(nextCredential?.supportsImages ?? false);
        setMaxImagesPerPrompt(String(nextCredential?.maxImagesPerPrompt ?? ""));
      } else {
        // A credential's stored effort is bound to its saved model choice.
        const nextEntry = nextCatalog.find(
          (entry) => entry.provider === nextProvider && entry.id === nextModel,
        );
        setThinkingLevel(
          clampCatalogThinkingLevel(
            nextCredential?.modelId === nextModel ? nextCredential.thinkingLevel : null,
            nextEntry?.thinkingLevels,
          ) as ThinkingLevel | null,
        );
      }
      setMaxTokens(connectionMaxTokensField(nextCredential?.maxTokens));
      setPromptCache(savedPromptCacheRetention(nextCredential));
      setAccountId(nextCredential?.accountId ?? "");
      setGatewayId(nextCredential?.gatewayId ?? "");
    }
  }

  useLayoutEffect(() => {
    let active = true; mounted.current = true;
    const cachedCatalog = queryClient.getQueryData(catalogQuery.queryKey);
    const cachedCredentials = queryClient.getQueryData(credentialsQuery.queryKey);
    const cachedMe = queryClient.getQueryData(meQuery.queryKey);
    // Before paint, so a revisit opens on the saved choice rather than an empty form.
    if (cachedCatalog && cachedCredentials && cachedMe) {
      applyLoaded(cachedCatalog, cachedCredentials, cachedMe, selectionRevisionRef.current);
    }
    void refresh({ reuse: true })
      .catch((err: unknown) => { if (active) setLoadError(errorText(err, t`Could not load model settings`)); })
      .finally(() => { if (active) setLoading(false); });
    return () => {
      active = false; mounted.current = false;
      refreshRevisionRef.current += 1;
      modelProbe.invalidate();
    };
  }, []);

  async function retryLoad() {
    if (retryLock.current || pending || oauthPending) return;
    retryLock.current = true; setReloading(true); setLoadError(null);
    try { await refresh({ keepForm: true }); if (mounted.current) setReloadToken(token => token + 1); }
    catch (err) { if (mounted.current) setLoadError(errorText(err, t`Could not load model settings`)); }
    finally { retryLock.current = false; if (mounted.current) setReloading(false); }
  }
  const recovery = useRef({ loadError, retryLoad }); recovery.current = { loadError, retryLoad };
  useEffect(() => {
    const recover = () => { if (recovery.current.loadError && document.visibilityState !== "hidden") void recovery.current.retryLoad(); };
    window.addEventListener("online", recover); window.addEventListener("focus", recover);
    return () => { window.removeEventListener("online", recover); window.removeEventListener("focus", recover); };
  }, []);

  const groups = useMemo(() => {
    const grouped = new Map<string, ModelCatalogEntry[]>();
    for (const entry of catalog) {
      const entries = grouped.get(entry.provider) ?? [];
      entries.push(entry);
      grouped.set(entry.provider, entries);
    }
    return popularModelProvidersFirst(
      [...grouped].map(([id, entries]) => ({
        id,
        name: providerDisplayName(
          id,
          entries[0]?.providerName ?? id,
          credentials.find((entry) => entry.provider === id)?.authKind,
        ),
        entries,
      })),
      (group) => group.id,
    );
  }, [catalog, credentials]);
  const credentialByProvider = useMemo(
    () => new Map(credentials.map((entry) => [entry.provider, entry])),
    [credentials],
  );
  const modelsForProvider = catalog.filter((entry) => entry.provider === provider);
  const selected = modelsForProvider.find((entry) => entry.id === modelId) ?? modelsForProvider[0];
  selectedLabelRef.current = selected?.label;
  const selectedProviderName = compatibleConnectionName(
    baseUrl,
    groups.find((group) => group.id === provider)?.name ?? provider,
  );
  const credential = credentialId
    ? credentials.find((entry) => entry.id === credentialId)
    : undefined;
  const selectedConnectionName = credential
    ? connectionDisplayName(
        credential,
        groups.find((group) => group.id === provider)?.name ?? provider,
        modelsForProvider[0]?.providerName ? [modelsForProvider[0].providerName] : [],
      )
    : selectedProviderName;
  const disconnectName = selectedConnectionName;
  const hostCredentialSource = me?.hostCredentialSource ?? "";
  const isOpenAiCompatible = isOpenAiCompatibleProvider(provider);
  const isCloudflareGateway = provider === CLOUDFLARE_AI_GATEWAY_PROVIDER_ID;
  const isCloudflare = isCloudflareModelProvider(provider);
  const cloudflareRoutingReady =
    !isCloudflare || cloudflareModelRouting({ provider, accountId, gatewayId }) !== undefined;
  const currentEntry = catalog.find(
    (entry) => entry.provider === me?.defaultProvider && entry.id === me?.defaultModel,
  );
  // Space still bills the host while this provider matches; model id alone is not credentials.
  const usingServerCredentials = provider === me?.hostCredentialProvider;
  const acceptsKey = selected?.auth !== "oauth";
  const subscriptionSignIn = selected?.signIn !== undefined;
  // Effort levels for the staged catalog model — "off" stays out, matching the
  // per-bot Thinking picker.
  const catalogThinkingLevels =
    !isOpenAiCompatible && selected
      ? (selected.thinkingLevels ?? []).filter((level) => level !== "off")
      : [];
  const selectedStoredLevel =
    !isOpenAiCompatible && credential?.modelId === selected?.id
      ? (credential?.thinkingLevel ?? null)
      : null;
  const thinkingDirty = !isOpenAiCompatible && (thinkingLevel ?? null) !== selectedStoredLevel;
  const busy = pending !== null || oauthPending;
  const savedHeaderEndpointMatches = savedCompatibleEndpointMatches(baseUrl, credential?.baseUrl);
  const antseedEndpointMismatch =
    provider === ANTSEED_PROVIDER_ID && isMycelliosAntseedEndpoint(baseUrl);
  const effectiveBaseUrl = antseedEndpointMismatch ? "" : baseUrl.trim();
  const openAiCompatibleReady = openAiCompatibleConnectReady({
    requiresKey: provider === ANTSEED_PROVIDER_ID,
    apiKey:
      apiKey ||
      (credential?.hasKey && savedCompatibleEndpointMatches(effectiveBaseUrl, credential.baseUrl)
        ? "stored"
        : ""),
    baseUrl: effectiveBaseUrl,
    modelId:
      headerRows !== null && !ModelHeaderRowsSchema.safeParse(headerRows).success ? "" : modelId,
  });
  const compatibleRows = compatibleModelRows(
    savedCompatibleModelIds(credential, baseUrl),
    enabledModelIds,
    probeModels,
  );
  const defaultModelOptions = [...new Set([...enabledModelIds, modelId])];
  const promptCacheEditable = !isOpenAiCompatible && promptCacheConfigurable(provider, credential);
  // Only a changed choice is sent, so a connection that never chose keeps no cache window.
  const promptCacheDirty =
    promptCacheEditable && promptCache !== savedPromptCacheRetention(credential);
  // Saved-connection settings edited without a new key (output limit, gateway ids, cache).
  const settingsDirty =
    !isOpenAiCompatible &&
    Boolean(credential) &&
    (maxTokens.trim() !== connectionMaxTokensField(credential?.maxTokens) ||
      promptCacheDirty ||
      (isCloudflare &&
        (accountId.trim() !== (credential?.accountId ?? "") ||
          gatewayId.trim() !== (credential?.gatewayId ?? ""))));

  function invalidatePreflight() {
    preflightRevisionRef.current += 1;
    setPreflightTesting(false);
    setPreflightTarget(null);
    setPreflightSuccess(null);
    setPreflightFailure(null);
  }

  function preflightStillCurrent(revision: number): boolean {
    return revision === preflightRevisionRef.current;
  }

  function updateBaseUrl(nextBaseUrl: string) {
    setBaseUrl(nextBaseUrl);
    setHeaderRows(null);
    // A new endpoint starts with no ticks; the saved endpoint gets its saved list back.
    setEnabledModelIds(savedCompatibleModelIds(credential, nextBaseUrl));
    resetOpenAiCompatibleProbe();
    invalidatePreflight();
    setError(null);
    setNotice(null);
  }

  function updateApiKey(nextApiKey: string) {
    setApiKey(nextApiKey);
    resetOpenAiCompatibleProbe();
    invalidatePreflight();
  }

  function stageCompatibleModelId(nextModelId: string) {
    setModelId(nextModelId);
    const detected = antseedCapabilities.current?.find((model) => model.id === nextModelId);
    const newAntseedModel = provider === ANTSEED_PROVIDER_ID && credential?.modelId !== nextModelId;
    if (newAntseedModel) {
      setReasoning(detected?.reasoning ?? false);
      setSupportsImages(detected?.supportsImages ?? false);
      setContextWindow(String(detected?.contextWindow ?? DEFAULT_MODEL_CONTEXT_WINDOW));
      setMaxTokens(detected?.maxTokens?.toString() ?? "");
      setMaxImagesPerPrompt("");
    }
    setThinkingLevel(
      clampCatalogThinkingLevel(
        credential?.modelId === nextModelId ? credential.thinkingLevel : null,
        (newAntseedModel ? detected?.reasoning : reasoning) ? COMPATIBLE_THINKING_LEVELS : [],
      ) as ThinkingLevel | null,
    );
  }

  /** Opens a connection (by id) or a new one (null) for the provider. */
  function chooseProvider(
    nextProvider: string,
    presetBaseUrl?: string,
    targetCredentialId: string | null = null,
  ) {
    cancelOAuthAttempt();
    formRevisionRef.current += 1;
    selectionRevisionRef.current += 1;
    const nextCredential = targetCredentialId
      ? credentials.find((entry) => entry.id === targetCredentialId)
      : undefined;
    setCredentialId(nextCredential?.id ?? null);
    const nextModelId =
      isOpenAiCompatibleProvider(nextProvider)
        ? (nextCredential?.modelId ?? "")
        : pickCatalogModelId(
            catalog,
            nextProvider,
            nextCredential?.modelId ??
              (nextProvider === me?.defaultProvider ? me.defaultModel : null),
          );
    setProvider(nextProvider);
    setReasoning(nextCredential?.reasoning ?? false);
    const nextEntry = catalog.find(
      (entry) => entry.provider === nextProvider && entry.id === nextModelId,
    );
    setThinkingLevel(
      clampCatalogThinkingLevel(
        nextCredential?.modelId === nextModelId ? nextCredential.thinkingLevel : null,
        isOpenAiCompatibleProvider(nextProvider)
          ? nextCredential?.reasoning
            ? COMPATIBLE_THINKING_LEVELS
            : []
          : nextEntry?.thinkingLevels,
      ) as ThinkingLevel | null,
    );
    setMaxTokens(connectionMaxTokensField(nextCredential?.maxTokens));
    setPromptCache(savedPromptCacheRetention(nextCredential));
    setContextWindow(String(nextCredential?.contextWindow ?? DEFAULT_MODEL_CONTEXT_WINDOW));
    setSupportsImages(nextCredential?.supportsImages ?? false);
    setMaxImagesPerPrompt(String(nextCredential?.maxImagesPerPrompt ?? ""));
    setModelId(nextModelId);
    setEnabledModelIds(nextCredential?.enabledModelIds ?? []);
    setBaseUrl(
      isOpenAiCompatibleProvider(nextProvider)
        ? (presetBaseUrl ?? nextCredential?.baseUrl ?? "")
        : "",
    );
    setApiKey("");
    setHeaderRows(null);
    setAccountId(nextCredential?.accountId ?? "");
    setGatewayId(nextCredential?.gatewayId ?? "");
    resetOpenAiCompatibleProbe();
    invalidatePreflight();
    setError(null);
    setNotice(null);
  }

  async function probeServerModels() {
    if (!effectiveBaseUrl) return;
    const revision = preflightRevisionRef.current;
    setError(null);
    setNotice(null);
    setPreflightSuccess(null);
    setPreflightFailure(null);
    setPreflightTarget("compatible");
    await modelProbe.probe({
      baseUrl: effectiveBaseUrl,
      apiKey,
      request: (input) => {
        const request = () => rpc.models.probeOpenAiCompatible({
          ...input,
          ...(provider === ANTSEED_PROVIDER_ID ? { provider } : {}),
          headers: modelHeadersInput(headerRows),
          credentialId: credential?.id,
        });
        // The provider panel and role picker can open together. Share only
        // untouched saved-connection reads; typed replacement keys stay isolated.
        if (me && credential?.id && !apiKey.trim() && headerRows === null && savedHeaderEndpointMatches) {
          return queryClient.fetchQuery({
            queryKey: compatibleRoleCatalogKey(me.userId, me.spaceId, credential.id, effectiveBaseUrl),
            queryFn: request,
            staleTime: 60_000,
            retry: false,
          });
        }
        return request();
      },
      onSuccess: (models, result) => {
        if (!preflightStillCurrent(revision)) return;
        antseedCapabilities.current = result.capabilities;
        const current = modelIdRef.current;
        const next = current.trim() || models[0] || "";
        if (next !== current || (next && result.capabilities?.some(model => model.id === next))) stageCompatibleModelId(next);
        else setModelId(next);
        // This probes the connection, not the active role. A saved bootstrap ID
        // may have left the catalog; retain it without blocking key management.
        setPreflightTarget(null);
        setPreflightFailure(null);
        setNotice(provider === ANTSEED_PROVIDER_ID ? null : openAiCompatibleProbeSuccessMessage(models.length));
      },
      onError: (err) => {
        if (!preflightStillCurrent(revision)) return;
        setPreflightFailure(classifyModelConnectionFailure(err, { modelId }));
        setNotice(null);
      },
    });
  }

  async function testApiKeyConnection() {
    if (!selected?.catalogProbe) return;
    const revision = preflightRevisionRef.current;
    setPreflightTarget("api-key");
    setPreflightTesting(true);
    setPreflightSuccess(null);
    setPreflightFailure(null);
    setError(null);
    setNotice(null);
    const result = await runModelConnectionPreflight({
      authKind: "api-key",
      provider: selected.provider,
      apiKey,
      modelId: selected.id,
      catalogProbe: true,
      probeCatalog: rpc.models.probeCatalog,
    });
    if (!preflightStillCurrent(revision)) return;
    setPreflightTesting(false);
    if (result.ok) {
      setPreflightSuccess(modelPreflightSuccessMessage(result.discoveredModels.length));
      return;
    }
    setPreflightFailure(result.failure);
  }

  async function testOAuthConnection() {
    if (!selected) return;
    const revision = preflightRevisionRef.current;
    setPreflightTarget("sign-in");
    setPreflightTesting(true);
    setPreflightSuccess(null);
    setPreflightFailure(null);
    setError(null);
    setNotice(null);
    const stored = await loadStoredModelAuth(
      selected.provider,
      () => rpc.models.credentials(),
      selected.id,
    );
    if (!preflightStillCurrent(revision)) return;
    const result = await runModelConnectionPreflight({
      authKind: "oauth",
      provider: selected.provider,
      ...stored,
    });
    if (!preflightStillCurrent(revision)) return;
    setPreflightTesting(false);
    if (result.ok) {
      setPreflightSuccess(t`A subscription credential is stored securely.`);
      return;
    }
    setPreflightFailure(result.failure);
  }

  // settingsOnly saves a connected catalog provider's limits and gateway ids
  // without touching the key field; key replacement stays on its own button.
  async function connectKey({ settingsOnly = false }: { settingsOnly?: boolean } = {}) {
    if (!selected) return;
    // Closing the dialog mid-save must not drop the slot this connection is for.
    const intent = intentRef.current;
    const newKey = settingsOnly ? "" : apiKey.trim();
    const savingLimitOnly = !isOpenAiCompatible && !newKey;
    const activeModelId = isOpenAiCompatible ? modelId.trim() : selected.id;
    const supportedThinking = isOpenAiCompatible
      ? reasoning
        ? COMPATIBLE_THINKING_LEVELS
        : []
      : selected.thinkingLevels;
    // The staged effort belongs to the model on screen. Clamp it before connect
    // or a limit save so a previous model's level cannot stick.
    const stagedThinking = clampCatalogThinkingLevel(
      thinkingLevel,
      supportedThinking,
    ) as ThinkingLevel | null;
    const modelChanged = (credential?.modelId ?? null) !== (activeModelId || null);
    if (isOpenAiCompatible) {
      if (!effectiveBaseUrl || !modelId.trim()) return;
    } else if (savingLimitOnly) {
      if (!credential) return;
    } else if (newKey.length < 8) {
      return;
    }
    const parsedMaxTokens = maxTokens.trim() ? parseModelMaxTokens(maxTokens) : undefined;
    if (maxTokens.trim() && parsedMaxTokens === undefined) {
      setError(
        t`Enter a whole number from 1 to ${MAX_MODEL_MAX_TOKENS} for maximum output tokens.`,
      );
      return;
    }
    const parsedMaxImagesPerPrompt = isOpenAiCompatible
      ? parseModelMaxImagesPerPrompt(maxImagesPerPrompt, supportsImages)
      : undefined;
    if (
      isOpenAiCompatible &&
      supportsImages &&
      maxImagesPerPrompt.trim() &&
      parsedMaxImagesPerPrompt === undefined
    ) {
      setError(t`Enter a whole number from 1 to 1000 for the image limit.`);
      return;
    }
    const maxImagesPerPromptInput =
      supportsImages && !maxImagesPerPrompt.trim() ? null : parsedMaxImagesPerPrompt;
    const parsedContextWindow = isOpenAiCompatible
      ? parseModelContextWindow(contextWindow)
      : undefined;
    if (isOpenAiCompatible && parsedContextWindow === undefined) {
      setError(
        t`Enter a whole number from 1 to ${MAX_MODEL_CONTEXT_WINDOW} for the context limit.`,
      );
      return;
    }
    setError(null);
    setNotice(null);
    setPending(settingsOnly ? "settings" : "connect");
    // Opening another connection while this saves leaves that form alone; field edits
    // in this form still adopt the connection the save creates.
    const form = formRevisionRef.current;
    const stillSelected = () => form === formRevisionRef.current;
    try {
      if (!settingsOnly && newKey && selected.catalogProbe) {
        const checked = await runModelConnectionPreflight({ authKind: "api-key", provider: selected.provider, apiKey: newKey, modelId: selected.id, catalogProbe: true, probeCatalog: rpc.models.probeCatalog });
        if (!stillSelected()) return;
        if (!checked.ok) { setPreflightTarget("api-key"); setPreflightSuccess(null); setPreflightFailure(checked.failure); return; }
      }
      const saved = await rpc.models.connect(
        isOpenAiCompatible
          ? {
              provider: selected.provider,
              baseUrl: effectiveBaseUrl,
              headers: modelHeadersInput(headerRows),
              modelId: modelId.trim(),
              // The server adds the default itself.
              enabledModelIds: enabledModelIds.filter((id) => id !== modelId.trim()),
              reasoning,
              thinkingLevel: stagedThinking,
              maxTokens: parsedMaxTokens ?? null,
              contextWindow: parsedContextWindow,
              supportsImages,
              maxImagesPerPrompt: maxImagesPerPromptInput,
              ...(intent ? { makeDefault: intent.makeDefault, scope } : me?.needsModel ? { makeDefault: true, scope } : {}),
              apiKey: apiKey.trim() || undefined,
              label: selected.providerName ?? selected.provider,
              credentialId: credential?.id ?? null,
            }
          : {
              provider: selected.provider,
              ...(newKey ? { apiKey: newKey } : {}),
              ...(isCloudflare ? { accountId: accountId.trim(), gatewayId: gatewayId.trim() } : {}),
              modelId: selected.id,
              // A limits-only save leaves the stored effort alone while the model
              // stays put. Changing the model sends the clamped level, including
              // null, so the previous model's effort is not reused.
              ...(!savingLimitOnly || modelChanged || thinkingDirty
                ? { thinkingLevel: stagedThinking }
                : {}),
              ...(intent ? { makeDefault: intent.makeDefault, scope } : me?.needsModel ? { makeDefault: true, scope } : {}),
              maxTokens: parsedMaxTokens ?? null,
              ...(promptCacheDirty
                ? {
                    cacheCapabilities: promptCacheCapabilities(
                      promptCache,
                      credential?.cacheCapabilities,
                    ),
                  }
                : {}),
              label: selected.providerName ?? selected.provider,
              credentialId: credential?.id ?? null,
            },
      );
      if (isOpenAiCompatible && me) {
        await queryClient.invalidateQueries({ queryKey: ["compatible-role-catalog", me.userId, me.spaceId] });
      }
      if (!stillSelected()) {
        await refresh({ keepForm: true });
        return;
      }
      // Saving again edits the connection just made instead of adding another.
      if (saved?.id) setCredentialId(saved.id);
      if (!settingsOnly) setApiKey("");
      await refresh();
      if (!stillSelected()) return;
      if (!settingsOnly)
        await intent?.onConnected?.({
          provider: selected.provider,
          modelId: activeModelId,
          credentialId: saved?.id,
        });
      // A fresh connection speaks for itself through the Active model row.
      setNotice(settingsOnly ? t`Saved.` : t`Connected. You can start chatting.`);
    } catch (err) {
      if (stillSelected()) setError(errorText(err, t`Could not connect this provider`));
    } finally {
      setPending(null);
    }
  }

  async function disconnectCredential() {
    if (!selected || !credential) return;
    cancelOAuthAttempt();
    setError(null);
    setNotice(null);
    setPending("disconnect");
    try {
      await rpc.models.disconnect({ provider: selected.provider, credentialId: credential.id });
      setCredentialId(null);
      setApiKey("");
      setThinkingLevel(null);
      await refresh();
      setNotice(t`Disconnected ${disconnectName}.`);
    } catch (err) {
      setError(errorText(err, t`Could not disconnect this provider`));
    } finally {
      setPending(null);
    }
  }

  function handleClose() {
    cancelOAuthAttempt(false);
    onClose();
  }

  function beginSelectedSubscriptionSignIn() {
    if (!selected) return;
    setNotice(null);
    const intent = intentRef.current;
    oauthChoiceRef.current = {
      choice: { provider: selected.provider, modelId: selected.id },
      intent,
    };
    void startSubscriptionSignIn({
      provider: selected.provider,
      credentialId: credential?.id ?? null,
      modelId: selected.id,
      ...(intent ? { makeDefault: intent.makeDefault, scope } : {}),
      thinkingLevel: clampCatalogThinkingLevel(
        thinkingLevel,
        selected.thinkingLevels,
      ) as ThinkingLevel | null,
      label: selected.providerName ?? selected.provider,
    });
  }

  return {
    loadError, reloading, retryLoad, reloadToken, hasProviderData,
    intentRef,
    refresh,
    resetOpenAiCompatibleProbe,
    headerRows,
    setHeaderRows,
    savedHeaderEndpointMatches,
    acceptsKey,
    accountId,
    apiKey,
    baseUrl,
    beginSelectedSubscriptionSignIn,
    busy,
    cancelOAuthAttempt,
    catalog,
    catalogThinkingLevels,
    chooseProvider,
    cloudflareRoutingReady,
    codeCopied,
    compatibleRows,
    confirmDisconnect,
    connectKey,
    contextWindow,
    copyOAuthCode,
    credential,
    credentialByProvider,
    credentials,
    currentEntry,
    defaultModelOptions,
    disconnectCredential,
    disconnectName,
    effectiveBaseUrl,
    antseedEndpointMismatch,
    enabledModelIds,
    error,
    gatewayId,
    groups,
    handleClose,
    hostCredentialSource,
    invalidatePreflight,
    isCloudflare,
    isCloudflareGateway,
    isOpenAiCompatible,
    loading,
    maxImagesPerPrompt,
    maxTokens,
    me,
    modelId,
    modelsForProvider,
    notice,
    oauth,
    oauthPending,
    openAiCompatibleReady,
    pasteCode,
    pending,
    popupBlocked,
    preflightFailure,
    preflightSuccess,
    preflightTarget,
    preflightTesting,
    probeModels,
    probeServerModels,
    probing,
    promptCache,
    promptCacheEditable,
    provider,
    reasoning,
    selected,
    selectedConnectionName,
    selectedProviderName,
    selectionRevisionRef,
    setAccountId,
    setConfirmDisconnect,
    setContextWindow,
    setEnabledModelIds,
    setError,
    setGatewayId,
    setMaxImagesPerPrompt,
    setMaxTokens,
    setModelId,
    setNotice,
    setPasteCode,
    setPromptCache,
    setReasoning,
    setSupportsImages,
    setThinkingLevel,
    settingsDirty,
    stageCompatibleModelId,
    submitOAuthCode,
    subscriptionSignIn,
    supportsImages,
    testApiKeyConnection,
    testOAuthConnection,
    thinkingLevel,
    updateApiKey,
    updateBaseUrl,
    usingServerCredentials,
  };
}
export type ModelSettingsState = ReturnType<typeof useModelSettings>;
