import { afterEach, describe, expect, it, vi } from "vitest";
import { prioritizeChatHistory } from "./chat-read-priority";
import { i18n } from "./i18n";
import {
  createSpaceRpc,
  rpc,
  rpcForSpace,
  selectedSpaceId,
  withSpaceHeaders,
} from "./rpc.js";

const notify = vi.hoisted(() => vi.fn());
vi.mock("./auth", () => ({ authClient: { $store: { notify } } }));

afterEach(() => {
  vi.unstubAllGlobals();
  notify.mockClear();
});

it("uses the voice response locale only when sending that conversation turn", async () => {
  const requests: Array<[string, string | null]> = [];
  vi.stubGlobal("fetch", vi.fn(async (request: Request, init?: RequestInit) => {
    const procedure = new URL(request.url).pathname.split("/rpc/")[1]!;
    requests.push([procedure, new Headers(init?.headers).get("x-mycellios-ui-locale")]);
    return Response.json({ json: {} });
  }));
  const client = createSpaceRpc("space-a");
  const locale = i18n.locale || null;
  await client.threads.send({ botId: "mico-a", text: "Hola" }, { context: { responseLocale: "es" } });
  await client.threads.send({ botId: "mico-a", text: "Hello" });
  await client.threads.head({ botId: "mico-a" }, { context: { responseLocale: "es" } });
  expect(requests).toEqual([["threads/send", "es"], ["threads/send", locale], ["threads/head", locale]]);
});

it("passes confirmed chat reads to the Android host with the response's account and scope", async () => {
  const postMessage = vi.fn();
  vi.stubGlobal("window", { location: { origin: "https://www.mycellios.com" }, MycelliosNative: { postMessage } });
  const notificationRead = { accountId: "owner-a", spaceId: "space-a", threadId: "side-thread", throughSeq: 12 };
  const fetch = vi.fn()
    .mockImplementationOnce(async () => Response.json({ json: { ok: true, unreadAfterSeq: 3, notificationRead } }))
    .mockImplementationOnce(async () => Response.json({ json: { ok: true } }))
    .mockImplementationOnce(async () => Response.json({ json: {
      ok: true, notificationRead: { ...notificationRead, throughSeq: "12" },
    } }));
  vi.stubGlobal("fetch", fetch);
  const client = createSpaceRpc("space-a");
  await client.threads.markRead({ botId: "mico-a", taskThreadId: "side-thread" });
  await client.taskInbox.markRead({ id: "task-a", seq: 12 });
  await client.taskInbox.markRead({ id: "task-a", seq: 12 });
  expect(postMessage.mock.calls.map(([raw]) => JSON.parse(raw))).toEqual([
    { type: "ready" },
    { type: "notification-chat-read", ...notificationRead },
  ]);
});

describe("chat history priority", () => {
  it("sends critical reads first and keeps the deferred request in its original Space", async () => {
    const requested: string[] = [];
    const spaceHeaders = [...withSpaceHeaders(undefined, "space-a")];
    vi.stubGlobal("fetch", vi.fn(async (request: Request, init?: RequestInit) => {
      const procedure = new URL(request.url).pathname.split("/rpc/")[1]!;
      expect([...new Headers(init?.headers)]).toEqual(expect.arrayContaining(spaceHeaders));
      requested.push(procedure);
      return Response.json({ json: procedure === "threads/head" ? { threadId: "thread-a", cursor: 0 } : [] });
    }));
    const release = prioritizeChatHistory();
    const client = createSpaceRpc("space-a");
    const overview = client.tasks.overview();
    try {
      await expect(client.threads.head({ botId: "mico-a" })).resolves.toEqual({ threadId: "thread-a", cursor: 0 });
      expect(requested).toEqual(["threads/head"]);
    } finally {
      release();
    }
    await expect(overview).resolves.toEqual([]);
    expect(requested).toEqual(["threads/head", "tasks/overview"]);
  });
});

describe("signed-out responses", () => {
  it("rechecks the session when the server answers 401, and only then", async () => {
    const fetch = vi.fn(async () =>
      Response.json({ json: { code: "UNAUTHORIZED", status: 401 } }, { status: 401 }),
    );
    vi.stubGlobal("fetch", fetch);
    await expect(rpc.me()).rejects.toMatchObject({ status: 401 });
    expect(notify).toHaveBeenCalledWith("$sessionSignal");

    notify.mockClear();
    fetch.mockImplementation(async () =>
      Response.json({ json: { code: "INTERNAL_SERVER_ERROR", status: 500 } }, { status: 500 }),
    );
    await expect(rpc.me()).rejects.toMatchObject({ status: 500 });
    expect(notify).not.toHaveBeenCalled();
  });
});

describe("personal Space", () => {
  it("ignores and removes a project saved by an earlier version", async () => {
    const items = new Map([["mycellios:space-id", "old-project"]]);
    vi.stubGlobal("window", {
      location: { origin: "https://example.test", pathname: "/app" },
      localStorage: {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => items.set(key, value),
        removeItem: (key: string) => items.delete(key),
      },
    });
    const fetch = vi.fn(async (_input: Request, _init: RequestInit) => Response.json({ json: {} }));
    vi.stubGlobal("fetch", fetch);
    vi.resetModules();
    const fresh = await import("./rpc.js");
    expect(items.has("mycellios:space-id")).toBe(false);
    // Another tab still running the earlier version can write it again.
    items.set("mycellios:space-id", "old-project");
    expect(fresh.selectedSpaceId()).toBeNull();
    await fresh.rpc.me();
    expect(new Headers(fetch.mock.calls[0]![1].headers).has("x-rakazo-space-id")).toBe(false);
  });

  it("opens when the browser blocks storage", async () => {
    vi.stubGlobal("window", { get localStorage(): Storage { throw new Error("blocked"); } });
    vi.resetModules();
    await expect(import("./rpc.js")).resolves.toMatchObject({ selectedSpaceId: expect.any(Function) });
  });

  it("keeps a floating chat in the Space the desktop app opened it with", () => {
    vi.stubGlobal("window", { mycelliosDesktop: { chatWindow: { kind: "floating", spaceId: "chat-space" } } });
    expect(selectedSpaceId()).toBe("chat-space");
  });
});

describe("shell RPC space isolation", () => {
  it("sends private writes only after the server admits the exact thread", async () => {
    vi.stubGlobal("window", { location: { origin: "https://example.test", pathname: "/app" } });
    const paths: string[] = [];
    let threadId = "main";
    const fetch = vi.fn(async (request: Request) => {
      paths.push(new URL(request.url).pathname);
      return Response.json({ json: { threadId, cursor: 0, messageId: "sent" } });
    });
    vi.stubGlobal("fetch", fetch);
    const client = createSpaceRpc("space-a", { botId: "mico", taskThreadId: "private" });
    await expect(client.threads.send({ botId: "mico", text: "Do not leak", clientNonce: "nonce" })).rejects.toThrow("did not return this task");
    await expect(client.threads.get({ botId: "mico" })).rejects.toThrow("did not return this task");
    await expect(client.threads.stop({ botId: "mico" })).rejects.toThrow("did not return this task");
    // Each refused write only read the thread head; nothing was written.
    expect(paths.map(path => path.split("/").slice(-2).join("/"))).toEqual(["threads/head", "threads/get", "threads/head"]);
    threadId = "private";
    paths.length = 0;
    // The history may have been read by another client: the first write admits the thread itself.
    await Promise.all([
      client.threads.send({ botId: "mico", text: "Hello", clientNonce: "nonce" }),
      client.threads.markRead({ botId: "mico" }),
    ]);
    await client.threads.markRead({ botId: "mico" });
    expect(paths.map(path => path.split("/").slice(-2).join("/"))).toEqual(["threads/head", "threads/send", "threads/markRead", "threads/markRead"]);
    await expect(client.threads.markRead({ botId: "mico" }, { context: { spaceId: "space-b" } })).rejects.toThrow("different Space");
    threadId = "main";
    await expect(client.threads.get({ botId: "mico" })).rejects.toThrow();
    paths.length = 0;
    await expect(client.threads.markRead({ botId: "mico" })).rejects.toThrow("did not return this task");
    expect(paths.map(path => path.split("/").slice(-2).join("/"))).toEqual(["threads/head"]);
  });
  it("pins the actual wire request to its task and Space after its caller reuses the scope", async () => {
    vi.stubGlobal("window", { location: { origin: "https://example.test", pathname: "/app" } });
    const inputs: Record<string, unknown>[] = [];
    const fetch = vi.fn(async (request: Request, init: RequestInit) => {
      inputs.push((await request.clone().json()).json);
      expect(new Headers(init.headers).get("x-rakazo-space-id")).toBe("space-a");
      return Response.json({ json: { threadId: "task-a" } });
    });
    vi.stubGlobal("fetch", fetch);
    const scope = { botId: "mico", taskThreadId: "task-a" };
    const client = createSpaceRpc("space-a", scope);
    scope.taskThreadId = "task-b";
    await client.threads.get({ botId: "mico" });
    expect(inputs).toEqual([{ botId: "mico", taskThreadId: "task-a" }]);
  });
  it.each([rpc, createSpaceRpc("space-a")])(
    "passes the caller's cancellation signal directly to fetch",
    async (client) => {
      const controller = new AbortController();
      const fetch = vi.fn(async (_request: Request, _init: RequestInit) =>
        Response.json({ json: {} }),
      );
      vi.stubGlobal("fetch", fetch);

      await client.me(undefined, { signal: controller.signal });

      const signal = fetch.mock.calls[0]?.[1].signal;
      expect(signal).toBe(controller.signal);
      controller.abort("thread retired");
      expect(signal?.aborted).toBe(true);
      expect(signal?.reason).toBe("thread retired");
    },
  );

  it.each(["space-a", null])(
    "keeps every request of a client in its own space %s",
    async (originalSpace) => {
      vi.stubGlobal("window", { location: { origin: "https://example.test", pathname: "/app" } });
      const fetch = vi.fn(async (_input: Request, _init: RequestInit) =>
        Response.json({ json: {} }),
      );
      vi.stubGlobal("fetch", fetch);
      const shellRpc = createSpaceRpc(originalSpace);
      await shellRpc.me();
      // For example, an upload continues after reading a file or awaiting another RPC.
      await shellRpc.artifacts.create({
        botId: "bot-a",
        name: "example.txt",
        mimeType: "text/plain",
        contentBase64: "ZXhhbXBsZQ==",
      });
      const headers = fetch.mock.calls.map((call) => new Headers(call[1].headers).get("x-rakazo-space-id"));
      expect(headers).toEqual([originalSpace, originalSpace]);
    },
  );

  it.each([createSpaceRpc, rpcForSpace])(
    "honours a space a call names explicitly with %s",
    async (clientForSpace) => {
      vi.stubGlobal("window", {
        location: { origin: "https://example.test", pathname: "/app" },
      });
      const fetch = vi.fn(async (_input: Request, _init: RequestInit) =>
        Response.json({ json: {} }),
      );
      vi.stubGlobal("fetch", fetch);
      const shellRpc = clientForSpace("space-a");
      await shellRpc.me(undefined, { context: { spaceId: "space-b" } });
      await shellRpc.me(undefined, { context: { spaceId: null } });
      await shellRpc.me();
      const headers = fetch.mock.calls.map((call) =>
        new Headers(call[1].headers).get("x-rakazo-space-id"),
      );
      expect(headers).toEqual(["space-b", null, "space-a"]);
    },
  );
});

describe("space-bound clients", () => {
  it("sends its own space while the shared client names none", async () => {
    const sent: Array<string | null> = [];
    vi.stubGlobal("window", { location: { origin: "http://test", pathname: "/app" } });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: Request, init?: RequestInit) => {
        sent.push(new Headers(init?.headers ?? request.headers).get("x-rakazo-space-id"));
        return Response.json({ json: null });
      }),
    );
    await rpcForSpace("space-other").usage.summary();
    await rpc.usage.summary();
    expect(sent).toEqual(["space-other", null]);
  });

  it("reuses one client per space", () => {
    expect(rpcForSpace("space-a")).toBe(rpcForSpace("space-a"));
    expect(rpcForSpace("space-a")).not.toBe(rpcForSpace("space-b"));
  });
});

it("refuses store checkouts before sending a personal or scoped request", async () => {
  vi.stubGlobal("window", { __mycelliosStore: true, location: { origin: "https://www.mycellios.com" } });
  const send = vi.fn(async () => Response.json({ json: {} }));
  vi.stubGlobal("fetch", send);
  await expect(rpc.billing.checkout()).rejects.toThrow("store app");
  await expect(createSpaceRpc("a").billing.portal()).rejects.toThrow("store app");
  expect(send).not.toHaveBeenCalled();
  await rpc.billing.selectFunding({ funding: "byok" });
  expect(send).toHaveBeenCalledTimes(1);
});
