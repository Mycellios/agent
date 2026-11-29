// Smoke test of the light self-hosted server on this machine only: embedded PostgreSQL in a
// temporary folder, a loopback port, a synthetic owner. Nothing reaches a shared or production
// service. Run from src/agent: node --import tsx scripts/verify-light-server.ts
// Serves apps/web/dist when it is built, otherwise a fixture page.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

process.env.MYCELLIOS_ISOLATED_DATABASE = "1";
const { freeLocalPort } = await import("../apps/api/src/desktop-local-server.js");
const { readLightConfig, startLightServer } = await import("../apps/api/src/light-server.js");

const root = await mkdtemp(path.join(tmpdir(), "mycellios-light-smoke-"));
const port = await freeLocalPort();
const origin = `http://127.0.0.1:${port}`;
const email = "owner@example.invalid";
const password = "light-smoke-owner-password";
let webRoot = path.resolve("apps/web/dist");
if (!existsSync(path.join(webRoot, "index.html"))) {
  webRoot = path.join(root, "web");
  await mkdir(webRoot);
  await writeFile(path.join(webRoot, "index.html"), "<!doctype html><title>Light fixture</title>");
}
await writeFile(path.join(root, "owner-password"), `${password}\n`, { mode: 0o600 });
const env = {
  MYCELLIOS_LIGHT_DATA_DIR: path.join(root, "data"),
  MYCELLIOS_LIGHT_PORT: String(port),
  MYCELLIOS_LIGHT_WEB_ROOT: webRoot,
  MYCELLIOS_LIGHT_OWNER_EMAIL: email,
  MYCELLIOS_LIGHT_OWNER_PASSWORD_FILE: path.join(root, "owner-password"),
};
const startedEnv = { ...process.env };
let server: Awaited<ReturnType<typeof startLightServer>> | undefined;
const step = (name: string) => console.log(JSON.stringify({ lightSmoke: name }));

try {
  // Without an owner and with signups closed, a first start explains itself and stops.
  await assert.rejects(
    startLightServer(
      await readLightConfig(
        { ...env, MYCELLIOS_LIGHT_OWNER_EMAIL: undefined },
        root,
        path.resolve("apps/api/src"),
      ),
    ),
    /No owner account yet/,
  );
  Object.assign(process.env, startedEnv);
  step("refuses-without-owner");

  server = await startLightServer(await readLightConfig(env, root, path.resolve("apps/api/src")));
  assert.equal(server.origin, origin);
  step("started");

  const health = await fetch(`${origin}/health`);
  assert.equal(health.status, 200);
  const ready = await fetch(`${origin}/ready`);
  assert.equal(ready.status, 200, "database reachable");
  const page = await fetch(`${origin}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<!doctype html>/i);
  // fetch() rewrites Host, so send this one request with node:http.
  const rebinding = await new Promise<number>((resolve, reject) => {
    const request = http.get(
      { host: "127.0.0.1", port, path: "/health", headers: { host: `attacker.example:${port}` } },
      (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      },
    );
    request.once("error", reject);
  });
  assert.equal(rebinding, 421, "foreign Host names are refused");
  step("health-ready-web");

  const healthCli = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "apps/api/src/cli/light-health.ts"],
    {
      env: { ...process.env, MYCELLIOS_LIGHT_PORT: String(port) },
      windowsHide: true,
    },
  ).then(
    () => 0,
    (error: { code?: number }) => error.code ?? 1,
  );
  assert.equal(healthCli, 0, "health command reports ready");
  step("health-command");

  const json = { "content-type": "application/json", origin };
  const signup = await fetch(`${origin}/api/auth/sign-up/email`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({
      email: "stranger@example.invalid",
      password: "a-stranger-password-123",
      name: "Stranger",
    }),
  });
  assert.ok(signup.status >= 400, `signups are closed (status ${signup.status})`);
  const signin = await fetch(`${origin}/api/auth/sign-in/email`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({ email, password }),
  });
  assert.equal(signin.status, 200, "the owner signs in");
  const cookie = signin.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  assert.ok(cookie, "a session cookie is set");
  const bots = await fetch(`${origin}/rpc/bots/list`, {
    method: "POST",
    headers: { ...json, cookie },
    body: JSON.stringify({ json: null }),
  });
  assert.equal(bots.status, 200, `the owner reaches the API (status ${bots.status})`);
  step("owner-session");

  await server.close();
  server = undefined;
  Object.assign(process.env, startedEnv);
  // A restart keeps the data and needs no owner settings.
  server = await startLightServer(
    await readLightConfig(
      {
        ...env,
        MYCELLIOS_LIGHT_OWNER_EMAIL: undefined,
        MYCELLIOS_LIGHT_OWNER_PASSWORD_FILE: undefined,
      },
      root,
      path.resolve("apps/api/src"),
    ),
  );
  assert.equal((await fetch(`${origin}/ready`)).status, 200);
  step("restart");
  console.log("light server smoke test passed");
} finally {
  await server?.close().catch(() => undefined);
  await rm(root, { recursive: true, force: true }).catch(() => undefined);
}
