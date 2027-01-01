// Private process entry. Launch with scripts/centinela-pre-review and two
// authenticated Unix streams from the supervisor. No normal API imports this.
import { once } from "node:events";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { listenCentinelaPre, preReviewGrant } from "./centinela-pre.js";
import { preChannel } from "./centinela-pre-channel.js";
import { nativePreHost } from "./centinela-pre-native.js";
import { assignmentReader } from "./centinela-pre-reader.js";

const config = z.strictObject({
  uid: z.int().positive(),
  port: z.int().min(1024).max(65535),
  boatState: z.string().refine(isAbsolute),
  binding: z.strictObject({
    apiKeySha256: z.string().regex(/^[a-f0-9]{64}$/),
    operation: z.enum(["create", "snapshot", "resume", "recover"]),
    sandboxId: z.string().optional(),
  }),
  grant: preReviewGrant,
  assignment: z
    .object({ task: z.object({ app: z.literal("ataula-api") }).passthrough() })
    .passthrough(),
  provider: z.literal("local"),
  model: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/)
    .refine((id) => id !== "scripted"),
  endpoint: z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}\/v1$/),
});

async function credential(directory: string, name: string) {
  const file = await open(
    join(directory, name),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const st = await file.stat();
    if (
      !st.isFile() ||
      st.uid !== process.geteuid?.() ||
      st.mode & 0o377 ||
      st.size < 1 ||
      st.size > 32768
    )
      throw Error("PRE credential unavailable");
    return await file.readFile("utf8");
  } finally {
    await file.close();
  }
}

async function main() {
  const directory = process.env.CREDENTIALS_DIRECTORY;
  if (process.platform !== "linux" || !process.getuid?.() || !directory || !isAbsolute(directory))
    throw Error("PRE unavailable");
  const cfg = config.parse(JSON.parse(await credential(directory, "review")));
  if (process.getuid() !== cfg.uid || process.geteuid?.() !== cfg.uid)
    throw Error("PRE identity unavailable");
  const [authorityPublicKey, cert, key, apiKey] = await Promise.all([
    credential(directory, "authority"),
    credential(directory, "tls-cert"),
    credential(directory, "tls-key"),
    credential(directory, "boat-key"),
  ]);
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  // fd 3 belongs to the launcher's trusted PRE supervisor. Each call includes
  // the prebound connection and challenge. It supplies live lookup, limits,
  // fixed publicCheck and independent settlement in NativePreServices format.
  const supervisor = preChannel(3, abort);
  const channel = preChannel(4, abort);
  const reader = assignmentReader(cfg.grant, channel.request, abort);
  const invoke = (operation: string, signal: AbortSignal, extra?: object) =>
    supervisor.request(
      { operation, connection: cfg.grant.connection, challenge: cfg.grant.challenge, ...extra },
      signal,
    );
  let reviewed = false;
  let closing: Promise<unknown> | undefined;
  try {
    process.env.MYCELLIOS_LOCAL_MODELS = cfg.model;
    process.env.MYCELLIOS_LOCAL_MODELS_URL = cfg.endpoint;
    process.env.RAKAZO_LIVE_MODEL_CATALOG = "off";
    const { PiAgentRuntime } = await import("@mycellios/adapters/pi-runtime");
    let calls = 0;
    const runtime = new PiAgentRuntime({
      light: true,
      async modelFetch(input, init) {
        try {
          const request = new Request(input, init);
          const body = await request.clone().json();
          z.tuple([
            z.object({
              type: z.literal("function"),
              function: z.object({ name: z.literal("jarvis_qa_assignment") }),
            }),
          ]).parse(body.tools);
          const messages = z
            .array(
              z.object({
                role: z.string(),
                tool_calls: z
                  .array(
                    z.object({ function: z.object({ name: z.literal("jarvis_qa_assignment") }) }),
                  )
                  .optional(),
              }),
            )
            .parse(body.messages);
          const toolCalls = messages.flatMap((m) => m.tool_calls ?? []);
          if (
            request.url !== `${cfg.endpoint}/chat/completions` ||
            request.method !== "POST" ||
            body.model !== cfg.model ||
            calls >= 2 ||
            toolCalls.length !== calls ||
            messages.filter((m) => m.role === "tool").length !== calls ||
            !reader.readyForModel(calls)
          ) {
            throw Error("PRE model unavailable");
          }
          calls++;
          const response = await fetch(request, {
            redirect: "error",
            signal: AbortSignal.any([stop.signal, request.signal]),
          });
          if (!response.ok) throw Error("PRE model unavailable");
          return response;
        } catch {
          abort();
          throw Error("PRE model unavailable");
        }
      },
    });
    const host = nativePreHost({
      ...cfg,
      stop: stop.signal,
      runtime,
      model: { provider: cfg.provider, id: cfg.model, apiKey: "local" },
      authorityPublicKey,
      boat: { apiKey: apiKey.trimEnd(), binding: cfg.binding },
      limits: (signal) => invoke("limits", signal),
      lookup: (_, signal) => invoke("lookup", signal),
      publicCheck: (sandboxId, signal) => invoke("publicCheck", signal, { sandboxId }),
      ...reader,
      settlement: (_, runId, sandboxId, signal) => {
        if (!reviewed || stop.signal.aborted) throw Error("PRE review incomplete");
        return invoke("settlement", signal, { runId, sandboxId });
      },
    });
    const server = listenCentinelaPre(
      {
        ...host,
        async run(input) {
          const result = await host.run(input);
          if (calls !== 2) throw Error("PRE review incomplete");
          reviewed = true;
          return result;
        },
        revokeAndStop: (...args) => {
          const settled = Promise.race([
            host.revokeAndStop(...args),
            once(args[2], "abort").then(() => {
              throw Error("PRE stop unconfirmed");
            }),
          ]);
          closing = settled;
          return settled;
        },
      },
      cfg.port,
      Buffer.from(cert),
      Buffer.from(key),
    );
    await new Promise<void>((resolve, reject) => {
      server.once("close", resolve);
      server.once("error", reject);
    });
  } finally {
    try {
      await closing;
    } finally {
      supervisor.close();
      channel.close();
    }
  }
}

void main().catch(() => {
  process.exit(1);
});
