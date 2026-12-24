import { beforeEach, expect, it, vi } from "vitest";
import { directChatRoutes, directChoices, directContext } from "./routes/direct-chat.js";

const { resolve, open } = vi.hoisted(() => ({ resolve: vi.fn(), open: vi.fn() }));
vi.mock("@mycellios/adapters", () => ({ connectedModelResolver: () => resolve, parseModelSecret: JSON.parse,
  createOpenAiCompatibleFetch: (transport: typeof fetch) => transport }));
vi.mock("../../../packages/adapters/src/desktop-model-access.js", () => ({
  desktopModelAccess: () => ({ desktopTransport: { open } }),
}));

const actor = { userId: "u", spaceId: "s" };
const model = { provider: "openai", id: "test", credentialId: "mine" };
const catalog = [{ ...model, label: "Test", billing: "key" }];
const credential = { provider: "openai", id: "mine", label: "Personal" };
const input = { id: "chat", projectId: "p", revision: 0, text: "Hello", model };
const handler = { handler: (fn: unknown) => fn };
function fixture(saved?: object) {
  const directChat = { findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() };
  const developmentProject = { findFirst: vi.fn().mockResolvedValue({ id: "p" }) };
  const userModelCredential = { findMany: vi.fn().mockResolvedValue([credential]) };
  const lookup = vi.fn().mockResolvedValue({ ciphertext: "fixture" });
  if (saved) userModelCredential.findMany.mockResolvedValue([{ id: "mine", provider: "openai-compatible", secretId: "secret" }]);
  const modelConnectionFetch = vi.fn();
  const routes = directChatRoutes({
    deps: { prisma: { directChat, developmentProject, userModelCredential, secret: { findFirst: lookup } },
      modelConnectionFetch, secrets: { load: async () => JSON.stringify(saved) } },
    modelRoleCatalog: async () => catalog,
    authed: { development: { directModels: handler, directList: handler, directRead: handler, directSend: handler } },
  } as never) as unknown as { directModels(value: unknown): Promise<unknown>; directSend(value: unknown): Promise<unknown>; directRead(value: unknown): Promise<unknown> };
  return { directChat, developmentProject, routes, lookup, modelConnectionFetch, userModelCredential };
}
beforeEach(() => {
  vi.clearAllMocks();
  resolve.mockResolvedValue({ apiKey: "fixture" });
  open.mockResolvedValue({ read: async () => ({ done: true, result: { stopReason: "stop",
    content: [{ type: "thinking", text: "private" }, { type: "text", text: "Answer" }] } }), cancel: async () => {} });
});
it("pins the owner connection, stores only visible text and never passes tools or Mico context", async () => {
  const { directChat, developmentProject, routes } = fixture();
  const result = await routes.directSend({ context: { actor }, input });
  expect(developmentProject.findFirst).toHaveBeenCalledWith({ where: { ...actor, id: "p", archivedAt: null } });
  expect(directChat.create.mock.calls[0]![0].data).toMatchObject({ ...actor, projectId: "p" });
  expect(resolve).toHaveBeenCalledWith(actor, "openai", "test", undefined, true, null, "mine", undefined, { credentialId: "mine" });
  expect(open.mock.calls[0]![0]).toEqual({ messages: [{ role: "user", content: "Hello", timestamp: expect.any(Number) }] });
  expect(result).toEqual({ model, revision: 1, messages: [{ role: "user", text: "Hello" }, { role: "assistant", text: "Answer" }] });
  expect(directChat.update.mock.calls[0]![0].where).toMatchObject({ ...actor, revision: 0, lease: expect.any(String) });
});
it("rejects a foreign project, missing credential and stale revision before inference", async () => {
  const { directChat, developmentProject, routes } = fixture();
  developmentProject.findFirst.mockResolvedValue(null);
  for (const value of [input, { ...input, revision: 2 }, { ...input, model: { ...model, credentialId: "foreign" } }])
    await expect(routes.directSend({ context: { actor }, input: value })).rejects.toThrow();
  await expect(routes.directRead({ context: { actor }, input })).rejects.toThrow();
  expect(directChat.findFirst).toHaveBeenLastCalledWith({ where: { ...actor, id: "chat", revision: { gt: 0 } } });
  expect(open).not.toHaveBeenCalled();
});
it("does not substitute a paid route and releases a failed first send", async () => {
  const { directChat, routes } = fixture();
  resolve.mockResolvedValue({ callObserver: {}, apiKey: "fixture" });
  await expect(routes.directSend({ context: { actor }, input })).rejects.toThrow();
  expect(open).not.toHaveBeenCalled();
  expect(directChat.deleteMany).toHaveBeenCalledOnce();
});
it("requires an eligible personal connection and trims exchanges together", () => {
  expect(directChoices(catalog, [])).toEqual([]);
  expect(directChoices([{ ...catalog[0]!, credentialIds: ["other"] }], [credential])).toEqual([]);
  expect(directContext([{ role: "user", text: "x".repeat(48000) }, { role: "assistant", text: "old" },
    { role: "user", text: "new" }]).messages).toHaveLength(1);
});

it("resumes only the owned history and refuses concurrent sends", async () => {
  const { directChat, routes } = fixture();
  const messages = [{ role: "user", text: "Earlier question" }, { role: "assistant", text: "Earlier answer" }];
  directChat.findFirst.mockResolvedValue({ history: { model, messages } });
  directChat.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 1 });
  const request = { context: { actor }, input: { ...input, revision: 1 } };
  await expect(routes.directSend(request)).rejects.toThrow();
  expect(open).not.toHaveBeenCalled();
  await routes.directSend(request);
  expect(open.mock.calls[0]![0].messages).toMatchObject([
    { role: "user", content: "Earlier question" }, { role: "assistant", content: [{ text: "Earlier answer" }] },
    { role: "user", content: "Hello" },
  ]);
  expect(directChat.findFirst).toHaveBeenCalledWith({ where: { ...actor, id: "chat", revision: 1 } });
});

it.each([
  ["https://www.mycellios.com.example.test/v1", "contribution-credits"],
  ["https://www.mycellios.com/v1", "wrong-wallet"],
  ["https://www.mycellios.com/v1/other", "contribution-credits"],
])("rejects a compatible endpoint or funding mismatch before discovery (%s)", async (baseUrl, funding) => {
  const { routes, lookup, modelConnectionFetch } = fixture({
    kind: "openai_compatible", apiKey: "fixture", baseUrl, headers: { "x-mycellios-funding": funding },
  });
  const request = { ...input, model: { ...model, provider: "openai-compatible", id: "mycellios/managed/free", billing: "free" } };
  await expect(routes.directSend({ context: { actor }, input: request })).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(lookup).toHaveBeenCalledWith({ where: { userId: "u", spaceId: null, id: "secret" }, select: { ciphertext: true } });
  expect(modelConnectionFetch).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it("keeps personal choices visible and flags failed Mycellios discovery", async () => {
  const { routes, userModelCredential, modelConnectionFetch } = fixture({
    kind: "openai_compatible", apiKey: "fixture", baseUrl: "https://www.mycellios.com/v1",
    headers: { "x-mycellios-funding": "contribution-credits" },
  });
  modelConnectionFetch.mockResolvedValue(new Response(null, { status: 503 }));
  userModelCredential.findMany.mockResolvedValue([credential, { id: "native", provider: "openai-compatible", secretId: "secret" }]);
  expect(await routes.directModels({ context: { actor } })).toEqual([
    expect.objectContaining({ ...model, unavailableCatalog: "mycellios" }),
  ]);
  expect(modelConnectionFetch).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
});
