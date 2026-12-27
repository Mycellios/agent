import assert from "node:assert/strict";
import test from "node:test";
import { createPairing, pairingForm } from "./production-preview-pair.mjs";
import { cookieForLocal, createPreview } from "./production-preview.mjs";

const origin = "http://localhost:5193";
const deviceCode = "D".repeat(48);
const start = { userCode: "TEST1234", deviceCode, expiresIn: 300 };
const cookie = "__Secure-test=fixture; Secure; HttpOnly; Path=/agent; SameSite=Lax";

async function fixture(t) {
  const responses = [Response.json({ enabled: true })];
  const calls = [];
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({ url, options });
    return responses.shift();
  });
  const service = createPairing(origin, cookieForLocal);
  const handle = await service.offer();
  async function post(action, headers = {}) {
    const req = {
      method: "POST",
      url: "/__preview/pair/" + action,
      resume() {},
      headers: { origin, "sec-fetch-site": "same-origin", "x-preview-pair": handle, ...headers },
    };
    const res = {
      setHeader(k, v) {
        this[k] = v;
      },
      writeHead(status) {
        this.status = status;
      },
      end(body) {
        this.data = JSON.parse(body);
      },
    };
    assert.equal(await service.handle(req, res), true);
    return res;
  }
  return {
    service,
    handle,
    post,
    calls,
    responses,
    advance(ms = 6000) {
      now += ms;
    },
  };
}
test("only an enabled, exact preview origin offers the link", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ enabled: false }));
  assert.equal(await createPairing(origin, cookieForLocal).offer(), null);
  assert.equal(await createPairing("http://localhost:5191", cookieForLocal).offer(), null);
  const html = pairingForm(true, "fixture", "nonce", "test");
  assert.match(html, /https:\/\/www.mycellios.com\/agent\/app\?dev-pair=1/);
  assert.doesNotMatch(html, /deviceCode/);
});
test("private device grant is kept server side, polled once per interval and consumed once", async (t) => {
  const f = await fixture(t);
  f.responses.push(
    Response.json(start),
    Response.json({ status: "pending" }, { headers: { "set-cookie": cookie } }),
    Response.json({ status: "approved" }, { headers: { "set-cookie": cookie } }),
  );
  for (const bad of [
    { origin: "https://example.org" },
    { "sec-fetch-site": "cross-site" },
    { "x-preview-pair": "other" },
  ]) {
    assert.ok((await f.post("start", bad)).status >= 400);
  }
  assert.equal(f.calls.length, 1);
  assert.deepEqual((await f.post("start")).data, { userCode: start.userCode, expiresIn: 300 });
  assert.equal((await f.post("poll")).status, 429);
  f.advance();
  const waiting = await f.post("poll");
  assert.equal(waiting["set-cookie"], undefined);
  assert.equal(waiting.data.status, "pending");
  f.advance();
  const granted = await f.post("poll");
  assert.equal(granted.data.status, "approved");
  assert.deepEqual(granted["set-cookie"], [cookie.replace("Path=/agent", "Path=/")]);
  assert.equal((await f.post("poll")).status, 410);
  assert.equal(f.calls.length, 4);
  for (const { url, options } of f.calls) {
    assert.ok(url.startsWith("https://www.mycellios.com/agent/api/auth/dev-pair/"));
    assert.equal(options.redirect, "error");
    assert.deepEqual(
      Object.keys(options.headers ?? {}).filter((h) => h !== "content-type"),
      [],
    );
  }
});
test("late approval after local cancellation cannot sign in", async (t) => {
  const f = await fixture(t);
  let respond;
  f.responses.push(
    Response.json(start),
    new Promise((resolve) => {
      respond = resolve;
    }),
  );
  await f.post("start");
  f.advance();
  const poll = f.post("poll");
  assert.equal((await f.post("poll")).status, 429);
  await f.post("cancel");
  respond(Response.json({ status: "approved" }, { headers: { "set-cookie": cookie } }));
  assert.equal((await poll).status, 410);
});
for (const status of ["expired", "denied", "approved", "unknown"]) {
  test("no session on " + status + " without a valid cookie", async (t) => {
    const f = await fixture(t);
    f.responses.push(
      Response.json(start),
      Response.json({ status }, { headers: { "set-cookie": "bad=test" } }),
    );
    await f.post("start");
    f.advance();
    const result = await f.post("poll");
    assert.equal(result["set-cookie"], undefined);
    assert.notEqual(result.data.status, "approved");
    assert.equal((await f.post("poll")).status, 410);
  });
}
test("expired page and malformed code fail closed", async (t) => {
  const f = await fixture(t);
  f.responses.push(Response.json({ ...start, userCode: "<script>" }));
  assert.equal((await f.post("start")).status, 502);
  f.responses.push(Response.json({ enabled: true }));
  const handle = await f.service.offer();
  f.advance(301000);
  assert.equal((await f.post("start", { "x-preview-pair": handle })).status, 410);
});

test("preview rejects raw pairing API paths before proxying", async () => {
  const server = createPreview({ port: 5193, development: true });
  const [handle] = server.listeners("request");
  for (const [url, expected] of [
    ["/api/auth/dev-pair/start", 404],
    ["/agent/api/auth/dev-pair/approve", 404],
    ["/agent//api/auth/%64ev-pair/deny", 404],
    ["/api/auth/%", 400],
  ]) {
    let status;
    await handle(
      { url, headers: { host: "localhost:5193" } },
      {
        writeHead(value) {
          status = value;
        },
        end() {},
      },
    );
    assert.equal(status, expected);
  }
});
