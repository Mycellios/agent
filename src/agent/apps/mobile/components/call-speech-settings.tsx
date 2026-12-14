import { getLocales } from "expo-localization";
import { MenuView } from "@expo/ui/community/menu";
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { deviceVoices, voiceLabel } from "../lib/bot-voices";
import { loadCallSpeech, saveCallVoice } from "../lib/call-speech";
import { useI18n } from "../lib/i18n";
import { useMobileTokens } from "../lib/native";
import { useCallSession } from "../lib/call-session";
import * as dictation from "../lib/dictation";
import { getVoicePlaybackState, speakText, stopVoicePlayback } from "../lib/voice";
import { NativeActionButton } from "./native-action-button";

export function CallSpeechSettings({ disabled }: { disabled: boolean }) {
  const { t } = useI18n();
  const tokens = useMobileTokens();
  const call = useCallSession();
  const [heard, setHeard] = useState("");
  const [listening, setListening] = useState(false);
  const mic = useRef<AbortController | null>(null);
  const sampleId = "call-voice-preview";
  useFocusEffect(useCallback(() => {
    setListening(false);
    setHeard("");
    return () => {
      mic.current?.abort();
      if (getVoicePlaybackState().messageId === sampleId) stopVoicePlayback();
    };
  }, []));
  const [voices, setVoices] = useState<Awaited<ReturnType<typeof deviceVoices>>>([]);
  const [phoneLanguage, setPhoneLanguage] = useState("");
  const [chosen, setChosen] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let mounted = true;
    void deviceVoices(true).then(async list => {
      const choice = await loadCallSpeech(list);
      if (mounted) {
        setVoices(list);
        setPhoneLanguage(getLocales()[0]?.languageTag ?? "");
        setChosen(choice?.voice ?? "");
      }
    }).catch(() => {
      if (mounted) setError(t("Could not load voice settings"));
    }).finally(() => { if (mounted) setBusy(false); });
    return () => { mounted = false; };
  }, [t]);

  async function select(id: string) {
    if (busy || disabled || call || listening) return;
    setBusy(true);
    setError("");
    try {
      await saveCallVoice(id);
      setChosen(id);
    } catch {
      setError(t("Could not save that preference"));
    } finally {
      setBusy(false);
    }
  }

  const voice = voices.find(item => item.identifier === chosen);
  async function testMic() {
    if (mic.current) {
      mic.current.abort();
      setListening(false);
      return;
    }
    const test = new AbortController();
    mic.current = test;
    setListening(true);
    setHeard("");
    setError("");
    function finish(text: string) {
      if (test.signal.aborted) return;
      test.abort();
      setListening(false);
      if (text) setHeard(text);
      else setError(t("Could not hear that."));
    }
    const timer = setTimeout(() => finish(""), 12000);
    test.signal.onabort = () => {
      clearTimeout(timer);
      mic.current = null;
    };
    try {
      const available = await dictation.available();
      if (test.signal.aborted) return;
      if (!available) {
        finish("");
        setError(t("Allow microphone and speech recognition access in your phone settings."));
        return;
      }
      const choice = await loadCallSpeech(voices);
      if (test.signal.aborted) return;
      await dictation.listen({
        signal: test.signal,
        lang: choice?.language,
        onFinal: finish,
        onGiveUp: () => finish(""),
      });
    } catch {
      finish("");
    }
  }

  async function listen() {
    setBusy(true);
    setError("");
    try {
      const sample = (voice?.language ?? phoneLanguage)?.startsWith("es")
        ? "Hola, así sonará mi voz en la llamada."
        : t("Hi, this is how I'll sound when I read replies out loud.");
      if (!await speakText(sample, { deviceOnly: true, deviceVoice: voice?.identifier, messageId: sampleId })) {
        setError(t("Could not play a sample"));
      }
    } catch {
      setError(t("Could not play a sample"));
    } finally {
      setBusy(false);
    }
  }

  return <View>
    {voices.length > 0 && <MenuView title={t("Voice")}
      actions={[{ id: "", title: t("Default") }, ...voices.map(item => ({
        id: item.identifier, title: voiceLabel(item),
      }))].map(item => ({ ...item, state: item.id === chosen ? "on" as const : "off" as const }))}
      onPressAction={event => void select(event.nativeEvent.event)}>
      <Text accessibilityRole="button" style={{ padding: 14, color: tokens.link }}>
        {t("Language")} · {t("Voice")} — {voice ? voiceLabel(voice) : t("Default")}
      </Text>
    </MenuView>}
    <NativeActionButton label={t("Hear a sample")} disabled={disabled || busy || listening || !!call} onPress={() => void listen()} />
    <NativeActionButton label={listening ? t("Stop") : t("Test microphone")} prominence="quiet"
      disabled={!listening && (disabled || busy || !!call)} onPress={() => void testMic()} />
    {listening || heard ? <Text style={{ color: tokens.foreground }}>{listening ? t("Listening") : heard}</Text> : null}
    {error ? <Text style={{ color: tokens.destructive }}>{error}</Text> : null}
  </View>;
}
