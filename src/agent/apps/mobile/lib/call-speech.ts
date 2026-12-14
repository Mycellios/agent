import { getLocales } from "expo-localization";
import { deviceVoices } from "./bot-voices";
import * as store from "./secure-store";

const key = "mycellios.call-voice";

export function saveCallVoice(id: string) {
  return id ? store.setItemAsync(key, id) : store.deleteItemAsync(key);
}

/** Only an installed offline voice can override the phone language and per-Mico voice. */
export async function loadCallSpeech(available?: Awaited<ReturnType<typeof deviceVoices>>) {
  const language = getLocales()[0]?.languageTag;
  const id = await store.getItemAsync(key).catch(() => null);
  if (id) {
    const voices = available ?? await deviceVoices(true).catch(() => []);
    const selected = voices.find(voice => voice.identifier === id);
    if (selected) return { language: selected.language, voice: selected.identifier };
  }
  return language ? { language, voice: undefined } : undefined;
}
