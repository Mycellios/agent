/**
 * Anthropic caches a request up to each cache breakpoint, and pi-ai sends a Mico's whole system
 * prompt as one text block with one breakpoint. Memory, open notes, the teammate list, referenced
 * tickets and a routine's handoff change between turns, so one changed note made every turn write
 * the whole ~20k-token prompt again: production routines read only the ~4k-token tool list from
 * cache on their first call. Moving those blocks into a second system block, after a breakpoint
 * of its own, lets the stable instructions be read from cache across turns and runs.
 *
 * The blocks keep their tags; the stable text keeps an empty `<tag/>` where each one was.
 */
export const VOLATILE_SYSTEM_BLOCKS = [
  "teammate_directory",
  "durable_memory",
  "personal_memory",
  "recalled_memory",
  "scratchpad_open",
  "tickets_referenced",
  "routine_handoff",
  "routine_daily_summary",
] as const;

/** Anthropic accepts at most four cache breakpoints per request. */
const MAX_CACHE_BREAKPOINTS = 4;

export const VOLATILE_SYSTEM_HEADER =
  "Context for this turn. It changes between turns; each empty tag above stands for the block of the same name here.";

export function splitVolatileSystem(text: string): { stable: string; volatile: string[] } {
  const volatile: string[] = [];
  let stable = text;
  for (const tag of VOLATILE_SYSTEM_BLOCKS) {
    stable = stable.replace(new RegExp(String.raw`<${tag}>[\s\S]*?</${tag}>`, "g"), (block) => {
      volatile.push(block);
      return `<${tag}/>`;
    });
  }
  return { stable, volatile };
}

type Block = { type?: unknown; text?: unknown; cache_control?: unknown; [key: string]: unknown };

function countBreakpoints(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + countBreakpoints(item), 0);
  if (!value || typeof value !== "object") return 0;
  let count = "cache_control" in value && (value as Block).cache_control ? 1 : 0;
  const content = (value as { content?: unknown }).content;
  if (Array.isArray(content)) count += countBreakpoints(content);
  return count;
}

/**
 * Splits the cached system block of an Anthropic Messages payload. Returns a new payload, or
 * undefined when nothing changed (no system array, no cached block or no volatile block).
 */
export function splitCachedSystemBlock(payload: unknown): unknown {
  const request = payload as { system?: unknown; tools?: unknown; messages?: unknown } | null | undefined;
  if (!request || !Array.isArray(request.system)) return undefined;
  const system = request.system as Block[];
  let index = -1;
  for (let i = system.length - 1; i >= 0 && index < 0; i -= 1) {
    const block = system[i];
    if (block?.type === "text" && typeof block.text === "string" && block.cache_control) index = i;
  }
  if (index < 0) return undefined;
  const cached = system[index]!;
  const { stable, volatile } = splitVolatileSystem(cached.text as string);
  if (!volatile.length) return undefined;
  const next: Block[] = [
    ...system.slice(0, index),
    { ...cached, text: stable },
    { type: "text", text: `${VOLATILE_SYSTEM_HEADER}\n\n${volatile.join("\n\n")}`, cache_control: cached.cache_control },
    ...system.slice(index + 1),
  ];
  // The new breakpoint must fit Anthropic's limit: drop the ones before the stable block first
  // (it already covers that prefix), then the volatile block's own.
  let over = countBreakpoints(request.tools) + countBreakpoints(next) + countBreakpoints(request.messages) - MAX_CACHE_BREAKPOINTS;
  for (let i = 0; over > 0 && i < index; i += 1) {
    if (!next[i]?.cache_control) continue;
    const { cache_control: _dropped, ...rest } = next[i]!;
    next[i] = rest;
    over -= 1;
  }
  if (over > 0) {
    const { cache_control: _dropped, ...rest } = next[index + 1]!;
    next[index + 1] = rest;
  }
  return { ...request, system: next };
}

type PayloadHook = (payload: unknown, model: never) => unknown;

/** Stream options with the split added after any onPayload hook already there. */
export function withStableSystemCache<O extends object>(options: O | undefined): O {
  const previous = (options as { onPayload?: PayloadHook } | undefined)?.onPayload;
  return {
    ...(options ?? {}),
    onPayload: async (payload: unknown, model: never) => {
      const replaced = previous ? await previous(payload, model) : undefined;
      return splitCachedSystemBlock(replaced ?? payload) ?? replaced;
    },
  } as O;
}
