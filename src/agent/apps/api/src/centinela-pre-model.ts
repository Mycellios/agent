// PRE only. The executor reaches its model through the Unix socket of the service that holds
// the OmniRoute key (scripts/centinela-pre-model.mjs). No TCP alternative and no credential.
import { type IncomingMessage, request } from "node:http";
import { Readable } from "node:stream";

export const PRE_MODEL = "centinela-qa";

export async function preModelFetch(
  body: string,
  signal: AbortSignal,
  socketPath = "/run/qa-omniroute-pre/model.sock",
) {
  const stream = await new Promise<IncomingMessage>((resolve, reject) => {
    request(
      {
        socketPath,
        path: "/v1/chat/completions",
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        agent: false,
      },
      resolve,
    )
      .on("error", reject)
      .end(body);
  });
  if (stream.statusCode !== 200 || stream.headers["content-type"] !== "text/event-stream") {
    stream.destroy();
    throw Error("PRE model unavailable");
  }
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
    headers: { "Content-Type": "text/event-stream" },
  });
}
