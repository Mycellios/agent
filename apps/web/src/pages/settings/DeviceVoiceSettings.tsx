import { useLingui } from "@lingui/react/macro";
import { canAutomaticallyUseCohere, COHERE_DICTATION_LANGUAGES, type LocalVoiceModelKind } from "@mycellios/contracts";
import { Button, Label, OptionSelect, Switch } from "@mycellios/ui-web";
import { useEffect, useId, useRef, useState } from "react";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";
import { desktopBridge } from "../../lib/desktop";
import { setGeneralPreferences, useGeneralPreferences, type GeneralPreferences } from "../../lib/general-preferences";
import { UI_LOCALES, UI_LOCALE_LABELS } from "../../lib/ui-locale";
import { useRealtimeStatus } from "../../lib/realtime-status";
import { browserSpeechAvailable, speaker } from "../../lib/tts";
import { errorText } from "../../lib/user-error";

export function DeviceVoiceSettings({ accountId, previewBotId, spaceId, onModels, onBusyChange }: {
  accountId?: string; previewBotId?: string; spaceId?: string | null; onModels?: () => void; onBusyChange?: (busy: boolean) => void;
}) {
  const { t, i18n } = useLingui(); const id = useId(); const value = useGeneralPreferences();
  const realtime = useRealtimeStatus(spaceId);
  const native = desktopBridge()?.localVoice;
  const [status, setStatus] = useState<Awaited<ReturnType<NonNullable<typeof native>["status"]>>>();
  const [operation, setOperation] = useState<LocalVoiceModelKind | "both">();
  const operationLock = useRef(false);
  useEffect(() => { onBusyChange?.(Boolean(operation)); }, [operation, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  const [error, setError] = useState("");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [previewing, setPreviewing] = useState(false);
  const previewGeneration = useRef(0);
  const previewRunning = useRef(false);
  useEffect(() => {
    setPreviewing(false);
    setError("");
    return () => {
      previewGeneration.current++;
      previewRunning.current = false;
      if (speaker.state.messageId === id) speaker.stop();
    };
  }, [id, accountId, previewBotId, spaceId]);
  function stopPreview() {
    previewGeneration.current++;
    previewRunning.current = false;
    if (speaker.state.messageId === id) speaker.stop();
    setPreviewing(false);
  }
  async function previewNetworkVoice() {
    if (previewRunning.current || operationLock.current) return;
    const network = Boolean(accountId && value.networkSpeechAccount === accountId);
    const language = (value.dictationLanguage === "auto" ? i18n.locale : value.dictationLanguage).split("-")[0];
    if (network && language !== "en" && language !== "es") {
      setError(t`Choose Spanish or English in Dictation language to preview network voice.`);
      return;
    }
    setError("");
    previewRunning.current = true;
    const generation = ++previewGeneration.current;
    setPreviewing(true);
    try {
      const failure = await speaker.speak(language === "es" ? "Hola, esta es la voz de Mycellios." : "Hello, this is Mycellios voice.", {
        browser: !network && value.speechEngine === "device",
        networkLanguage: network ? language as "es" | "en" : undefined, botId: previewBotId, spaceId, messageId: id, speed: value.speechSpeed,
        networkProvider: network && value.networkAntseedSpeechAccount === accountId ? "antseed" : undefined,
      });
      if (failure && generation === previewGeneration.current) setError(failure);
    } catch (failure) {
      if (generation === previewGeneration.current) setError(errorText(failure));
    } finally {
      if (generation === previewGeneration.current) {
        previewRunning.current = false;
        setPreviewing(false);
      }
    }
  }
  useEffect(() => {
    const speech = window.speechSynthesis;
    if (!speech) return;
    const refresh = () => setVoices(speech.getVoices().filter(voice => voice.localService));
    refresh(); speech.addEventListener("voiceschanged", refresh);
    return () => speech.removeEventListener("voiceschanged", refresh);
  }, []);
  useEffect(() => {
    let live = true;
    const refresh = () => void native?.status().then(next => { if (live) setStatus(next); }).catch(() => { if (live) setError(t`Could not check local voice. Try again.`); });
    refresh();
    const timer = operation || status?.preparing ? window.setInterval(refresh, 1000) : undefined;
    return () => { live = false; window.clearInterval(timer); };
  }, [native, operation, status?.preparing]);
  function save(patch: Partial<GeneralPreferences>) {
    try {
      setGeneralPreferences(patch);
      if (Object.keys(patch).some(key => ["speechEngine", "networkSpeechAccount", "networkAntseedSpeechAccount", "dictationLanguage", "deviceVoice", "speechSpeed"].includes(key))) stopPreview();
      setError("");
    } catch { setError(t`Could not save this preference.`); }
  }
  async function changeModel(kind: LocalVoiceModelKind | "both", remove = false) {
    if (!native || operationLock.current) return;
    operationLock.current = true; stopPreview();
    setOperation(kind);
    setError("");
    try {
      if (remove && kind !== "both" && native.removeModel) await native.removeModel(kind);
      else if (kind !== "both" && native.prepareModel) await native.prepareModel(kind);
      else await native.prepare();
    } catch {
      setError(remove ? t`Could not remove the model. Stop local voice and try again.` : t`Could not prepare local voice. Try again.`);
    } finally {
      await native.status().then(setStatus).catch(() => {});
      operationLock.current = false; setOperation(undefined);
    }
  }
  function modelRow(kind: LocalVoiceModelKind | "both", name: string, description: string) {
    const model = kind === "both" ? status : status?.models?.[kind];
    const canRemove = kind !== "both" && Boolean(native?.removeModel);
    const preparing = Boolean(model?.preparing || (operation === kind && !model?.ready));
    return <SettingsRow label={name} description={description}
      control={<Button variant="outline" size="sm"
        aria-label={model?.ready && canRemove ? t`Remove ${name}` : !model?.ready && !preparing ? t`Download ${name}` : undefined}
        disabled={!model || Boolean(operation) || status?.preparing || (model.ready && !canRemove)}
        onClick={() => void changeModel(kind, model?.ready)}>
        {model?.ready ? canRemove ? t`Remove` : t`Ready` : preparing ? t`Preparing…` : t`Download`}
      </Button>}>
      {preparing && model?.total ? <p role="status" className="mt-2 text-xs tabular-nums text-muted-foreground">{Math.round(model.downloaded / 1024 / 1024)} / {Math.round(model.total / 1024 / 1024)} MB</p> : null}
    </SettingsRow>;
  }
  const separateModels = Boolean(native?.prepareModel && status?.models);
  const networkSelected = Boolean(accountId && value.networkSpeechAccount === accountId);
  const antseedSelected = networkSelected && value.networkAntseedSpeechAccount === accountId;
  const conversationOutput = networkSelected ? (antseedSelected ? "antseed" : "network") : value.speechEngine === "device" ? "device" : native ? value.speechEngine : "provider";
  const hasCohere = Boolean(status?.models?.cohere);
  const autoCohere = value.dictationEngine === "auto" && canAutomaticallyUseCohere(status);
  const cohereSelected = (autoCohere || (hasCohere && value.dictationEngine === "cohere")) &&
    !(accountId && value.networkTranscriptionAccount === accountId);
  const cohereLocaleAvailable = COHERE_DICTATION_LANGUAGES.includes(value.dictationLanguage.split("-")[0]!);
  const localDictation = !cohereSelected && value.networkTranscriptionAccount !== accountId && Boolean(native && (value.dictationEngine === "local" || value.dictationEngine === "auto" && (status?.models?.asr.ready ?? status?.ready)));
  const canPreview = !operation && (networkSelected ? Boolean(previewBotId) : conversationOutput === "device" ? browserSpeechAvailable() && voices.length > 0 : conversationOutput === "local" ? Boolean(status?.models?.tts.ready ?? status?.ready) : Boolean(previewBotId));
  return <div className="mb-6 space-y-6">
    <SettingsGroup title={t`Dictation`}>
      {accountId && <SettingsRow label={t`Dictation processing`}
        description={value.networkTranscriptionAccount === accountId ? t`Mycellios sends recordings of up to 30 seconds to the network and uses your credits. Spanish and English.` : t`Choose where dictation is processed. Network transcription uses credits.`}
        control={<OptionSelect aria-label={t`Dictation processing`}
          value={value.networkTranscriptionAccount === accountId ? "network" : "device"}
          options={[{ value: "device", label: t`Device or connected provider` }, { value: "network", label: t`Mycellios network · uses credits` }]}
          onValueChange={choice => save({ networkTranscriptionAccount: choice === "network" ? accountId : "",
            ...(choice === "network" && !["auto", "es", "en"].includes(value.dictationLanguage) ? { dictationLanguage: "auto" } : {}) })} />} />}

      <SettingsRow label={t`Dictation model`} description={autoCohere && cohereSelected ? t`Automatic uses Cohere Transcribe 2 Nano on this computer.` : t`Choose automatic routing, local transcription, your device or a connected service.`}
        control={<OptionSelect aria-label={t`Dictation model`} value={value.dictationEngine === "cohere" && !hasCohere ? "auto" : value.dictationEngine} disabled={Boolean(operation) || value.networkTranscriptionAccount === accountId}
          options={[{ value: "auto", label: t`Automatic` }, ...(native ? [{ value: "local", label: "Parakeet TDT 0.6B v3" }] : []),
            ...(hasCohere ? [{ value: "cohere", label: "Cohere Transcribe 2 Nano" }] : []),
            { value: "device", label: t`Device dictation` }, { value: "provider", label: t`Connected provider` }]}
          onValueChange={choice => {
            save({ dictationEngine: choice as GeneralPreferences["dictationEngine"] });
            if (status?.models?.cohere?.ready && (choice === "cohere" || (choice === "auto" && !canAutomaticallyUseCohere(status))))
              void changeModel("cohere");
          }} />} />
      {native && (separateModels
        ? modelRow("asr", "Parakeet TDT 0.6B v3", t`Transcribes on this computer and detects the language automatically.`)
        : modelRow("both", "Parakeet TDT 0.6B v3 + Supertonic 3", t`Transcribe and speak on this computer.`))}
      {hasCohere && modelRow("cohere", "Cohere Transcribe 2 Nano", t`Transcribes on this computer and uses GPU acceleration when available.`)}
      <SettingsRow label={t`Dictation language`} description={cohereSelected ? t`Choose a language for Cohere or let it detect the language automatically.` : localDictation ? t`Parakeet detects the spoken language automatically. Choose a connected service to fix a language.` : t`Language hint for the browser and connected transcription services.`}
        control={<OptionSelect aria-label={t`Dictation language`} value={localDictation || (cohereSelected && !cohereLocaleAvailable) ? "auto" : value.dictationLanguage} disabled={localDictation} className="w-48 max-w-full"
          options={[{ value: "auto", label: t`Automatic` }, ...UI_LOCALES.filter(locale => cohereSelected
            ? COHERE_DICTATION_LANGUAGES.includes(locale.split("-")[0]!)
            : !accountId || value.networkTranscriptionAccount !== accountId || locale === "es" || locale === "en").map(locale => ({ value: locale, label: UI_LOCALE_LABELS[locale] }))]}
          onValueChange={dictationLanguage => save({ dictationLanguage })} />} />
    </SettingsGroup>
    <SettingsGroup title={t`Spoken replies`}>
    {(native || accountId) && <>
      <SettingsRow label={t`Voice conversation output`}
        description={antseedSelected
          ? t`Reply text is sent to Kokoro through AntSeed in Spanish or English and uses your Mycellios credits.`
          : networkSelected
          ? t`Mycellios reads replies in Spanish and English using your connected account and credits. Dictation uses your existing settings.`
          : conversationOutput === "local" ? t`Local voice stays on this computer and uses no credits.` : conversationOutput === "device" ? t`Uses installed device voices without uploading text.` : t`Reply text is sent to your connected voice provider, which may charge your account.`}
        control={<OptionSelect
          aria-label={t`Voice conversation output`}
          value={conversationOutput}
          options={[
            ...(native ? [{ value: "local", label: t`Local · Supertonic 3` }] : []),
            { value: "provider", label: t`Connected provider` },
            ...(browserSpeechAvailable() ? [{ value: "device", label: t`Device voices · no credits` }] : []),
            ...(accountId ? [
              { value: "network", label: t`Mycellios network · uses credits` },
              { value: "antseed", label: t`Kokoro via AntSeed · uses credits` },
            ] : []),
          ]}
          onValueChange={choice => {
            if ((choice === "network" || choice === "antseed") && accountId) {
              save({ networkSpeechAccount: accountId, networkAntseedSpeechAccount: choice === "antseed" ? accountId : "" });
            }
            if (choice === "local" || choice === "provider" || choice === "device") {
              save({ speechEngine: choice, ...(networkSelected ? { networkSpeechAccount: "", networkAntseedSpeechAccount: "" } : {}) });
            }
          }}
        />} />
    </>}

      {separateModels && modelRow("tts", "Supertonic 3", t`Reads replies aloud on this computer.`)}
      <SettingsRow label={<Label htmlFor={id}>{t`Read new replies aloud`}</Label>} description={t`Read new replies in the open chat on this device. Existing Mico voice preferences still apply.`}
        control={<Switch id={id} checked={value.readReplies} onCheckedChange={readReplies => save({ readReplies })} />} />
      <SettingsRow label={<Label htmlFor={`${id}-realtime`}>{t`Live voice`}</Label>}
        description={realtime?.payer === "credits"
          ? t`Calls and voice conversations answer as you speak and you can interrupt. Uses your Credits at cost, up to ${realtime.maxMinutes ?? 15} minutes per call. You can also switch it from the voice conversation.`
          : realtime?.payer === "own_key"
            ? t`Calls and voice conversations answer as you speak and you can interrupt. Uses your OpenAI voice key, charged by OpenAI. You can also switch it from the voice conversation.`
            : realtime && !realtime.enabled
              ? t`This server does not offer live voice yet; calls keep the standard voice.`
              : t`Calls and voice conversations answer as you speak and you can interrupt. Add Credits or an OpenAI voice key to use it.`}
        control={<Switch id={`${id}-realtime`} checked={value.realtimeCalls} onCheckedChange={realtimeCalls => save({ realtimeCalls })} />} />
      <SettingsRow label={t`Voice`} control={<div className="flex min-w-0 items-center gap-2">
        <Button variant="ghost" size="sm" disabled={!canPreview} onClick={() => { if (previewRunning.current) stopPreview(); else void previewNetworkVoice(); }}>{previewing ? t`Stop` : t`Listen`}</Button>
        {conversationOutput === "device" ? <OptionSelect aria-label={t`Device voice`} value={value.deviceVoice} className="w-36 max-w-full"
          options={[{ value: "default", label: t`Automatic` }, ...voices.map(voice => ({ value: voice.voiceURI, label: `${voice.name} · ${voice.lang}` }))]}
          onValueChange={deviceVoice => save({ deviceVoice })} /> : <span className="max-w-32 truncate text-sm text-muted-foreground">{networkSelected ? "Kokoro" : conversationOutput === "local" ? "Supertonic 3" : t`Configured provider voice`}</span>}
      </div>} description={networkSelected ? t`Preview uses your Mycellios credits.` : conversationOutput === "device" ? t`Uses installed device voices without uploading text.` : undefined} />
      <SettingsRow label={t`Playback speed`} control={<OptionSelect aria-label={t`Playback speed`} value={String(value.speechSpeed)} className="w-48 max-w-full"
        options={[0.75, 1, 1.25, 1.5, 2].map(speed => ({ value: String(speed), label: `${speed}×` }))}
        onValueChange={speed => save({ speechSpeed: Number(speed) })} />} />
    </SettingsGroup>
    {error && <div className="space-y-3">
      <p role="alert" className="text-sm text-destructive">{error}</p>
      {networkSelected && <div className="flex flex-wrap gap-2">
        {onModels && <Button size="sm" variant="outline" onClick={onModels}>{t`Models and connections`}</Button>}
        {native && <Button size="sm" variant="outline" onClick={() => save({ speechEngine: "local", networkSpeechAccount: "" })}>{t`Use local voice`}</Button>}
      </div>}
    </div>}
  </div>;
}
