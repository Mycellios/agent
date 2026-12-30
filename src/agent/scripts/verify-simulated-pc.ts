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

const { values } = parseArgs({
  options: {
    interactive: { type: "boolean" },
    "cloud-apps": { type: "boolean" },
    web: { type: "boolean" },
    "verify-web": { type: "boolean" },
  },
});
assert.ok(Object.values(values).filter(Boolean).length <= 1, "Elige solo una modalidad de prueba.");
const webMode = values.web || values["verify-web"];
const interactive = values.interactive === true;
const temporary = await mkdtemp(join(tmpdir(), "mico-simulated-pc-"));
const key = () => randomBytes(32).toString("hex");
const { PATH, SystemRoot, TMPDIR, TMP, TEMP, PLAYWRIGHT_BROWSERS_PATH, HOME, XDG_CACHE_HOME } =
  process.env;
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
  MYCELLIOS_DESKTOP_RELAY_ENABLED: values["cloud-apps"] ? "true" : "false",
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
// The embedded server has its own SIGINT/SIGTERM hook, which exits as soon
// as stop() resolves. Join both shutdown paths so the chat finishes before
// PostgreSQL, and the hook also waits for the private directory to disappear.
let webDrained: Promise<void> | undefined;
let finishDrain: (() => void) | undefined;
class TemporaryDatabase extends EmbeddedPostgres {
  private closing?: Promise<void>;

  override stop() {
    this.closing ??= this.disposeExercise();
    return this.closing;
  }

  private async disposeExercise() {
    await webDrained;
    await super.stop();
    await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
  }
}
const postgres = new TemporaryDatabase({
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
try {
  console.log("Mycellios · Prueba local con un Mico en la nube y un PC simulado");
  const assets = join(temporary, "web");
  const web = webMode ? await import("../packages/testkit/src/cli/simulated-pc-web.js") : undefined;
  if (web) {
    const isolated = process.env;
    try {
      process.env = { ...isolated, MYCELLIOS_PROJECT_LOCAL: "1" };
      await web.buildExample(process.cwd(), assets);
    } finally {
      process.env = isolated;
    }
  }
  await postgres.initialise();
  await postgres.start();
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
  const webPort = web ? await freeLocalPort() : 0;
  const terminal = interactive
    ? createInterface({ input: process.stdin, output: process.stdout })
    : undefined;
  const stop = new AbortController();
  terminal?.on("SIGINT", () => stop.abort());
  terminal?.on("close", () => stop.abort());
  try {
    await runSimulatedPcChat(runtime, {
      cloudApps: values["cloud-apps"],
      web: web && {
        serve: async (session) =>
          web.serveExample(session, webPort, assets, async (origin, exercise) => {
            if (values["verify-web"]) {
              if (PLAYWRIGHT_BROWSERS_PATH)
                process.env.PLAYWRIGHT_BROWSERS_PATH = PLAYWRIGHT_BROWSERS_PATH;
              else if (process.platform === "linux" && HOME)
                process.env.PLAYWRIGHT_BROWSERS_PATH = join(
                  XDG_CACHE_HOME ?? join(HOME, ".cache"),
                  "ms-playwright",
                );
              const { verifyExample } = await import(
                "../packages/testkit/src/cli/simulated-pc-browser.js"
              );
              await verifyExample(origin, exercise);
              return;
            }
            console.log(
              `Abre el chat de prueba en ${origin}/ · Cierre en 15 minutos o con Ctrl+C.`,
            );
            webDrained = new Promise<void>((resolve) => {
              finishDrain = resolve;
            });
            await new Promise<void>((resolve) => {
              const done = () => {
                clearTimeout(timer);
                process.off("SIGINT", done);
                process.off("SIGTERM", done);
                resolve();
              };
              const timer = setTimeout(done, 15 * 60_000);
              process.once("SIGINT", done);
              process.once("SIGTERM", done);
            });
          }),
      },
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
  finishDrain?.();
  await postgres.stop();
}
