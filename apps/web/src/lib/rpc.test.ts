import { afterEach, describe, expect, it, vi } from "vitest";
import { prioritizeChatHistory } from "./chat-read-priority";
import { i18n } from "./i18n";
import {
  clearSpaceSelection,
  createSpaceRpc,
  leaveUnavailableSpace,
  rpc,
  rpcForSpace,
  selectedSpaceId,
  selectSpace,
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
  it("pins a floating chat to its Space without changing the main window's saved selection", async () => {
    const remove = vi.fn(), write = vi.fn(), read = vi.fn(() => "main-space");
    vi.stubGlobal("window", {
      mycelliosDesktop: { chatWindow: { kind: "floating", spaceId: "chat-space" } },
      localStorage: { getItem: read, setItem: write, removeItem: remove },
    });
    expect(selectedSpaceId()).toBe("chat-space");
    expect(selectSpace("another-space")).toBe(false);
    expect(selectSpace("chat-space")).toBe(true);
    clearSpaceSelection();
    await leaveUnavailableSpace("chat-space");
    expect(write).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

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

describe("unavailable space", () => {
  function browser(selected: string, spaces: string[] | null) {
    const items = new Map([["mycellios:space-id", selected]]);
    const reload = vi.fn();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => items.set(key, value),
        removeItem: (key: string) => items.delete(key),
      },
      location: { origin: "http://app.example", reload },
    });
    const fetch = vi.fn(async (_request: Request, init?: RequestInit) => {
      if (!spaces)
        return Response.json({ json: { code: "UNAUTHORIZED", status: 401 } }, { status: 401 });
      expect(new Headers(init?.headers).has("x-rakazo-space-id")).toBe(false);
      return Response.json({
        json: {
          current: {
            id: "home",
            name: "Home",
            bots: [],
            groups: [],
            externalConversations: [],
            botSections: [],
          },
          spaces: spaces.map((id) => ({ id })),
        },
      });
    });
    vi.stubGlobal("fetch", fetch);
    return { items, reload };
  }

  it("drops a space the user is no longer in and reloads", async () => {
    const { items, reload } = browser("space-gone", ["home"]);
    await leaveUnavailableSpace("space-gone");
    expect(items.has("mycellios:space-id")).toBe(false);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("recovers from a 401 on the shell's space-bound client", async () => {
    const { items, reload } = browser("space-gone", ["home"]);
    const fetch = vi.mocked(globalThis.fetch);
    const list = fetch.getMockImplementation()!;
    fetch.mockImplementation(async (request, init) =>
      new Headers(init?.headers).get("x-rakazo-space-id") === "space-gone"
        ? Response.json({ json: { code: "UNAUTHORIZED", status: 401 } }, { status: 401 })
        : list(request, init),
    );
    await expect(createSpaceRpc("space-gone").me()).rejects.toMatchObject({ status: 401 });
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(items.has("mycellios:space-id")).toBe(false);
  });

  it("keeps a space the user still has, and keeps it when signed out", async () => {
    for (const spaces of [["home", "space-a"], null]) {
      const { items, reload } = browser("space-a", spaces);
      await leaveUnavailableSpace("space-a");
      expect(items.get("mycellios:space-id")).toBe("space-a");
      expect(reload).not.toHaveBeenCalled();
    }
  });
});

describe("space selection storage", () => {
  it("reports localStorage write failures without throwing", () => {
    const localStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error("quota exceeded");
      },
      removeItem: () => {
        throw new Error("quota exceeded");
      },
    };
    vi.stubGlobal("window", { localStorage });
    vi.stubGlobal("localStorage", localStorage);

    expect(selectSpace("space-support")).toBe(false);
    expect(() => clearSpaceSelection()).not.toThrow();
    expect(selectedSpaceId()).toBeNull();
  });

  it("treats an already-persisted selection as success when writes fail", () => {
    const localStorage = {
      getItem: (key: string) => (key === "mycellios:space-id" ? "space-support" : null),
      setItem: () => {
        throw new Error("quota exceeded");
      },
      removeItem: vi.fn(),
    };
    vi.stubGlobal("window", { localStorage });
    vi.stubGlobal("localStorage", localStorage);

    expect(selectSpace("space-support")).toBe(true);
    expect(selectSpace("space-other")).toBe(false);
  });

  it("reports when a space selection was persisted", () => {
    const setItem = vi.fn();
    const localStorage = { getItem: () => null, setItem, removeItem: vi.fn() };
    vi.stubGlobal("window", { localStorage });
    vi.stubGlobal("localStorage", localStorage);

    expect(selectSpace("space-support")).toBe(true);
    expect(setItem).toHaveBeenCalledWith("mycellios:space-id", "space-support");
  });
});

describe("shell RPC space isolation", () => {
  it("sends private writes only after the server admits the exact thread", async () => {
    vi.stubGlobal("window", { location: { origin: "https://example.test", pathname: "/app" }, localStorage: { getItem: () => "space-a" } });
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
  it("pins the actual wire request to its task and Space after another view changes selection", async () => {
    let selected = "space-a";
    vi.stubGlobal("window", { location: { origin: "https://example.test", pathname: "/app" }, localStorage: { getItem: () => selected } });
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
    selected = "space-b";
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
    "keeps async follow-up requests in the original space %s after selection changes",
    async (originalSpace) => {
      let selected = originalSpace;
      vi.stubGlobal("window", {
        location: { origin: "https://example.test", pathname: "/app" },
        localStorage: { getItem: () => selected },
      });
      const fetch = vi.fn(async (_input: Request, _init: RequestInit) =>
        Response.json({ json: {} }),
      );
      vi.stubGlobal("fetch", fetch);
      const shellRpc = createSpaceRpc(selectedSpaceId());
      await shellRpc.me();
      selected = "space-b";
      // For example, an upload continues after reading a file or awaiting another RPC.
      await shellRpc.artifacts.create({
        botId: "bot-a",
        name: "example.txt",
        mimeType: "text/plain",
        contentBase64: "ZXhhbXBsZQ==",
      });
      await rpc.me();
      const headers = fetch.mock.calls.map((call) => {
        const init = call[1];
        return new Headers(init.headers).get("x-rakazo-space-id");
      });
      expect(headers).toEqual([originalSpace, originalSpace, "space-b"]);
    },
  );

  it.each([createSpaceRpc, rpcForSpace])(
    "honours a space a call names explicitly with %s",
    async (clientForSpace) => {
      vi.stubGlobal("window", {
        location: { origin: "https://example.test", pathname: "/app" },
        localStorage: { getItem: () => "space-a" },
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
  function stubSelection(selected: string) {
    const localStorage = {
      getItem: (key: string) => (key === "mycellios:space-id" ? selected : null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    };
    const sent: Array<string | null> = [];
    vi.stubGlobal("window", {
      localStorage,
      location: { origin: "http://test", pathname: "/app" },
    });
    vi.stubGlobal("localStorage", localStorage);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: Request, init?: RequestInit) => {
        sent.push(new Headers(init?.headers ?? request.headers).get("x-rakazo-space-id"));
        return Response.json({ json: null });
      }),
    );
    return sent;
  }

  it("sends its own space whichever space is selected", async () => {
    const sent = stubSelection("space-selected");
    await rpcForSpace("space-other").usage.summary();
    await rpc.usage.summary();
    expect(sent).toEqual(["space-other", "space-selected"]);
  });

  it("reuses one client per space", () => {
    expect(rpcForSpace("space-a")).toBe(rpcForSpace("space-a"));
    expect(rpcForSpace("space-a")).not.toBe(rpcForSpace("space-b"));
  });
});
