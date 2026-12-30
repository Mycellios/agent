// Local only. Use a fresh cluster with the normal migrations, separate roles and no inherited
// services, account settings, API keys or database URLs. Run from src/agent with node --import tsx.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs, promisify } from "node:util";
import EmbeddedPostgres from "embedded-postgres";

const { values } = parseArgs({ options: { interactive: { type: "boolean" } } });
const interactive = values.interactive === true;
const temporary = await mkdtemp(join(tmpdir(), "mico-simulated-pc-"));
const key = () => randomBytes(32).toString("hex");
const { PATH, SystemRoot, TMPDIR, TMP, TEMP } = process.env;
process.env = {
  PATH,
  SystemRoot,
  TMPDIR,
  TMP,
  TEMP,
  HOME: temporary,
  NODE_ENV: "test",
  MYCELLIOS_ISOLATED_DATABASE: "1",
  MYCELLIOS_LIVE_MODEL_CATALOG: "off",
  MYCELLIOS_BROWSER_TABS_ENABLED: "false",
  ANALYTICS_PROVIDER: "none",
  LOG_LEVEL: "off",
  SANDBOX_PROVIDER: "fake",
  CLOUD_AGENT_PROVIDER: "emulator",
  WAKEUP_DRIVER: "memory",
  BETTER_AUTH_SECRET: key(),
  ENCRYPTION_KEY: key(),
  SCREEN_PROXY_SECRET: key(),
  DATA_DIR: join(temporary, "data"),
};

const { freeLocalPort } = await import("../apps/api/src/desktop-local-server.js");
const port = await freeLocalPort();
const password = key();
const postgres = new EmbeddedPostgres({
  databaseDir: join(temporary, "postgres"),
  port,
  user: "postgres",
  password,
  authMethod: "scram-sha-256",
  persistent: true,
  autoRehydrateSymlinks: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
  postgresFlags: ["-h", "127.0.0.1", "-c", "shared_buffers=32MB"],
  onLog: () => {},
  onError: () => {},
});
let started = false;
try {
  console.log("Mycellios · Prueba local con un Mico en la nube y un PC simulado");
  await postgres.initialise();
  await postgres.start();
  started = true;
  const owner = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
  const runtime = `postgresql://fixture_app:${key()}@127.0.0.1:${port}/postgres`;
  process.env.DATABASE_URL = runtime;
  await promisify(execFile)(
    process.execPath,
    [
      "node_modules/prisma/build/index.js",
      "migrate",
      "deploy",
      "--config",
      "packages/db/prisma.config.ts",
    ],
    { env: { ...process.env, DATABASE_MIGRATION_URL: owner }, maxBuffer: 4 * 1024 * 1024 },
  );
  const { provisionRuntimeRole } = await import("@mycellios/db");
  const { warning } = await provisionRuntimeRole(owner, runtime);
  assert.equal(warning, undefined);
  const { runSimulatedPcChat } = await import("../packages/testkit/src/cli/simulated-pc-chat.js");
  const terminal = interactive
    ? createInterface({ input: process.stdin, output: process.stdout })
    : undefined;
  const stop = new AbortController();
  terminal?.on("SIGINT", () => stop.abort());
  terminal?.on("close", () => stop.abort());
  try {
    await runSimulatedPcChat(runtime, {
      report: console.log,
      question:
        terminal &&
        (async (text, deadline) => {
          if (stop.signal.aborted) return "stop";
          const signal = AbortSignal.any([
            stop.signal,
            AbortSignal.timeout(Math.max(1, deadline - Date.now())),
          ]);
          try {
            return (await terminal.question(text, { signal })).trim().toLowerCase();
          } catch (error) {
            if (signal.aborted) return stop.signal.aborted ? "stop" : "caducado";
            throw error;
          }
        }),
    });
  } finally {
    terminal?.close();
  }
  console.log("Prueba terminada. El PC simulado se ha cerrado.");
} finally {
  if (started) await postgres.stop();
  await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
}
