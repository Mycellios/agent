/**
 * Lets GPT-6.2 and later reuse the prompt cache on the ChatGPT (Codex) backend.
 *
 * Those models place the request's top-level `instructions` after the conversation, so the whole
 * system prompt is read again, uncached, on every call. Sending the same text as the first
 * conversation item keeps it in the cached prefix. Newer pi-ai releases do this themselves:
 * remove this file when the pinned release does.
 */
function appendsInstructions(modelId: string): boolean {
  const version = /^gpt-(\d+)(?:\.(\d+))?(?:-|$)/.exec(modelId);
  if (!version) return false;
  const major = Number(version[1]);
  return major > 6 || (major === 6 && Number(version[2] ?? 0) >= 2);
}

/** Returns a copy with the instructions leading the input, or undefined when nothing changes. */
export function withLeadingCodexInstructions(payload: unknown, modelId: string): unknown {
  if (!payload || typeof payload !== "object" || !appendsInstructions(modelId)) return undefined;
  const { instructions, ...body } = payload as { instructions?: unknown; input?: unknown };
  if (typeof instructions !== "string" || !instructions || !Array.isArray(body.input))
    return undefined;
  return { ...body, input: [{ role: "developer", content: instructions }, ...body.input] };
}
