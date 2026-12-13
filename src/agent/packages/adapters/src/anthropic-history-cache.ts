/**
 * Lets the next turn reuse the conversation history from the prompt cache.
 *
 * Pi marks the tools, the system prompt and the last user message. The last user message
 * carries per-turn content (time, notes, recalled memory), and the next turn stores it
 * differently, so without another mark every turn re-reads the whole history. This adds one
 * mark at the end of the stable history: the message just before the turn's own prompt.
 * Anthropic allows four marks; a second system mark (OAuth's fixed identity block) is the
 * one given up, since a later mark already covers that prefix.
 */
type Block = { type?: string; cache_control?: unknown } & Record<string, unknown>;
type Message = { role?: string; content?: string | Block[] };
type Payload = { system?: Block[] | string; tools?: Block[]; messages?: Message[] };

const MAX_MARKS = 4;
const MARKABLE = new Set(["text", "image", "tool_use", "tool_result", "document"]);

function isToolResultMessage(message: Message) {
  return Array.isArray(message.content) && message.content.length > 0 &&
    message.content.every((block) => block?.type === "tool_result");
}

function marked(blocks: unknown): Block[] {
  return Array.isArray(blocks) ? (blocks as Block[]).filter((block) => block?.cache_control) : [];
}

/** Returns a copy with the history mark added, or undefined when nothing should change. */
export function withStableHistoryCacheMark(input: unknown): unknown {
  if (!input || typeof input !== "object") return undefined;
  const payload = input as Payload;
  const messages = payload.messages;
  if (!Array.isArray(messages) || messages.length < 2) return undefined;
  const template = [...messages].reverse().flatMap((message) => marked(message.content))[0]?.cache_control ??
    marked(payload.system)[0]?.cache_control;
  // Caching is off for this call (or another provider shape): leave it alone.
  if (!template) return undefined;
  // The turn starts at its last prompt: the last user message that is not only tool results.
  let prompt = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role === "user" && !isToolResultMessage(message)) { prompt = index; break; }
  }
  if (prompt <= 0) return undefined;
  const target = messages[prompt - 1]!;
  const content = typeof target.content === "string"
    ? [{ type: "text", text: target.content } as Block]
    : Array.isArray(target.content) ? target.content : [];
  if (content.some((block) => block?.cache_control)) return undefined;
  let at = -1;
  for (let index = content.length - 1; index >= 0; index -= 1) {
    if (MARKABLE.has(String(content[index]?.type)) && !(content[index]?.type === "text" && !content[index]?.text)) { at = index; break; }
  }
  if (at < 0) return undefined;
  const system = Array.isArray(payload.system) ? payload.system.map((block) => ({ ...block })) : payload.system;
  const count = marked(system).length + marked(payload.tools).length +
    messages.reduce((sum, message) => sum + marked(message.content).length, 0);
  if (count >= MAX_MARKS) {
    const systemMarks = Array.isArray(system) ? system.filter((block) => block.cache_control) : [];
    if (systemMarks.length < 2 || count - 1 >= MAX_MARKS) return undefined;
    delete systemMarks[0]!.cache_control;
  }
  const nextContent = content.map((block, index) => index === at ? { ...block, cache_control: template } : block);
  return {
    ...payload,
    ...(system !== undefined ? { system } : {}),
    messages: messages.map((message, index) => index === prompt - 1 ? { ...message, content: nextContent } : message),
  };
}
