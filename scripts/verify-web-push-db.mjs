import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";

// The suite only accepts this fixture database and loopback port.
const port = 55448;
const directory = await mkdtemp(join(tmpdir(), "mycellios-web-push-"));
const password = randomBytes(24).toString("hex");
const database = new EmbeddedPostgres({
  databaseDir: join(directory, "pg"),
  port,
  user: "fixture",
  password,
  persistent: false,
  autoRehydrateSymlinks: true,
  createPostgresUser: process.getuid?.() === 0,
  onLog: () => {},
});
await database.initialise();
try {
  await database.start();
  await database.createDatabase("notifications");
  const env = {
    ...process.env,
    WEB_PUSH_TEST_DATABASE: `postgresql://fixture:${password}@127.0.0.1:${port}/notifications`,
  };
  process.exitCode = await new Promise((resolve, reject) => {
    const test = spawn(process.execPath, [
      "node_modules/vitest/vitest.mjs", "run", "packages/adapters/src/web-push.postgres.test.ts", "--maxWorkers=1",
    ], { env, stdio: "inherit", windowsHide: true });
    test.once("error", reject);
    test.once("exit", code => resolve(code ?? 1));
  });
} finally {
  await database.stop();
}
