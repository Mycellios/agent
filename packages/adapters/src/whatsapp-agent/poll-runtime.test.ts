import type {
  AdapterContext,
  MessagingInboundEvent,
  MessagingInboundMessage,
  MessagingInstallation,
} from "@mycellios/adapter-kit";
import { createLogger, createTestSink, installLogger } from "@mycellios/logging";
import { afterEach, describe, expect, it, vi } from "vitest";
import { credentialDigest } from "../credential-digest.js";
import { InstalledMessagingSurface } from "../installed-messaging-surface.js";
import { WhatsAppAgentEmulator } from "../whatsapp-agent-emulator.js";
import { WhatsAppAgentInstallProvider, whatsappAgentWorkspaceId } from "./install-provider.js";
import { WhatsAppAgentPollers } from "./poll-runtime.js";
import { serializeWhatsAppAgentCredential } from "./surface.js";

const INSTALLATION_ID = "c".repeat(32);
const context = {
  operationId: "op",
  traceId: "trace",
  spaceId: "space-1",
  userId: "user-1",
  signal: new AbortController().signal,
} as AdapterContext;
const FAST = {
  reconcileMs: 1_000_000,
  minPollGapMs: 5,
  backoffBaseMs: 5,
  backoffMaxMs: 20,
  conflictWaitMs: 150,
  rateLimitWaitMs: 150,
};

/** What the store keeps is ciphertext: its digest never equals the plaintext key's digest. */
const sealed = (credential: string) => credentialDigest(`sealed:${credential}`);

const logs = createTestSink();
installLogger(createLogger({ service: "api", level: "debug", sinks: [logs] }));
const stops: { shutdown(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(stops.splice(0).map((runtime) => runtime.shutdown()));
  logs.events.length = 0;
});

/** An installation store over one row, with the compare-and-swap cursor the poller relies on. */
function fakeStore(emulator: WhatsAppAgentEmulator, initialCursor: string | null = null) {
  const listeners = new Set<(id: string) => void>();
  let cursor = initialCursor;
  let key = emulator.apiKey;
  let active = true;
  const installation = (): MessagingInstallation => ({
    id: INSTALLATION_ID,
    provider: "whatsapp-agent",
    workspaceId: whatsappAgentWorkspaceId(key),
    workspaceName: "WhatsApp agent",
    spaceId: "space-1",
    userId: "user-1",
    botId: "bot-1",
    credential: serializeWhatsAppAgentCredential({ apiKey: key }),
    sealedDigest: sealed(serializeWhatsAppAgentCredential({ apiKey: key })),
  });
  const store = {
    sealedTargets: vi.fn(async () =>
      active ? [{ id: INSTALLATION_ID, sealedDigest: sealed(installation().credential) }] : [],
    ),
    getById: vi.fn(async (id: string) =>
      active && id === INSTALLATION_ID ? installation() : null,
    ),
    get: vi.fn(async () => (active ? installation() : null)),
    removeWorkspace: vi.fn(async () => undefined),
    isActive: vi.fn(async () => active),
    onChange: (listener: (id: string) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    pollCursor: vi.fn(async () => cursor),
    savePollCursor: vi.fn(async (_id: string, previous: string | null, next: string) => {
      if (cursor !== previous) return false;
      cursor = next;
      return true;
    }),
  };
  return {
    store,
    cursor: () => cursor,
    /** Another process moved the cursor. */
    setCursor(value: string) {
      cursor = value;
    },
    rotate(next: string) {
      key = next;
      for (const listener of listeners) listener(INSTALLATION_ID);
    },
    remove() {
      active = false;
      for (const listener of listeners) listener(INSTALLATION_ID);
    },
  };
}

function inner() {
  return {
    describe: () => ({
      id: "inner",
      contractVersion: "1",
      adapterVersion: "1",
      capabilities: { providers: [] },
    }),
    platforms: () => [],
    handleWebhook: () => null,
    onInbound: () => undefined,
    sendToThread: vi.fn(async () => ({ handle: "1" })),
    openDirectThread: vi.fn(async () => "whatsapp-agent:1"),
    acknowledge: vi.fn(async () => undefined),
    initialize: vi.fn(async () => undefined),
    shutdown: vi.fn(async () => undefined),
  };
}

async function live(
  emulator: WhatsAppAgentEmulator,
  fake: ReturnType<typeof fakeStore>,
  options: {
    sink?: (event: MessagingInboundMessage) => Promise<void>;
    fetch?: typeof fetch;
  } = {},
) {
  const pollers = new WhatsAppAgentPollers(
    fake.store as unknown as ConstructorParameters<typeof WhatsAppAgentPollers>[0],
    inner(),
    { fetch: options.fetch ?? emulator.fetch, timings: FAST },
  );
  stops.push(pollers);
  const events: MessagingInboundMessage[] = [];
  pollers.onInbound(async (event: MessagingInboundEvent) => {
    if (event.type !== "message") return;
    await (options.sink ?? (async () => undefined))(event);
    events.push(event);
  });
  await pollers.initialize();
  return { pollers, events };
}

const logged = () => JSON.stringify(logs.events);

describe("WhatsApp agent polling", () => {
  it("skips the backlog on first connect and saves where the queue stands", async () => {
    const emulator = new WhatsAppAgentEmulator();
    emulator.receive({ text: "old one" });
    emulator.receive({ text: "old two" });
    const fake = fakeStore(emulator);
    const { events } = await live(emulator, fake);
    await vi.waitFor(() => expect(fake.cursor()).toBe(String(emulator.head)));
    expect(fake.store.savePollCursor).toHaveBeenCalledWith(INSTALLATION_ID, null, "1002");
    expect(events).toHaveLength(0);
    // The probe asked for no offset and did not wait.
    expect(emulator.polls[0]).toEqual({ offset: null, timeout: 0 });

    emulator.receive({ text: "first real message" });
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(events[0]?.content).toBe("first real message");
    expect(events.some((event) => event.content.startsWith("old"))).toBe(false);
  });

  it("answers the owner's first message when the queue was empty at connect", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator);
    const { events } = await live(emulator, fake);
    // An empty probe still gives the agent a place: "head", read with the long wait.
    await vi.waitFor(() => expect(fake.cursor()).toBe("head"));
    await vi.waitFor(() => expect(emulator.polls.length).toBeGreaterThan(2));
    expect(emulator.polls.at(-1)).toEqual({ offset: null, timeout: 25 });
    expect(events).toHaveLength(0);

    emulator.receive({ text: "first" });
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(events[0]?.content).toBe("first");
    await vi.waitFor(() => expect(fake.cursor()).toBe("1001"));
    expect(fake.store.savePollCursor).toHaveBeenLastCalledWith(INSTALLATION_ID, "head", "1001");
  });

  it("probes again, without refusing the key, when the saved cursor is unusable", async () => {
    for (const bad of ["abc", "-5", "1.5", "9".repeat(30), ""]) {
      const emulator = new WhatsAppAgentEmulator();
      emulator.receive({ text: "old" });
      const fake = fakeStore(emulator, bad);
      const { pollers, events } = await live(emulator, fake);
      await vi.waitFor(() => expect(fake.cursor()).toBe(String(emulator.head)));
      expect(emulator.polls[0]).toEqual({ offset: null, timeout: 0 });
      expect(fake.store.savePollCursor).toHaveBeenCalledWith(INSTALLATION_ID, bad, "1001");
      expect(pollers.state(INSTALLATION_ID)).toBe("connected");
      expect(events).toHaveLength(0);
      await pollers.shutdown();
    }
  });

  it("polls from the saved offset, first without waiting and then with the long wait", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    await live(emulator, fake);
    await vi.waitFor(() => expect(emulator.polls.length).toBeGreaterThanOrEqual(3));
    expect(emulator.polls.slice(0, 3)).toEqual([
      { offset: 1000, timeout: 0 },
      { offset: 1000, timeout: 25 },
      { offset: 1000, timeout: 25 },
    ]);
  });

  it("delivers scoped owner-only messages in order and persists the cursor by compare-and-swap", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    const { events } = await live(emulator, fake);
    emulator.receive({ text: "one", name: "Ana" });
    emulator.receive({ text: "two", id: "wamid.TWO" });
    await vi.waitFor(() => expect(events).toHaveLength(2));
    const workspaceId = whatsappAgentWorkspaceId(emulator.apiKey);
    expect(events.map((event) => event.content)).toEqual(["one", "two"]);
    expect(events[0]).toMatchObject({
      provider: "whatsapp-agent",
      isDirect: true,
      fromLabel: "Ana",
      threadId: `whatsapp-agent~${INSTALLATION_ID}:${emulator.ownerId}`,
      from: `${workspaceId}:${emulator.ownerId}`,
      handle: `${workspaceId}:wamid.EMU1`,
      workspaceId,
      installationId: INSTALLATION_ID,
      installationSpaceId: "space-1",
      installationBotId: "bot-1",
      installationBotOnly: true,
      installationOwnerOnly: true,
    });
    expect(events[1]?.handle).toBe(`${workspaceId}:wamid.TWO`);
    await vi.waitFor(() => expect(fake.cursor()).toBe("1002"));
    // Each save names the value it replaces, so it can only move forward.
    expect(
      fake.store.savePollCursor.mock.calls.map(([, previous, next]) => [previous, next]),
    ).toEqual([["1000", "1002"]]);
  });

  it("never moves the cursor back", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    const page = {
      object: "whatsapp_agent_platform",
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    from: "user:1",
                    id: "w1",
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: "text",
                    text: { body: "x" },
                  },
                ],
              },
            },
          ],
        },
      ],
      next_offset: 500,
    };
    const pages = [Response.json(page)];
    const fetcher: typeof fetch = async () => pages.shift() ?? new Response(null, { status: 204 });
    const { events } = await live(emulator, fake, { fetch: fetcher });
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(fake.store.savePollCursor).not.toHaveBeenCalled();
    expect(fake.cursor()).toBe("1000");
  });

  it("re-reads the stored cursor when another process moved it", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    await live(emulator, fake);
    await vi.waitFor(() => expect(emulator.polls.length).toBeGreaterThan(1));
    fake.setCursor("5000");
    emulator.receive({ text: "lost race" });
    await vi.waitFor(() => expect(emulator.polls.some((poll) => poll.offset === 5000)).toBe(true));
    // The competing value stands; the stale write did not overwrite it.
    expect(fake.cursor()).toBe("5000");
  });

  it("keeps the cursor and retries when the sink fails, without redelivering what it took", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    let failures = 2;
    const delivered: string[] = [];
    const { events } = await live(emulator, fake, {
      sink: async (event) => {
        if (event.content === "second" && failures-- > 0) throw new Error("db down");
        delivered.push(event.content);
      },
    });
    emulator.receive({ text: "first" });
    emulator.receive({ text: "second" });
    await vi.waitFor(() => expect(events).toHaveLength(2));
    expect(delivered).toEqual(["first", "second"]);
    // The offset only moved once the whole page was taken.
    expect(fake.store.savePollCursor).toHaveBeenCalledTimes(1);
    expect(fake.cursor()).toBe("1002");
    expect(logged()).not.toContain("db down");
  });

  it("skips a page after five failed deliveries and carries on", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    let attempts = 0;
    const { events } = await live(emulator, fake, {
      sink: async (event) => {
        if (event.content === "poison") {
          attempts++;
          throw new Error("always fails");
        }
      },
    });
    emulator.receive({ text: "poison" });
    await vi.waitFor(() => expect(fake.cursor()).toBe("1001"), { timeout: 3_000 });
    expect(attempts).toBe(5);
    expect(logged()).toContain("skipped after repeated delivery failures");
    emulator.receive({ text: "fine" });
    await vi.waitFor(() => expect(events.map((event) => event.content)).toEqual(["fine"]));
  });

  it("holds messages while no consumer is registered", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    const pollers = new WhatsAppAgentPollers(
      fake.store as unknown as ConstructorParameters<typeof WhatsAppAgentPollers>[0],
      inner(),
      { fetch: emulator.fetch, timings: FAST },
    );
    stops.push(pollers);
    await pollers.initialize();
    emulator.receive({ text: "early" });
    // Well past the five-failure limit: a missing consumer is not a failed delivery.
    await vi.waitFor(() => expect(emulator.polls.length).toBeGreaterThan(10));
    expect(fake.cursor()).toBe("1000");
    expect(logged()).not.toContain("skipped after repeated delivery failures");

    const taken: string[] = [];
    pollers.onInbound(async (event: MessagingInboundEvent) => {
      if (event.type === "message") taken.push(event.content);
    });
    await vi.waitFor(() => expect(taken).toEqual(["early"]));
    await vi.waitFor(() => expect(fake.cursor()).toBe("1001"));
  });

  it("does not advance past a page whose agent was removed while it was delivered", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    const { pollers } = await live(emulator, fake, {
      sink: async () => {
        fake.remove();
        await new Promise((resolve) => setTimeout(resolve, 40));
      },
    });
    await vi.waitFor(() => expect(pollers.isLive(INSTALLATION_ID)).toBe(true));
    emulator.receive({ text: "mid-flight" });
    await vi.waitFor(() => expect(pollers.isLive(INSTALLATION_ID)).toBe(false));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(fake.cursor()).toBe("1000");
    expect(fake.store.savePollCursor).not.toHaveBeenCalled();
  });

  it("counts failures per page, so an earlier recovered page never shortens a later one", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    const failures = new Map([
      ["a", 2],
      ["b", 4],
    ]);
    const { events } = await live(emulator, fake, {
      sink: async (event) => {
        const left = failures.get(event.content) ?? 0;
        if (left > 0) {
          failures.set(event.content, left - 1);
          throw new Error("temporary");
        }
      },
    });
    emulator.receive({ text: "a" });
    await vi.waitFor(() => expect(events.map((event) => event.content)).toEqual(["a"]));
    emulator.receive({ text: "b" });
    await vi.waitFor(() => expect(events.map((event) => event.content)).toEqual(["a", "b"]));
    expect(logged()).not.toContain("skipped after repeated delivery failures");
  });

  it("reads the cursor again after a wait, so another process's progress is honored", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    const { pollers } = await live(emulator, fake);
    await vi.waitFor(() => expect(emulator.polls.length).toBeGreaterThan(1));
    emulator.failNext("updates", { status: 409, code: 1_752_041 });
    await vi.waitFor(() => expect(pollers.state(INSTALLATION_ID)).toBe("limited"));
    fake.setCursor("5000");
    await vi.waitFor(() => expect(emulator.polls.at(-1)?.offset).toBe(5000), { timeout: 3_000 });
  });

  it("does not start an agent that was removed while it was being set up", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    const original = fake.store.getById.getMockImplementation()!;
    fake.store.getById.mockImplementation(async (id: string) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return original(id);
    });
    const pollers = new WhatsAppAgentPollers(
      fake.store as unknown as ConstructorParameters<typeof WhatsAppAgentPollers>[0],
      inner(),
      { fetch: emulator.fetch, timings: FAST },
    );
    stops.push(pollers);
    void pollers.refresh(INSTALLATION_ID);
    await pollers.shutdown();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(emulator.polls).toHaveLength(0);
    expect(pollers.isLive(INSTALLATION_ID)).toBe(false);
  });

  it("stops polling a key WhatsApp refuses until a new key is saved", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const oldKey = emulator.apiKey;
    const fake = fakeStore(emulator, "1000");
    const { pollers, events } = await live(emulator, fake);
    await vi.waitFor(() => expect(pollers.state(INSTALLATION_ID)).toBe("connected"));
    emulator.revokeKey();
    await vi.waitFor(() => expect(pollers.state(INSTALLATION_ID)).toBe("refused"));
    const seen = emulator.polls.length;
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(emulator.polls.length).toBeLessThanOrEqual(seen + 1);
    expect(logged()).toContain("refused an owner's agent key");
    expect(logged()).not.toContain(oldKey);

    // The owner pastes a new key: polling resumes.
    emulator.apiKey = "a-brand-new-agent-key-0002";
    fake.rotate(emulator.apiKey);
    await vi.waitFor(() => expect(pollers.state(INSTALLATION_ID)).toBe("connected"));
    emulator.receive({ text: "back again" });
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(logged()).not.toContain(emulator.apiKey);
  });

  it("leaves a refused key alone however often it reconciles", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    const { pollers } = await live(emulator, fake);
    await vi.waitFor(() => expect(pollers.state(INSTALLATION_ID)).toBe("connected"));
    // A rotation to a key WhatsApp does not know.
    fake.rotate("a-key-whatsapp-never-issued-0001");
    await vi.waitFor(() => expect(pollers.state(INSTALLATION_ID)).toBe("refused"));
    // Refused calls never reach the poll log, so count every request that arrives.
    const seen = emulator.requests.length;
    for (let round = 0; round < 3; round++) {
      await pollers.reconcile();
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    expect(emulator.requests.length).toBe(seen);
    expect(pollers.state(INSTALLATION_ID)).toBe("refused");
  });

  it("forgets a refused key once its agent is gone", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    const { pollers } = await live(emulator, fake);
    emulator.failNext("updates", { status: 401, code: 190 });
    await vi.waitFor(() => expect(pollers.state(INSTALLATION_ID)).toBe("refused"));
    fake.store.getById.mockResolvedValue(null);
    fake.store.sealedTargets.mockResolvedValue([]);
    await pollers.reconcile();
    const refused = (pollers as unknown as { refused: Map<string, string> }).refused;
    expect(refused.size).toBe(0);
  });

  it("starts again when the same refused key is saved anew", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    const { pollers } = await live(emulator, fake);
    emulator.failNext("updates", { status: 401, code: 190 });
    await vi.waitFor(() => expect(pollers.state(INSTALLATION_ID)).toBe("refused"));
    fake.rotate(emulator.apiKey);
    await vi.waitFor(() => expect(pollers.state(INSTALLATION_ID)).toBe("connected"));
  });

  it("waits a minute-scale pause after a replaced poll and after a rate limit", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    const times: number[] = [];
    const fetcher: typeof fetch = (input, init) => {
      if (String(input).includes("/updates")) times.push(Date.now());
      return emulator.fetch(input, init);
    };
    const { pollers } = await live(emulator, fake, { fetch: fetcher });
    await vi.waitFor(() => expect(times.length).toBeGreaterThan(1));

    emulator.failNext("updates", { status: 409, code: 1_752_041 });
    await vi.waitFor(() => expect(pollers.state(INSTALLATION_ID)).toBe("limited"));
    const afterConflict = times.length;
    await vi.waitFor(() => expect(times.length).toBeGreaterThan(afterConflict), { timeout: 3_000 });
    expect(times[afterConflict]! - times[afterConflict - 1]!).toBeGreaterThanOrEqual(140);

    emulator.failNext("updates", { status: 429, retryAfter: 0.3 });
    await vi.waitFor(() => expect(pollers.state(INSTALLATION_ID)).toBe("limited"));
    const afterLimit = times.length;
    await vi.waitFor(() => expect(times.length).toBeGreaterThan(afterLimit), { timeout: 3_000 });
    // The service's own hint wins over the default wait.
    expect(times[afterLimit]! - times[afterLimit - 1]!).toBeGreaterThanOrEqual(290);
    await vi.waitFor(() => expect(pollers.state(INSTALLATION_ID)).toBe("connected"));
  });

  it("backs off after other failures and recovers without moving the cursor", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    emulator.failNext("updates", { status: 500 }, 3);
    const { pollers, events } = await live(emulator, fake);
    expect(pollers.state(INSTALLATION_ID)).toBe("connecting");
    await vi.waitFor(() => expect(pollers.state(INSTALLATION_ID)).toBe("connected"));
    expect(fake.cursor()).toBe("1000");
    emulator.receive({ text: "after the outage" });
    await vi.waitFor(() => expect(events).toHaveLength(1));
  });

  it("leaves no key in any log line or error it produces", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    const { events } = await live(emulator, fake, {
      sink: async () => {
        throw new Error(`sink failed with ${emulator.apiKey}`);
      },
    });
    emulator.failNext("updates", { status: 500 });
    emulator.failNext("updates", { status: 409 });
    emulator.receive({ text: "x" });
    await vi.waitFor(() => expect(emulator.polls.length).toBeGreaterThan(8));
    expect(events).toHaveLength(0);
    expect(logged()).not.toContain(emulator.apiKey);
    expect(logged()).toContain("whatsapp agent poll failed");
  });

  it("stops polling when the agent is removed", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    const { pollers } = await live(emulator, fake);
    await vi.waitFor(() => expect(pollers.isLive(INSTALLATION_ID)).toBe(true));
    fake.remove();
    await vi.waitFor(() => expect(pollers.isLive(INSTALLATION_ID)).toBe(false));
    const seen = emulator.polls.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(emulator.polls.length).toBeLessThanOrEqual(seen + 1);
  });

  it("does not deliver for an installation that is no longer active", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    const { pollers, events } = await live(emulator, fake);
    await vi.waitFor(() => expect(pollers.isLive(INSTALLATION_ID)).toBe(true));
    fake.store.isActive.mockResolvedValue(false);
    emulator.receive({ text: "late" });
    await vi.waitFor(() => expect(fake.store.isActive).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(events).toHaveLength(0);
    expect(fake.cursor()).toBe("1000");
  });

  it("passes everything but inbound through to the wrapped surface", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    const wrapped = inner();
    const pollers = new WhatsAppAgentPollers(
      fake.store as unknown as ConstructorParameters<typeof WhatsAppAgentPollers>[0],
      wrapped,
      { fetch: emulator.fetch, timings: FAST },
    );
    stops.push(pollers);
    await pollers.sendToThread({ threadId: "t", body: "b" }, context);
    expect(wrapped.sendToThread).toHaveBeenCalledOnce();
    await pollers.shutdown();
    expect(wrapped.shutdown).toHaveBeenCalledOnce();
  });
});

describe("installed WhatsApp agents through the installation surface", () => {
  it("sends to and acknowledges the owner's scoped thread with the agent's own key", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator, "1000");
    const provider = new WhatsAppAgentInstallProvider(emulator.fetch);
    const surface = new InstalledMessagingSurface(fake.store, provider);
    const workspaceId = whatsappAgentWorkspaceId(emulator.apiKey);
    const thread = `whatsapp-agent~${INSTALLATION_ID}:${emulator.ownerId}`;
    await surface.sendToThread({ threadId: thread, body: "hi" }, context);
    expect(emulator.sent).toEqual([{ to: emulator.ownerId, type: "text", text: "hi" }]);
    await surface.acknowledge(thread, `${workspaceId}:wamid.IN`, context);
    expect(emulator.statuses).toEqual([{ messageId: "wamid.IN", typing: true }]);
    expect(
      await surface.openDirectThread(
        "whatsapp-agent",
        `${workspaceId}:${emulator.ownerId}`,
        context,
      ),
    ).toBe(thread);
    expect(surface.platforms()).toEqual([
      expect.objectContaining({ provider: "whatsapp-agent", installedOnly: true }),
    ]);
    await surface.shutdown();
  });

  it("answers every webhook for this provider as not found", async () => {
    const emulator = new WhatsAppAgentEmulator();
    const fake = fakeStore(emulator);
    const surface = new InstalledMessagingSurface(
      fake.store,
      new WhatsAppAgentInstallProvider(emulator.fetch),
    );
    const request = () => new Request("https://api.test/hook", { method: "POST", body: "{}" });
    expect((await surface.handleWebhook("whatsapp-agent", request()))?.status).toBe(404);
    expect(
      (await surface.handleWebhook(`whatsapp-agent~${INSTALLATION_ID}`, request()))?.status,
    ).toBe(404);
    // Refused before anything is looked up.
    expect(fake.store.getById).not.toHaveBeenCalled();
    expect(fake.store.get).not.toHaveBeenCalled();
    await surface.shutdown();
  });
});
