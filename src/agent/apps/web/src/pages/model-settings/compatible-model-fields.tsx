import { modelDisplayName } from "./model-display-name";
import { Trans, useLingui } from "@lingui/react/macro";
import type { ThinkingLevel } from "@mycellios/contracts";
import { ANTSEED_PROVIDER_ID, isOllamaCloudBaseUrl } from "@mycellios/contracts";
import { toggleEnabledModelId } from "@mycellios/core";
import { Button, Checkbox, Input, Label, ModelThinkingOptions } from "@mycellios/ui-web";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { ModelPreflightFeedback } from "../../components/ModelConnectionPreflightNotice";
import { ModelHeadersEditor } from "../../components/ModelHeadersEditor";
import { localAntseedGateway } from "../../lib/hosted-antseed-gateway";
import { LocalModelDiscovery } from "./local-model-discovery";
import { ModelPicker } from "./model-picker";
import type { ModelSettingsState } from "./use-model-settings";

export function CompatibleModelFields({
  children,
  antseedEndpointMismatch,
  connectionOnly = false,
  provider,
  apiKey,
  resetOpenAiCompatibleProbe,
  headerRows,
  setHeaderRows,
  savedHeaderEndpointMatches,
  credential,
  baseUrl,
  busy,
  cancelOAuthAttempt,
  compatibleRows,
  contextWindow,
  defaultModelOptions,
  effectiveBaseUrl,
  enabledModelIds,
  invalidatePreflight,
  maxImagesPerPrompt,
  maxTokens,
  modelId,
  preflightFailure,
  preflightTarget,
  probeModels,
  probeServerModels,
  probing,
  reasoning,
  selectionRevisionRef,
  setContextWindow,
  setEnabledModelIds,
  setError,
  setMaxImagesPerPrompt,
  setMaxTokens,
  setNotice,
  setReasoning,
  setSupportsImages,
  setThinkingLevel,
  stageCompatibleModelId,
  supportsImages,
  thinkingLevel,
  updateBaseUrl,
}: Pick<
  ModelSettingsState,
  | "resetOpenAiCompatibleProbe"
  | "provider"
  | "antseedEndpointMismatch"
  | "apiKey"
  | "headerRows"
  | "setHeaderRows"
  | "savedHeaderEndpointMatches"
  | "credential"
  | "baseUrl"
  | "busy"
  | "cancelOAuthAttempt"
  | "compatibleRows"
  | "contextWindow"
  | "defaultModelOptions"
  | "effectiveBaseUrl"
  | "enabledModelIds"
  | "invalidatePreflight"
  | "maxImagesPerPrompt"
  | "maxTokens"
  | "modelId"
  | "preflightFailure"
  | "preflightTarget"
  | "probeModels"
  | "probeServerModels"
  | "probing"
  | "reasoning"
  | "selectionRevisionRef"
  | "setContextWindow"
  | "setEnabledModelIds"
  | "setError"
  | "setMaxImagesPerPrompt"
  | "setMaxTokens"
  | "setNotice"
  | "setReasoning"
  | "setSupportsImages"
  | "setThinkingLevel"
  | "stageCompatibleModelId"
  | "supportsImages"
  | "thinkingLevel"
  | "updateBaseUrl"
> & { children?: ReactNode; connectionOnly?: boolean }) {
  const { t } = useLingui();
  const [query, setQuery] = useState("");
  const [enabledOnly, setEnabledOnly] = useState(false);
  const isAntseed = provider === ANTSEED_PROVIDER_ID;
  const localGateway = isAntseed ? localAntseedGateway(window.location.hostname) : undefined;
  const antseedReady = Boolean(
    effectiveBaseUrl && (apiKey.trim() || (credential?.hasKey && savedHeaderEndpointMatches)),
  );
  const probeRef = useRef(probeServerModels);
  probeRef.current = probeServerModels;
  useEffect(() => {
    const unchangedSavedConnection = Boolean(
      credential?.hasKey &&
      !apiKey.trim() &&
      savedHeaderEndpointMatches &&
      headerRows === null
    );
    // AntSeed connection management shows the saved gateway's selectable models.
    // New AntSeed gateways use Find models; role setup retains its existing probe.
    if (connectionOnly ? unchangedSavedConnection : provider !== ANTSEED_PROVIDER_ID || !unchangedSavedConnection) return;
    if (busy || !effectiveBaseUrl || (provider === ANTSEED_PROVIDER_ID && !antseedReady)) return;
    // Wait for typing to settle; changing the key invalidates the previous probe.
    const timer = setTimeout(() => void probeRef.current(), 500);
    return () => {
      clearTimeout(timer);
      resetOpenAiCompatibleProbe();
    };
  }, [
    connectionOnly,
    provider,
    antseedReady,
    effectiveBaseUrl,
    apiKey,
    credential?.id,
    credential?.hasKey,
    savedHeaderEndpointMatches,
    headerRows,
    busy,
    resetOpenAiCompatibleProbe,
  ]);
  useEffect(() => {
    setQuery("");
    setEnabledOnly(false);
  }, [provider, effectiveBaseUrl]);
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visibleModels = compatibleRows.filter(
    (id) => {
      if (enabledOnly && id !== modelId && !enabledModelIds.includes(id)) return false;
      if (!terms.length) return true;
      const search = (id + " " + modelDisplayName(id)).toLowerCase();
      return terms.every(term => search.includes(term));
    },
  );
  const enabledCount = new Set([modelId, ...enabledModelIds].filter(Boolean)).size;
  const catalogTooLarge = preflightTarget === "compatible" &&
    preflightFailure?.message.toLowerCase().includes("response is too large");
  const localAntseedUnreachable = isAntseed && preflightTarget === "compatible" &&
    preflightFailure?.outcome === "unreachable" &&
    effectiveBaseUrl === localGateway;
  const endpointField = (
    <div className="mt-5">
      <label className="block" htmlFor="model-base-url">
        {isAntseed ? <Trans>Gateway URL</Trans> : <Trans>Server URL</Trans>}
        <Input
          id="model-base-url"
          value={baseUrl || effectiveBaseUrl}
          onChange={(event) => updateBaseUrl(event.target.value)}
          aria-label={
            provider === ANTSEED_PROVIDER_ID
              ? t`AntSeed gateway URL`
              : t`OpenAI-compatible server URL`
          }
          placeholder={isAntseed ? undefined : "http://127.0.0.1:8000/v1"}
          autoComplete="off"
          aria-invalid={antseedEndpointMismatch || undefined}
          aria-describedby={isAntseed ? "antseed-endpoint-help" : undefined}
          className="mt-2 h-10 text-foreground"
        />
      </label>
      {antseedEndpointMismatch ? (
        <p id="antseed-endpoint-help" role="alert" className="mt-2 text-sm text-destructive">
          <Trans>Paste the gateway URL from your AntSeed console.</Trans>
        </p>
      ) : isAntseed ? (
        <div id="antseed-endpoint-help" className="mt-2 space-y-1 text-sm">
          {localGateway && (
            <p>
              <Trans>Using AntSeed on this computer? Open AntSeed Desktop, keep the suggested URL, and paste your API key below.</Trans>
            </p>
          )}
          <p>
            <Trans>Using a remote gateway? Copy its API URL in AntSeed Desktop under Settings → Gateway, or from the top of its console. Use a key issued by that gateway.</Trans>
          </p>
        </div>
      ) : !isOllamaCloudBaseUrl(baseUrl) ? (
        <p className="mt-2 text-sm"><Trans>Paste your model server address. /v1 is added if needed.</Trans></p>
      ) : null}
    </div>
  );
  return (
    <div className="block text-[13.5px] text-muted-foreground">
      {provider !== ANTSEED_PROVIDER_ID ? (
        <LocalModelDiscovery
          disabled={busy}
          onSelect={(url, id) => {
            updateBaseUrl(url);
            if (id && !connectionOnly) stageCompatibleModelId(id);
          }}
        />
      ) : null}
      {endpointField}
      {children}
      {!connectionOnly && (
        <div className="mt-3 flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || probing || (!isAntseed && !effectiveBaseUrl)}
            onClick={() => {
              if (isAntseed && !antseedReady) {
                document.getElementById(effectiveBaseUrl ? "compatible-api-key" : "model-base-url")?.focus();
                return;
              }
              void probeServerModels();
            }}
          >
            {probing ? <Trans>Finding…</Trans> : <Trans>Find models</Trans>}
          </Button>
        </div>
      )}
      {localAntseedUnreachable ? (
        <p role="alert" className="mt-3 text-destructive">
          <Trans>Open AntSeed Desktop on this computer or enter your remote gateway URL.</Trans>
        </p>
      ) : catalogTooLarge && !connectionOnly ? (
        <p role="alert" className="mt-3 text-destructive">
          <Trans>The model list is too large. Enter the exact model ID in the model picker.</Trans>
        </p>
      ) : preflightTarget === "compatible" && preflightFailure?.outcome === "unauthorized" ? (
        <p role="alert" className="mt-3 text-destructive">
          <Trans>Check the API key or sign-in, then test again.</Trans>
        </p>
      ) : preflightTarget === "compatible" ? (
        <ModelPreflightFeedback success={null} failure={preflightFailure} />
      ) : null}
      {connectionOnly && probing ? (
        <p role="status" className="mt-3">
          <Trans>Checking connection…</Trans>
        </p>
      ) : null}
      {!connectionOnly && (!isAntseed || antseedReady) && (
        <div className="mt-4 block">
          <span>
            <Trans>Model</Trans>
          </span>
          <ModelPicker
            disabled={busy || (provider === ANTSEED_PROVIDER_ID && !antseedReady)}
            loading={provider === ANTSEED_PROVIDER_ID && probing}
            value={modelId}
            provider={provider}
            allowCustom
            placeholder={t`Choose a model`}
            options={[...new Set([...defaultModelOptions, ...compatibleRows])]
              .filter(Boolean)
              .map((id) => ({
                id,
                provider,
                label: id,
                billing: "",
              }))}
            onChange={(value) => {
              cancelOAuthAttempt();
              selectionRevisionRef.current += 1;
              invalidatePreflight();
              stageCompatibleModelId(value);
              setError(null);
              setNotice(null);
            }}
          />
        </div>
      )}
      <ModelThinkingOptions
        reasoning={reasoning}
        onReasoningChange={(value) => {
          selectionRevisionRef.current += 1;
          setReasoning(value);
          if (!value) setThinkingLevel(null);
          setNotice(null);
        }}
        disabled={busy}
        advancedLabel={t`Advanced settings`}
        collapsibleInSettings={provider === ANTSEED_PROVIDER_ID}
        thinkingLabel={t`Supports thinking`}
        thinkingLevel={thinkingLevel}
        onThinkingLevelChange={(value) => {
          selectionRevisionRef.current += 1;
          setThinkingLevel(value as ThinkingLevel | null);
          setNotice(null);
        }}
        thinkingLevelOptions={[
          { value: "minimal", label: t`Minimal` },
          { value: "low", label: t`Low` },
          { value: "medium", label: t`Medium` },
          { value: "high", label: t`High` },
          { value: "xhigh", label: t`Extra high` },
          { value: "max", label: t`Max` },
        ]}
        thinkingLevelLabel={t`Reasoning effort`}
        thinkingLevelDefaultLabel={t`Default`}
        maxTokens={maxTokens}
        onMaxTokensChange={(value) => {
          selectionRevisionRef.current += 1;
          setMaxTokens(value);
          setNotice(null);
        }}
        maxTokensLabel={t`Maximum output tokens`}
        maxTokensPlaceholder={t`Automatic`}
        contextWindow={contextWindow}
        onContextWindowChange={(value) => {
          selectionRevisionRef.current += 1;
          setContextWindow(value);
          setNotice(null);
        }}
        contextWindowLabel={t`Context limit`}
        supportsImages={supportsImages}
        onSupportsImagesChange={(value) => {
          selectionRevisionRef.current += 1;
          setSupportsImages(value);
          setNotice(null);
        }}
        imagesLabel={t`Supports images`}
        maxImagesPerPrompt={maxImagesPerPrompt}
        onMaxImagesPerPromptChange={(value) => {
          selectionRevisionRef.current += 1;
          setMaxImagesPerPrompt(value);
          setNotice(null);
        }}
        maxImagesLabel={t`Maximum images per request`}
      >
        <ModelHeadersEditor
          rows={headerRows}
          savedNames={savedHeaderEndpointMatches ? credential?.headerNames : []}
          disabled={busy}
          onChange={(rows) => {
            setHeaderRows(rows);
            resetOpenAiCompatibleProbe();
            invalidatePreflight();
            setNotice(null);
          }}
        />
      </ModelThinkingOptions>
      {!connectionOnly && compatibleRows.length ? (
        <div className="mt-5">
          <p>
            <Trans>Available models · {enabledCount} enabled</Trans>
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label={t`Filter models`}
              placeholder={t`Search models`}
              className="min-w-0 flex-1 text-foreground"
            />
            <Button
              type="button"
              variant={enabledOnly ? "secondary" : "outline"}
              size="sm"
              aria-pressed={enabledOnly}
              onClick={() => setEnabledOnly((value) => !value)}
            >
              <Trans>Enabled only</Trans>
            </Button>
          </div>
          <div className="rk-scroll mt-3 grid max-h-64 gap-2 overflow-y-auto overscroll-contain pr-2">
            {visibleModels.length === 0 ? (
              <p role="status">
                <Trans>No matching models</Trans>
              </p>
            ) : null}
            {visibleModels.map((id) => (
              <Label key={id} className="font-normal text-foreground">
                <Checkbox
                  checked={id === modelId || enabledModelIds.includes(id)}
                  disabled={busy || id === modelId}
                  onCheckedChange={(checked) => {
                    selectionRevisionRef.current += 1;
                    setEnabledModelIds((current) => toggleEnabledModelId(current, id, checked));
                    setNotice(null);
                  }}
                />
                <span className="min-w-0 wrap-anywhere">{modelDisplayName(id)}</span>
              </Label>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
