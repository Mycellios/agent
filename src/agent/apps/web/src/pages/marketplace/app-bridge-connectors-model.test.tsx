// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  APP_STORAGE_MESSAGE,
  APP_USE_MESSAGE,
  type CapabilityConsent,
  type StorageTarget,
  useAppStorageBridge,
} from "./app-storage-bridge";

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const connectors = { status: vi.fn(), describe: vi.fn(), call: vi.fn() };
const model = { status: vi.fn(), ask: vi.fn() };
const self = { save: vi.fn() };
const room = { poll: vi.fn(), post: vi.fn() };
const assets = { status: vi.fn(), open: vi.fn(), put: vi.fn() };
function Frame({ target, consent }: { target: StorageTarget; consent?: CapabilityConsent }) {
  const ref = useRef<HTMLIFrameElement>(null);
  useAppStorageBridge(ref, target, { connectors, model, self, room, assets } as never, consent);
  return <iframe ref={ref} title="app" />;
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  for (const fn of [...Object.values(connectors), ...Object.values(model), ...Object.values(self), ...Object.values(room), ...Object.values(assets)]) fn.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function mount(target: StorageTarget, consent?: CapabilityConsent) {
  await act(async () => root.render(<Frame target={target} consent={consent} />));
  const frame = host.querySelector("iframe")!.contentWindow!;
  const replies: Array<Record<string, unknown>> = [];
  vi.spyOn(frame, "postMessage").mockImplementation(((message: Record<string, unknown>) => {
    replies.push(message);
  }) as never);
  return { frame, replies };
}
async function send(source: Window | null, body: unknown) {
  await act(async () => {
    window.dispatchEvent(new MessageEvent("message", { data: body, source }));
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
const site = (grants: Partial<StorageTarget> = {}): StorageTarget => ({
  id: "site-a",
  preview: false,
  storage: false,
  files: false,
  ...grants,
});
const callTool = (id = "c1", server = "mcp:notes") => ({
  type: APP_STORAGE_MESSAGE,
  id,
  op: "connectors.call",
  server,
  tool: "search",
  input: { q: "x" },
});
const consentWith = (answer: boolean) => {
  const remembered = new Set<string>();
  return {
    remembered: vi.fn((name: string) => remembered.has(name)),
    ask: vi.fn(async (name: string) => {
      if (answer) remembered.add(name);
      return answer;
    }),
  } as unknown as CapabilityConsent & { ask: ReturnType<typeof vi.fn> };
};

it("offers connectors and model only when declared and the server reports them available", async () => {
  const { frame, replies } = await mount(site({ connectors: true }));
  connectors.status.mockResolvedValue({ available: false });
  await send(frame, { type: APP_USE_MESSAGE, id: "u1", name: "connectors" });
  expect(replies.at(-1)).toMatchObject({ id: "u1", ok: true, available: false });
  connectors.status.mockResolvedValue({ available: true });
  await send(frame, { type: APP_USE_MESSAGE, id: "u2", name: "connectors" });
  expect(replies.at(-1)).toMatchObject({ id: "u2", available: true });
  // `model` is not declared by this revision: the server is not even asked.
  await send(frame, { type: APP_USE_MESSAGE, id: "u3", name: "model" });
  expect(replies.at(-1)).toMatchObject({ id: "u3", available: false });
  expect(model.status).not.toHaveBeenCalled();
});

it("asks once per server, listing its tools, before the first call", async () => {
  const consent = consentWith(true);
  const { frame, replies } = await mount(site({ connectors: true }), consent);
  const description = {
    server: "mcp:notes",
    name: "Notes",
    connected: true,
    tools: [{ name: "search", readOnly: true }],
  };
  connectors.describe.mockResolvedValue(description);
  connectors.call.mockResolvedValue({ ok: true, result: { hits: 1 } });
  await send(frame, callTool("c1"));
  expect(consent.ask).toHaveBeenCalledWith("connector:mcp:notes", description);
  expect(replies).toContainEqual({ type: APP_STORAGE_MESSAGE, id: "c1", state: "asking" });
  expect(connectors.call).toHaveBeenCalledWith({
    id: "site-a",
    preview: false,
    server: "mcp:notes",
    tool: "search",
    input: { q: "x" },
  });
  expect(replies.at(-1)).toEqual({ type: APP_STORAGE_MESSAGE, id: "c1", ok: true, result: { hits: 1 } });
  await send(frame, callTool("c2"));
  expect(consent.ask).toHaveBeenCalledTimes(1);
  expect(replies.at(-1)).toMatchObject({ id: "c2", ok: true });
});

it("never calls after a refusal and answers not_connected without asking", async () => {
  const refusing = consentWith(false);
  const first = await mount(site({ connectors: true }), refusing);
  connectors.describe.mockResolvedValue({ server: "mcp:notes", name: "Notes", connected: true, tools: [] });
  await send(first.frame, callTool("c1"));
  await send(first.frame, callTool("c2"));
  expect(connectors.call).not.toHaveBeenCalled();
  expect(refusing.ask).toHaveBeenCalledTimes(1);
  expect(first.replies.at(-1)).toMatchObject({ id: "c2", ok: false, code: "refused" });

  const accepting = consentWith(true);
  const second = await mount(site({ id: "site-b", connectors: true }), accepting);
  connectors.describe.mockResolvedValue({ server: "mcp:notes", name: "Notes", connected: false, tools: [] });
  await send(second.frame, callTool("c3"));
  expect(accepting.ask).not.toHaveBeenCalled();
  expect(connectors.call).not.toHaveBeenCalled();
  expect(second.replies.at(-1)).toMatchObject({ id: "c3", ok: false, code: "not_connected" });
});

it("passes the server's refusal codes to the page as data", async () => {
  const { frame, replies } = await mount(site({ model: true }), consentWith(true));
  model.ask.mockResolvedValue({ ok: false, error: "allowance_exhausted", message: "Limit reached." });
  await send(frame, { type: APP_STORAGE_MESSAGE, id: "m1", op: "model.ask", input: "Hi" });
  expect(model.ask).toHaveBeenCalledWith({ id: "site-a", preview: false, input: "Hi" });
  expect(replies.at(-1)).toEqual({
    type: APP_STORAGE_MESSAGE,
    id: "m1",
    ok: false,
    error: "Limit reached.",
    code: "allowance_exhausted",
  });
});

it("asks before the first model question, which spends the viewer's Credits", async () => {
  const consent = consentWith(false);
  const { frame, replies } = await mount(site({ model: true }), consent);
  await send(frame, { type: APP_STORAGE_MESSAGE, id: "m1", op: "model.ask", input: "Hi" });
  expect(consent.ask).toHaveBeenCalledWith("model", undefined);
  expect(model.ask).not.toHaveBeenCalled();
  expect(replies.at(-1)).toMatchObject({ id: "m1", ok: false, code: "refused" });
});

it("refuses undeclared capabilities and malformed calls", async () => {
  const { frame, replies } = await mount(site({ storage: true }), consentWith(true));
  await send(frame, callTool("c1"));
  expect(replies.at(-1)).toMatchObject({ id: "c1", ok: false, code: "not_allowed" });
  const declared = await mount(site({ connectors: true, model: true }), consentWith(true));
  await send(declared.frame, { ...callTool("c2"), server: "https://evil.example" });
  await send(declared.frame, { ...callTool("c3"), input: "not an object" });
  await send(declared.frame, { type: APP_STORAGE_MESSAGE, id: "m1", op: "model.ask", input: [] });
  await send(window, callTool("c4"));
  expect(declared.replies).toEqual([]);
  expect(connectors.call).not.toHaveBeenCalled();
  expect(model.ask).not.toHaveBeenCalled();
});

it("asks nothing in owner previews (no consent store) and calls directly", async () => {
  const { frame, replies } = await mount(site({ preview: true, model: true }));
  model.ask.mockResolvedValue({ ok: true, result: { text: "Hello" } });
  await send(frame, { type: APP_STORAGE_MESSAGE, id: "m1", op: "model.ask", input: "Hi" });
  expect(model.ask).toHaveBeenCalledWith({ id: "site-a", preview: true, input: "Hi" });
  expect(replies.at(-1)).toEqual({ type: APP_STORAGE_MESSAGE, id: "m1", ok: true, result: { text: "Hello" } });
});

it("saves the page through self with the revision the host rendered", async () => {
  const { frame, replies } = await mount({ ...site({ self: true }), revision: 7 });
  self.save.mockResolvedValue({ revision: 8 });
  const files = [{ path: "index.html", content: "<h1>ok</h1>" }];
  await send(frame, { type: APP_STORAGE_MESSAGE, id: "s1", op: "self.save", files });
  expect(self.save).toHaveBeenCalledWith({ id: "site-a", baseRevision: 7, files });
  expect(replies.at(-1)).toMatchObject({ id: "s1", ok: true, result: { revision: 8 } });
  // A page cannot forge the base revision: the host supplies it.
  await send(frame, { type: APP_STORAGE_MESSAGE, id: "s2", op: "self.save", files, baseRevision: 1 });
  expect(self.save).toHaveBeenCalledTimes(1);
});

it("polls and posts in the room with a host-chosen session", async () => {
  const { frame, replies } = await mount(site({ room: true }));
  room.poll.mockResolvedValue({ messages: [], present: 2 });
  await send(frame, { type: APP_STORAGE_MESSAGE, id: "r1", op: "room.poll" });
  const [polled] = room.poll.mock.calls[0] as [{ id: string; session: string }];
  expect(polled.id).toBe("site-a");
  expect(polled.session).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
  expect(replies.at(-1)).toMatchObject({ id: "r1", ok: true, result: { present: 2 } });
  room.post.mockResolvedValue({ id: "m1", at: new Date().toISOString(), role: "interact", text: "hi" });
  await send(frame, { type: APP_STORAGE_MESSAGE, id: "r2", op: "room.post", text: "hi" });
  const [posted] = room.post.mock.calls[0] as [{ id: string; session: string; text: string }];
  expect(posted).toMatchObject({ id: "site-a", text: "hi" });
  expect(posted.session).toBe(polled.session);
});
it("scopes media to the host revision and only accepts messages from its iframe", async () => {
  const assetId = "00000000-0000-4000-8000-000000000001";
  const path = "/api/web-view/opaque/_mycellios/assets/" + assetId + ".webp";
  assets.put.mockResolvedValue({ id: assetId, path, expiresAt: "2026-11-29T13:00:00Z" });
  assets.open.mockResolvedValue({ id: assetId, path, expiresAt: "2026-11-29T13:00:00Z" });
  const { frame, replies } = await mount(site({ assets: true, revision: 7 }));
  const request = { type: APP_STORAGE_MESSAGE, id: "upload", op: "assets.put",
    data: new Uint8Array([1, 2, 3]).buffer };
  await send(null, request);
  expect(assets.put).not.toHaveBeenCalled();
  await send(frame, request);
  expect(assets.put).toHaveBeenCalledWith({ id: "site-a", revision: 7, contentBase64: "AQID" });
  expect(replies.at(-1)).toMatchObject({ ok: true, result: { id: assetId, url: expect.stringContaining(path) } });
  await send(frame, { type: APP_STORAGE_MESSAGE, id: "open", op: "assets.open", assetId });
  expect(assets.open).toHaveBeenCalledWith({ id: "site-a", assetId });
});
