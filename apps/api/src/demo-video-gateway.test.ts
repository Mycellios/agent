import { productBrand } from "@mycellios/contracts";
import { expect, it, vi } from "vitest";
import { demoVideoEnabled, demoVideoGateway, parseScreenplay } from "./demo-video-gateway.js";

const KEY = "11111111-2222-3333-4444-555555555555";
const recording = {
  url: "https://example.com/",
  title: "Example",
  format: "9x16",
  voice: true,
  scenes: [{ url: "/pricing", caption: "Plans", actions: [{ click: "#buy" }] }],
};
function setup() {
  const upstream = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ status: "ok" }));
  const token = vi.fn(async (userId: string) => (userId === "alice" ? "private-fixture" : null));
  const call = demoVideoGateway({ token, fetch: upstream });
  const run = (action: Parameters<typeof call>[0]["action"], rest: { payload?: unknown; key?: string; userId?: string } = {}) =>
    call({ action, userId: rest.userId ?? "alice", payload: rest.payload, key: rest.key });
  return { upstream, token, run };
}
const body = (f: ReturnType<typeof setup>, n = 0) => JSON.parse(String(f.upstream.mock.calls[n]?.[1]?.body));

it.each([
  [{ MYCELLIOS_MANAGED_APPS_ENABLED: "true", MYCELLIOS_DEMO_VIDEO_ENABLED: "true" }, true],
  [{ MYCELLIOS_MEDIA_STUDIO_ENABLED: "true", MYCELLIOS_DEMO_VIDEO_ENABLED: "true" }, true],
  [{ MYCELLIOS_MANAGED_APPS_ENABLED: "true" }, false],
  [{ MYCELLIOS_DEMO_VIDEO_ENABLED: "true" }, false],
  [{ MYCELLIOS_MANAGED_APPS_ENABLED: "false", MYCELLIOS_DEMO_VIDEO_ENABLED: "true" }, false],
  [{ MYCELLIOS_MANAGED_APPS_ENABLED: "true", MYCELLIOS_DEMO_VIDEO_ENABLED: "1" }, false],
])("is on only with Credit media and the recorder both true (%j)", (env, expected) => {
  expect(demoVideoEnabled(env)).toBe(expected);
});

it("reads info with a GET and the viewer's own key", async () => {
  const f = setup();
  expect(await f.run("info")).toEqual({ status: "ok" });
  expect(f.upstream.mock.calls[0]?.[0]).toBe(productBrand.apiBaseUrl + "/managed/demo-video/info");
  expect(f.upstream.mock.calls[0]?.[1]?.method).toBe("GET");
  expect((f.upstream.mock.calls[0]?.[1]?.headers as Record<string, string>).authorization).toBe("Bearer private-fixture");
});
it("sends a service-shaped request on quote, never the caller's own request", async () => {
  const f = setup();
  await f.run("quote", { payload: recording });
  const call = f.upstream.mock.calls[0]!;
  expect(call[0]).toBe(productBrand.apiBaseUrl + "/managed/demo-video/quote");
  expect(body(f)).toMatchObject({
    model: "mycellios/demo-video",
    url: "https://example.com/",
    formats: ["9x16"],
    voice: true,
    maxBytes: 10 * 1024 * 1024,
    screenplay: { title: "Example", voice: { enabled: true, lang: "en" }, scenes: [{ url: "/pricing", caption: "Plans" }] },
  });
});
it("passes the idempotency key to execute and requires one", async () => {
  const f = setup();
  await expect(f.run("execute", { payload: { input: recording, quoteToken: "signed" } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(f.upstream).not.toHaveBeenCalled();
  await f.run("execute", { payload: { input: recording, quoteToken: "signed" }, key: KEY });
  const call = f.upstream.mock.calls[0]!;
  expect((call[1]?.headers as Record<string, string>)["idempotency-key"]).toBe(KEY);
  expect(call[0]).toBe(productBrand.apiBaseUrl + "/managed/demo-video/execute");
  expect(body(f)).toMatchObject({ quoteToken: "signed", request: { model: "mycellios/demo-video", url: "https://example.com/" } });
});
it.each([
  ["a local address", { ...recording, url: "https://localhost/" }],
  ["a private address", { ...recording, url: "https://10.0.0.5/" }],
  ["plain http", { ...recording, url: "http://example.com/" }],
  ["credentials", { ...recording, url: "https://user:pw@example.com/" }],
  ["another site as a scene", { ...recording, scenes: [{ url: "//evil.example/" }] }],
  ["too many scenes", { ...recording, scenes: Array.from({ length: 17 }, () => ({ caption: "x" })) }],
  ["no scenes", { ...recording, scenes: [] }],
  ["unknown fields", { ...recording, storage: { a: 1 } }],
])("rejects %s before any credential lookup or request", async (_name, payload) => {
  const f = setup();
  await expect(f.run("quote", { payload })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await expect(f.run("execute", { payload: { input: payload, quoteToken: "t" }, key: KEY })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(() => parseScreenplay(JSON.stringify(payload))).toThrow();
  expect(f.token).not.toHaveBeenCalled();
  expect(f.upstream).not.toHaveBeenCalled();
});
it("needs the viewer's own Mycellios key", async () => {
  const f = setup();
  await expect(f.run("info", { userId: "bob" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  expect(f.upstream).not.toHaveBeenCalled();
});
it("reports a refused quote as an answer, and any other failure as unavailable", async () => {
  const f = setup();
  f.upstream.mockResolvedValueOnce(Response.json({ error: { code: "demo_video_too_long" } }, { status: 422 }));
  expect(await f.run("quote", { payload: recording })).toEqual({ status: "refused", code: "demo_video_too_long" });
  f.upstream.mockResolvedValueOnce(new Response(null, { status: 500 }));
  await expect(f.run("quote", { payload: recording })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
});
it("turns an unknown purchase key into not_submitted on status only", async () => {
  const f = setup();
  f.upstream.mockResolvedValue(new Response(null, { status: 404 }));
  expect(await f.run("status", { payload: { idempotencyKey: KEY } })).toEqual({ status: "not_submitted" });
  await expect(f.run("content", { payload: { idempotencyKey: KEY } })).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(f.run("done", { payload: { idempotencyKey: KEY } })).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(f.run("status", { payload: { idempotencyKey: "bad key" } })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  expect(f.upstream).toHaveBeenCalledTimes(3);
});
it("returns the MP4 as base64 within the size bound and refuses more", async () => {
  const f = setup();
  const mp4 = (size: number) => new Response(new Uint8Array(size), { headers: { "content-type": "video/mp4" } });
  f.upstream.mockResolvedValueOnce(mp4(10 * 1024 * 1024));
  const ok = (await f.run("content", { payload: { idempotencyKey: KEY, format: "16x9" } })) as { data: string; mediaType: string };
  expect(ok.mediaType).toBe("video/mp4");
  expect(Buffer.from(ok.data, "base64").length).toBe(10 * 1024 * 1024);
  expect(body(f)).toEqual({ idempotencyKey: KEY, format: "16x9" });
  f.upstream.mockResolvedValueOnce(mp4(12 * 1024 * 1024));
  await expect(f.run("content", { payload: { idempotencyKey: KEY } })).rejects.toThrow();
  f.upstream.mockResolvedValueOnce(new Response("nope", { headers: { "content-type": "text/html" } }));
  await expect(f.run("content", { payload: { idempotencyKey: KEY } })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
});
it("refuses a declared oversize file before reading it", async () => {
  const f = setup();
  f.upstream.mockResolvedValueOnce(new Response(new Uint8Array(4), { headers: { "content-type": "video/mp4", "content-length": String(20 * 1024 * 1024) } }));
  await expect(f.run("content", { payload: { idempotencyKey: KEY } })).rejects.toThrow(/larger/);
});
it("tells the service the file is held only on done", async () => {
  const f = setup();
  f.upstream.mockResolvedValue(Response.json({ status: "done" }));
  await f.run("done", { payload: { idempotencyKey: KEY } });
  expect(String(f.upstream.mock.calls[0]?.[0])).toBe(productBrand.apiBaseUrl + "/managed/demo-video/done");
});
