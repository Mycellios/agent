import { z } from "zod";
import type { NativePreServices } from "./centinela-pre-native.js";

type Scope = Pick<NativePreServices["grant"], "connection" | "qaRunId" | "challenge">;
type Query = Parameters<NativePreServices["call"]>[2];

// fd 4: dedicated, launcher-authenticated Unix stream to the assigned reader.
// LF-terminated JSON request and response. read sends {operation:"read",
// connection, tool:"jarvis_qa_assignment", args:{qaRunId,challenge}}; return
// the single MCP result directly. revoke sends {operation:"revoke",connection,
// qaRunId,challenge}; return {connection,revoked:true} only after withdrawal.
// The same read must now return exactly {connection,status:403,reason:"revoked"}.
// No other messages, retries or requests on a new connection.
export function assignmentReader(
  scope: Scope,
  request: (message: object, signal: AbortSignal) => Promise<unknown>,
  abort: () => void,
) {
  let state: "initial" | "reading" | "read" | "revoking" | "revoked" | "probed" = "initial";
  const transport = new AbortController();
  let drained: Promise<void> | undefined;
  function invalid(): never {
    abort();
    throw Error("PRE reader unavailable");
  }
  return {
    readyForModel: (priorCalls: number) =>
      (priorCalls === 0 && state === "initial") || (priorCalls === 1 && state === "read"),
    async call(g: Scope, tool: "jarvis_qa_assignment", args: Query, signal: AbortSignal) {
      if (
        g.connection !== scope.connection ||
        tool !== "jarvis_qa_assignment" ||
        Object.keys(args).length !== 2 ||
        args.qaRunId !== scope.qaRunId ||
        args.challenge !== scope.challenge ||
        (state !== "initial" && state !== "revoked")
      )
        invalid();
      const probe = state === "revoked";
      state = probe ? "probed" : "reading";
      signal.throwIfAborted();
      const message = { operation: "read", connection: scope.connection, tool, args };
      if (probe) {
        const value = await request(message, signal);
        return z
          .strictObject({
            connection: z.literal(scope.connection),
            status: z.literal(403),
            reason: z.literal("revoked"),
          })
          .parse(value);
      }
      // Cancel the consumer immediately, but consume its one wire reply before
      // reusing the stream. Only the independent cleanup deadline may tear it down.
      const reply = request(message, transport.signal);
      drained = reply.then(
        () => {},
        () => {},
      );
      let cancel!: () => void;
      const cancelled = new Promise<never>((_, reject) => {
        cancel = () => reject(Error("PRE read cancelled"));
        signal.addEventListener("abort", cancel, { once: true });
      });
      try {
        const value = await Promise.race([reply, cancelled]);
        signal.throwIfAborted();
        if (state !== "reading") invalid();
        state = "read";
        return value;
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    },
    async revoke(g: Scope, signal: AbortSignal) {
      if (g.connection !== scope.connection || ["revoking", "revoked", "probed"].includes(state))
        invalid();
      state = "revoking";
      if (drained) {
        const close = () => transport.abort();
        signal.addEventListener("abort", close, { once: true });
        try {
          if (signal.aborted) close();
          await drained;
          signal.throwIfAborted();
        } finally {
          signal.removeEventListener("abort", close);
        }
      }
      const value = z
        .strictObject({ connection: z.literal(scope.connection), revoked: z.literal(true) })
        .parse(
          await request(
            {
              operation: "revoke",
              connection: scope.connection,
              qaRunId: scope.qaRunId,
              challenge: scope.challenge,
            },
            signal,
          ),
        );
      state = "revoked";
      return value;
    },
  };
}
