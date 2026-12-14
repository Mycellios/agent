import type { ProductEvent } from "@mycellios/contracts";
import { speakable, toUtterances } from "@mycellios/core";

const MAX_OPENING_CHARS = 160;

export const VOICE_REPLY_INSTRUCTIONS =
  "This turn is a live voice conversation. Start with one short, useful sentence in the caller's language. " +
  "Aim for about eight words in the first sentence when the answer permits. " +
  "Give the direct answer first when you know it. Skip an introduction and repeating the question. " +
  "Then continue with any detail the caller needs. Preserve requested wording and exact names and amounts. " +
  "If a tool or confirmation is necessary, do that work before asserting a result.";

export function firstVoiceSentence(text: string): string | undefined {
  const first = toUtterances(speakable(text), { minChars: 0, maxChars: MAX_OPENING_CHARS + 1 })[0];
  // Only a simple sentence ending in punctuation qualifies for one paid clip.
  if (!first || first.length < 12 || first.length > MAX_OPENING_CHARS ||
      !/^[\p{L}\p{N} ¿¡"'«»“”’.,:;()!?…%€$–—-]+[.!?…]["'»”’)]*$/u.test(first)) return;
  return first;
}

/** Prepares one complete sentence from the user-visible, redacted text stream.
 * The caller must independently confirm the sentence in the durable reply before playback. */
export async function followVoiceOpening(
  subscribe: () => Promise<AsyncIterable<ProductEvent>>,
  scope: { runId: string; botId: string; after: number; signal: AbortSignal },
  prepare: ((sentence: string) => void) | undefined,
  onDurableReply?: () => void,
): Promise<void> {
  let text = "";
  let started = false;
  let prepared = false;
  try {
    for await (const event of await subscribe()) {
      if (scope.signal.aborted) return;
      if (event.seq <= scope.after || event.runId !== scope.runId || event.botId !== scope.botId) continue;
      if (event.type === "run.completed" || event.type === "run.failed" || event.type === "run.cancelled" ||
          event.type === "run.waiting_input") {
        onDurableReply?.();
        return;
      }
      if (event.type === "thread.message.created" && event.payload.role === "bot") {
        onDurableReply?.();
        // A committed message can precede run completion. Keep the completion
        // signal even if the message is too long or unsuitable for early speech.
        prepared = true;
        continue;
      }
      if (!prepare || prepared || event.type !== "thread.progress" || event.payload.streaming !== true) continue;
      if (typeof event.payload.text === "string") {
        started = true;
        text = event.payload.text.slice(0, MAX_OPENING_CHARS + 4);
      } else if (started && typeof event.payload.delta === "string") {
        text += event.payload.delta.slice(0, MAX_OPENING_CHARS + 4 - text.length);
      }
      if (/[<>{}\[\]`*_#\\@]/u.test(text)) { prepared = true; continue; }
      const sentence = firstVoiceSentence(text);
      if (sentence) {
        prepare(sentence);
        if (!onDurableReply) return;
        prepared = true;
      }
      if (text.length > MAX_OPENING_CHARS) prepared = true;
    }
  } catch {
    // A dropped subscription leaves the normal finalized-reply path in charge.
  }
}
