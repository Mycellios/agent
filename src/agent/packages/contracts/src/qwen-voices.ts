// Public preferences and URL parameters are stable aliases, never arbitrary provider IDs.
export const QWEN_VOICES = ["default", "brisa", "albor"] as const;
export type QwenVoice = typeof QWEN_VOICES[number];

export function qwenVoice(value: unknown): QwenVoice {
  return QWEN_VOICES.find(id => id === value) ?? "default";
}
