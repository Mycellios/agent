import type { ProductEvent, ThreadSnapshot } from "@mycellios/contracts";

type Subscribe = (
  input: { botId: string; cursor: number },
  options: { signal: AbortSignal },
) => Promise<AsyncIterable<ProductEvent>>;

/**
 * A spoken follow-up can move to another run. Replay from the cursor before the write,
 * including claims made while the server was responding. Retry only the read.
 */
export async function claimedCallRun(
  subscribe: Subscribe,
  botId: string,
  before: Pick<ThreadSnapshot, "cursor" | "threadId">,
  id: string,
  signal: AbortSignal,
) {
  if (signal.aborted) return;
  let stop!: () => void;
  const aborted = new Promise<undefined>((resolve) => {
    stop = () => resolve(undefined);
    signal.addEventListener("abort", stop, { once: true });
  });
  const listen = async () => {
    if (signal.aborted) return;
    const events = await subscribe({ botId, cursor: before.cursor }, { signal });
    for await (const event of events) {
      if (signal.aborted) return;
      if (
        event.type !== "run.steering.claimed" ||
        event.botId !== botId ||
        event.threadId !== before.threadId ||
        event.seq <= before.cursor ||
        !event.runId
      )
        continue;
      const { steeringIds, nextMessageSeq } = event.payload;
      if (
        Array.isArray(steeringIds) &&
        steeringIds.includes(id) &&
        typeof nextMessageSeq === "number" &&
        Number.isSafeInteger(nextMessageSeq) &&
        nextMessageSeq >= 0
      ) {
        return { runId: event.runId, minSeq: nextMessageSeq };
      }
    }
  };
  try {
    const receive = () => Promise.race([listen().catch(() => undefined), aborted]);
    return (await receive()) ?? (signal.aborted ? undefined : await receive());
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
