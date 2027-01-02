import { QwenVoicePicker } from "./QwenVoicePicker";
import { useLingui } from "@lingui/react/macro";
import { canAutomaticallyUseCohere, COHERE_DICTATION_LANGUAGES, type LocalVoiceModelKind } from "@mycellios/contracts";
import { Button, Label, OptionSelect, Switch } from "@mycellios/ui-web";
import { Disclosure } from "@mycellios/ui-web/components/ui/disclosure";
import { isAndroidHost } from "../../lib/android-host";
import { prefersServerDictation, webSpeechAvailable } from "../../lib/dictation";
import { MicrophoneTest } from "./MicrophoneTest";
import { SystemDictationSettings } from "./SystemDictationSettings";
import { useEffect, useId, useRef, useState } from "react";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";
import { desktopBridge } from "../../lib/desktop";
import { networkDictationByDefault, setGeneralPreferences, useGeneralPreferences, type GeneralPreferences } from "../../lib/general-preferences";
import { UI_LOCALES, UI_LOCALE_LABELS } from "../../lib/ui-locale";
import { liveVoiceSelected, useRealtimeStatus } from "../../lib/realtime-status";
import { browserSpeechAvailable, speaker } from "../../lib/tts";
import { errorText } from "../../lib/user-error";

export function DeviceVoiceSettings({ accountId, previewBotId, spaceId, onModels, onBusyChange, onOpen, voiceTarget }: {
  onOpen?: () => void;
  voiceTarget?: { name: string; providerReady?: boolean; transcribe?: boolean };
  accountId?: string; previewBotId?: string; spaceId?: string | null; onModels?: () => void; onBusyChange?: (busy: boolean) => void;
}) {
  const { t, i18n } = useLingui(); const id = useId(); const prefs = useGeneralPreferences();
  const realtime = useRealtimeStatus(spaceId);
  const value = { ...prefs, realtimeCalls: liveVoiceSelected(prefs, realtime) };
  const qwenLive = value.realtimeCalls && realtime?.qwen;
  const native = desktopBridge()?.localVoice;
  const [status, setStatus] = useState<Awaited<ReturnType<NonNullable<typeof native>["status"]>>>();
  const [operation, setOperation] = useState<LocalVoiceModelKind | "both">();
  const operationLock = useRef(false);
  useEffect(() => { onBusyChange?.(Boolean(operation)); }, [operation, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  const [error, setError] = useState("");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [sampling, setSampling] = useState(false);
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
  async function previewVoice() {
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
        browser: conversationOutput === "device",
        language: value.dictationLanguage === "auto" ? undefined : language,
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
      if (Object.keys(patch).some(key => ["realtimeCalls", "speechEngine", "networkSpeechAccount", "networkAntseedSpeechAccount", "dictationLanguage", "deviceVoice", "speechSpeed"].includes(key))) stopPreview();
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
  const deviceOutput = value.speechEngine === "device" ||
    (!native && !voiceTarget?.providerReady && value.speechEngine === "local" && browserSpeechAvailable());
  const conversationOutput = networkSelected ? (antseedSelected ? "antseed" : "network") : deviceOutput ? "device" : native ? value.speechEngine : "provider";
  const networkInput = Boolean(accountId && value.networkTranscriptionAccount === accountId);
  // Phones start on the network until the person chooses; the choice is saved either way.
  const networkDictation = networkInput || networkDictationByDefault(value, prefersServerDictation());
  const deviceAvailable = browserSpeechAvailable() && (isAndroidHost() || webSpeechAvailable());
  const deviceInput = value.dictationEngine === "device" ||
    (value.dictationEngine === "auto" && !voiceTarget?.transcribe && !native);
  const mode = value.realtimeCalls ? "live"
    : networkInput && conversationOutput === "network" ? "network"
    : deviceAvailable && !networkInput && deviceInput && conversationOutput === "device" ? "device" : "custom";
  const [confirmNetwork, setConfirmNetwork] = useState(false);
  useEffect(() => setConfirmNetwork(false), [accountId, spaceId]);
  const language = value.dictationLanguage === "auto" ? i18n.locale : value.dictationLanguage;
  const matchingVoices = voices.filter(voice => voice.lang.split(/[-_]/)[0] === language.split("-")[0]);
  const hasCohere = Boolean(status?.models?.cohere);
  const autoCohere = value.dictationEngine === "auto" && canAutomaticallyUseCohere(status);
  const cohereSelected = (autoCohere || (hasCohere && value.dictationEngine === "cohere")) &&
    !(accountId && value.networkTranscriptionAccount === accountId);
  const cohereLocaleAvailable = COHERE_DICTATION_LANGUAGES.includes(value.dictationLanguage.split("-")[0]!);
  const localDictation = !cohereSelected && value.networkTranscriptionAccount !== accountId && Boolean(native && (value.dictationEngine === "local" || value.dictationEngine === "auto" && (status?.models?.asr.ready ?? status?.ready)));
  const canPreview = !operation && (networkSelected ? Boolean(previewBotId) : conversationOutput === "device" ? browserSpeechAvailable() && voices.length > 0 : conversationOutput === "local" ? Boolean(status?.models?.tts.ready ?? status?.ready) : Boolean(previewBotId));
  const listedVoices = value.dictationLanguage === "auto" || !matchingVoices.length ? voices : matchingVoices;
  return <div className="rk-general-settings mb-6 space-y-4">
    <SettingsGroup title={t`Talk with your Mico`}>
      <SettingsRow layout={qwenLive ? "inline" : undefined} label={t`Voice source`} control={<OptionSelect aria-label={t`Voice source`} value={confirmNetwork ? "network" : mode}
        disabled={Boolean(operation)} className="w-60 max-w-full"
        options={[
          ...(value.realtimeCalls || realtime?.qwen ? [{ value: "live", label: realtime?.qwen ? `Qwen · ${t`Credits`}` : t`Live voice` }] : []),
          ...(deviceAvailable ? [{ value: "device", label: realtime?.qwen ? t`This device` : t`This device · recommended` }] : []),
          ...(accountId ? [{ value: "network", label: t`Mycellios network · uses credits` }] : []),
          ...(mode === "custom" ? [{ value: "custom", label: t`Manual` }] : []),
        ]}
        onValueChange={choice => {
          setConfirmNetwork(choice === "network" && mode !== "network");
          if (choice === "live") save({ realtimeCalls: true });
          if (choice === "device" && deviceAvailable) save({
            speechEngine: "device", dictationEngine: "device", realtimeCalls: false,
            networkSpeechAccount: "", networkTranscriptionAccount: "", networkAntseedSpeechAccount: "",
          });
        }} />}
        description={confirmNetwork || value.realtimeCalls ? undefined : mode === "device" ? t`Device voices · no credits` : networkInput || networkSelected ? t`Mycellios network · uses credits` : undefined}>
        {confirmNetwork && accountId && <div className="mt-2 space-y-3">
          <p className="text-sm">{t`Mycellios sends recordings of up to 30 seconds to the network and uses your credits. Spanish and English.`}</p>
          <p className="text-sm">{t`Preview uses your Mycellios credits.`}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" className="max-md:min-h-11" onClick={() => {
              save({ networkSpeechAccount: accountId, networkTranscriptionAccount: accountId,
                networkAntseedSpeechAccount: "", realtimeCalls: false,
                dictationLanguage: language === "es" ? "es" : "en" });
              setConfirmNetwork(false);
            }}>{t`Use Mycellios credits`}</Button>
            <Button size="sm" className="max-md:min-h-11" variant="ghost" onClick={() => setConfirmNetwork(false)}>{t`Cancel`}</Button>
          </div>
        </div>}
      </SettingsRow>
      {!confirmNetwork && (value.realtimeCalls || (realtime?.enabled && realtime.payer)) && (
      <SettingsRow layout="inline" label={<Label htmlFor={`${id}-realtime`}>{t`Live voice`}</Label>}
        description={qwenLive && realtime?.omni
          ? t`Qwen Omni · Up to ${realtime.maxMinutes ?? 15} min · Up to 0.20 Credits including the 4% fee`
          : qwenLive && realtime?.payer === "credits"
          ? t`Credits at cost · up to ${realtime.maxMinutes ?? 15} min per call`
          : realtime?.payer === "credits"
          ? t`Calls and voice conversations answer as you speak and you can interrupt. Uses your Credits at cost, up to ${realtime.maxMinutes ?? 15} minutes per call. You can also switch it from the voice conversation.`
          : realtime?.payer === "own_key"
            ? t`Calls and voice conversations answer as you speak and you can interrupt. Uses your OpenAI voice key, charged by OpenAI. You can also switch it from the voice conversation.`
            : realtime && !realtime.enabled
              ? t`This server does not offer live voice yet; calls keep the standard voice.`
              : t`Calls and voice conversations answer as you speak and you can interrupt. Add Credits or an OpenAI voice key to use it.`}
        control={<Switch id={`${id}-realtime`} checked={value.realtimeCalls} onCheckedChange={realtimeCalls => save({ realtimeCalls })} />} />
      )}
      {!confirmNetwork && <>
      {qwenLive ? <QwenVoicePicker omni={realtime?.omni} key={JSON.stringify([accountId, spaceId])} value={value.qwenVoice}
        onChange={qwenVoice => save({ qwenVoice })} onPlaying={setSampling} /> :
      <SettingsRow label={t`Language`} description={value.realtimeCalls ? undefined : cohereSelected ? t`Choose a language for Cohere or let it detect the language automatically.` : localDictation ? t`Parakeet detects the spoken language automatically. Choose a connected service to fix a language.` : undefined}
        control={<OptionSelect aria-label={t`Language`} value={!value.realtimeCalls && (localDictation || (cohereSelected && !cohereLocaleAvailable)) ? "auto" : value.dictationLanguage} disabled={!value.realtimeCalls && localDictation} className="w-48 max-w-full"
          options={[{ value: "auto", label: t`Automatic` }, ...UI_LOCALES.filter(locale => value.realtimeCalls || (cohereSelected
            ? COHERE_DICTATION_LANGUAGES.includes(locale.split("-")[0]!)
            : (!networkInput && !networkSelected) || locale === "es" || locale === "en")).map(locale => ({ value: locale, label: UI_LOCALE_LABELS[locale] }))]}
          onValueChange={dictationLanguage => save({ dictationLanguage,
            ...(dictationLanguage !== "auto" && !voices.some(v => v.voiceURI === value.deviceVoice && v.lang.split(/[-_]/)[0] === dictationLanguage.split("-")[0]) ? { deviceVoice: "default" } : {}) })} />} />}
      {!value.realtimeCalls && <SettingsRow label={t`Voice`} control={<div className="flex w-full min-w-0 items-center gap-2 sm:w-60">
        {conversationOutput === "device" ? <OptionSelect aria-label={t`Device voice`} value={listedVoices.some(v => v.voiceURI === value.deviceVoice) ? value.deviceVoice : "default"} className="min-w-0 max-w-full flex-1"
          options={[{ value: "default", label: t`Automatic` }, ...listedVoices.map(voice => ({ value: voice.voiceURI, label: `${voice.name} · ${voice.lang}` }))]}
          onValueChange={deviceVoice => save({ deviceVoice })} /> : <span className="max-w-32 truncate text-sm text-muted-foreground">{networkSelected ? "Kokoro" : conversationOutput === "local" ? "Supertonic 3" : t`Configured provider voice`}</span>}
        <Button variant="outline" size="sm" className="shrink-0 max-md:min-h-11" disabled={!canPreview || confirmNetwork} onClick={() => { if (previewRunning.current) stopPreview(); else void previewVoice(); }}>{previewing ? t`Stop` : t`Listen`}</Button>
      </div>} description={networkSelected ? t`Preview uses your Mycellios credits.` : conversationOutput === "provider" ? t`Reply text is sent to your connected voice provider, which may charge your account.` : undefined} />}
      </>}
      <MicrophoneTest key={JSON.stringify([accountId, spaceId])} />
      {onOpen && qwenLive && !confirmNetwork ? <div className="p-3">
        <Button className="w-full max-md:min-h-11" disabled={sampling || Boolean(operation)} onClick={onOpen}>
          {t`Start talking`}{voiceTarget?.name ? ` · ${voiceTarget.name}` : ""}
        </Button>
      </div> : onOpen ? <SettingsRow label={voiceTarget?.name ?? t`Talk with your Mico`}
        control={<Button className="w-full max-md:min-h-11 sm:w-auto" disabled={sampling || previewing || confirmNetwork || Boolean(operation)} onClick={onOpen}>{t`Start talking`}</Button>} />
        : <p className="px-4 py-3 text-sm text-muted-foreground">{t`Open a Mico chat to start a call.`}</p>}
    </SettingsGroup>
    {/* The first model check reads it whole from disk; the switch does not wait for it. */}
    {native?.prepareModel && <SystemDictationSettings
      model={!status?.models || status.models.asr.ready || status.models.cohere?.ready ? undefined
        : modelRow("asr", "Parakeet TDT 0.6B v3", t`Transcribes on this computer and detects the language automatically.`)} />}
    <Disclosure collapsibleInSettings summary={t`Advanced settings`} className="rk-settings-details" summaryClassName="w-full py-3 text-sm font-medium">
    <SettingsGroup title={t`Dictation`}>
      {accountId && <SettingsRow label={t`Dictation processing`}
        description={networkDictation ? t`Mycellios sends recordings of up to 30 seconds to the network and uses your credits. Spanish and English.` : t`Choose where dictation is processed. Network transcription uses credits.`}
        control={<OptionSelect aria-label={t`Dictation processing`}
          value={networkDictation ? "network" : "device"}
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
      <SettingsRow label={t`Playback speed`} control={<OptionSelect aria-label={t`Playback speed`} value={String(value.speechSpeed)} className="w-48 max-w-full"
        options={[0.75, 1, 1.25, 1.5, 2].map(speed => ({ value: String(speed), label: `${speed}×` }))}
        onValueChange={speed => save({ speechSpeed: Number(speed) })} />} />
    </SettingsGroup>
    </Disclosure>
    {error && <div className="space-y-3">
      <p role="alert" className="text-sm text-destructive">{error}</p>
      {networkSelected && <div className="flex flex-wrap gap-2">
        {onModels && <Button size="sm" variant="outline" onClick={onModels}>{t`Models and connections`}</Button>}
        {native && <Button size="sm" variant="outline" onClick={() => save({ speechEngine: "local", networkSpeechAccount: "" })}>{t`Use local voice`}</Button>}
      </div>}
    </div>}
  </div>;
}
