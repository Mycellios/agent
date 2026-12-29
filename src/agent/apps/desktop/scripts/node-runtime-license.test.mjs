import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fetchNodeRuntimeLicense } from "./node-runtime-license.mjs";

const valid = "Node.js is licensed for use as follows:\nFixture license";
const distributionRoot =
  process.platform === "win32"
    ? path.dirname(process.execPath)
    : path.dirname(path.dirname(process.execPath));
const distributionFile = path.join(distributionRoot, "LICENSE");

test("the pinned distribution keeps the original Unix and Windows license bytes offline", {
  skip: process.version !== "v24.22.2" || !existsSync(distributionFile),
}, async () => {
  const unix = readFileSync(distributionFile, "utf8").replaceAll("\r\n", "\n");
  const windows = unix.replaceAll("\n", "\r\n");
  const request = async () => assert.fail("must not download an installed license");
  for (const text of [unix, windows]) {
    const read = async () => Buffer.from(text);
    assert.equal(await fetchNodeRuntimeLicense(process.version, { read, request }), text);
  }
  const read = async () => Buffer.from(windows.replace("\r\n", "\n"));
  await assert.rejects(
    fetchNodeRuntimeLicense(process.version, { read, request }),
    /Invalid Node runtime license/,
  );
});

test("an altered or unreadable distribution license blocks packaging before any download", async () => {
  const request = async () => assert.fail("must not replace the distribution license");
  await assert.rejects(
    fetchNodeRuntimeLicense("v24.22.2", {
      request,
      read: async () => {
        throw Object.assign(new Error("not readable"), { code: "EACCES" });
      },
    }),
    /not readable/,
  );
  await assert.rejects(
    fetchNodeRuntimeLicense("v24.22.2", {
      request,
      read: async (file) => {
        assert.equal(file, distributionFile);
        return Buffer.from(valid);
      },
    }),
    /Invalid Node runtime license for v24\.22\.2/,
  );
});

test("tool caches without a license still require the exact release file", async () => {
  let calls = 0;
  await assert.rejects(
    fetchNodeRuntimeLicense("v24.22.2", {
      read: async () => {
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      },
      request: async (url) => {
        calls++;
        assert.equal(url, "https://raw.githubusercontent.com/nodejs/node/v24.22.2/LICENSE");
        return new Response(valid);
      },
    }),
    /Invalid Node runtime license for v24\.22\.2/,
  );
  assert.equal(calls, 1);
});

test("runtime license retries transient failures at the exact versioned URL", async () => {
  let calls = 0;
  const delays = [];
  const result = await fetchNodeRuntimeLicense("v24.22.1", {
    sleep: async (ms) => delays.push(ms),
    request: async (url) => {
      assert.equal(url, "https://raw.githubusercontent.com/nodejs/node/v24.22.1/LICENSE");
      calls++;
      if (calls === 1) throw Error("connect timeout");
      if (calls === 2) return new Response("unavailable", { status: 503 });
      return new Response(valid);
    },
  });
  assert.equal(result, valid);
  assert.equal(calls, 3);
  assert.deepEqual(delays, [1000, 2000]);
});
test("missing or malformed runtime licenses fail closed", async () => {
  let calls = 0;
  await assert.rejects(
    fetchNodeRuntimeLicense("v24.22.1", {
      request: async () => {
        calls++;
        return new Response("missing", { status: 404 });
      },
    }),
    /HTTP 404/,
  );
  assert.equal(calls, 1);
  await assert.rejects(
    fetchNodeRuntimeLicense("v24.22.1", {
      request: async () => new Response("<html>Error</html>"),
    }),
    /Invalid Node runtime license response/,
  );
  await assert.rejects(fetchNodeRuntimeLicense("../main"), /Invalid Node runtime version/);
});
