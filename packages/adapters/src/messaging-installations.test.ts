import type { MessagingInstallProvider, SecretStore } from "@mycellios/adapter-kit";
import type { Actor } from "@mycellios/contracts";
import type { PrismaClient } from "@mycellios/db";
import { expect, it, vi } from "vitest";
import { credentialDigest } from "./credential-digest.js";
import { MessagingInstallations } from "./messaging-installations.js";

const actor: Actor = {
  spaceId: "space-a",
  userId: "user-a",
  email: "fake@example.test",
  isDeploymentOwner: false,
};
function fixture() {
  let session: {
    id: string;
    provider: string;
    botId: string;
    spaceId: string;
    userId: string;
    expiresAt: Date;
  } | null = null;
  let installation: Record<string, unknown> | null = null;
  const prisma = {
    bot: { findFirst: vi.fn(async () => ({ id: "bot-a" })) },
    spaceMember: { findFirst: vi.fn(async () => ({ id: "member-a" })) },
    messagingInstallSession: {
      create: vi.fn(async ({ data }) => {
        session = data;
        return data;
      }),
      findUnique: vi.fn(async ({ where }) => (session?.id === where.id ? session : null)),
      deleteMany: vi.fn(async ({ where }) => {
        if (where.id && session?.id === where.id) {
          session = null;
          return { count: 1 };
        }
        return { count: 0 };
      }),
    },
    messagingInstallation: {
      findUnique: vi.fn(async () => installation),
      create: vi.fn(async ({ data }) => {
        installation = data;
        return data;
      }),
      updateMany: vi.fn(async ({ data }) => {
        Object.assign(installation!, data);
        return { count: 1 };
      }),
      findFirst: vi.fn(async ({ where }) =>
        installation?.spaceId === where.spaceId && installation?.userId === where.userId
          ? installation
          : null,
      ),
      findMany: vi.fn(async () => []),
      deleteMany: vi.fn(async () => {
        installation = null;
        return { count: 1 };
      }),
    },
    messagingIdentity: { deleteMany: vi.fn(async () => ({ count: 1 })) },
    $transaction: vi.fn(async (fn) => fn(prisma)),
  };
  const provider = {
    provider: "slack",
    authorizeUrl: (state: string) => `https://slack.com/install?state=${state}`,
    exchange: vi.fn(async () => ({
      workspaceId: "T1",
      workspaceName: "Test workspace",
      credential: "fake-token",
    })),
  } as unknown as MessagingInstallProvider;
  const secrets = {
    put: vi.fn(async () => ({ ciphertext: "sealed-token" })),
    load: vi.fn(async () => "fake-token"),
    delete: vi.fn(async () => undefined),
  } as unknown as SecretStore;
  const cleanupJobs = { enqueue: vi.fn(async () => undefined) };
  return {
    cleanupJobs,
    manager: new MessagingInstallations(
      prisma as unknown as PrismaClient,
      secrets,
      provider,
      cleanupJobs,
    ),
    prisma,
    provider,
    secrets,
    setSession: (value: typeof session) => {
      session = value;
    },
    getSession: () => session,
    setInstallation: (value: typeof installation) => {
      installation = value;
    },
    getInstallation: () => installation,
  };
}
async function begin(f: ReturnType<typeof fixture>) {
  return new URL(await f.manager.start(actor, "bot-a")).searchParams.get("state")!;
}
it("binds a hashed one-use state to the tenant and stores only the sealed credential", async () => {
  const f = fixture();
  const state = await begin(f);
  expect(f.getSession()).toMatchObject({
    spaceId: actor.spaceId,
    userId: actor.userId,
    botId: "bot-a",
  });
  expect(f.getSession()?.id).not.toBe(state);
  await f.manager.complete(state, "code");
  expect(f.getInstallation()).toMatchObject({
    spaceId: "space-a",
    userId: "user-a",
    botId: "bot-a",
    workspaceId: "T1",
    ciphertext: "sealed-token",
  });
  expect(JSON.stringify(f.getInstallation())).not.toContain("fake-token");
  await expect(f.manager.complete(state, "code")).rejects.toThrow("expired");
  expect(f.provider.exchange).toHaveBeenCalledTimes(1);
});
it("rejects expired and forged state before contacting Slack", async () => {
  const f = fixture();
  const state = await begin(f);
  await expect(f.manager.complete("forged", "code")).rejects.toThrow("Invalid");
  f.setSession({ ...f.getSession()!, expiresAt: new Date(0) });
  await expect(f.manager.complete(state, "code")).rejects.toThrow("expired");
  expect(f.provider.exchange).not.toHaveBeenCalled();
});
it("does not let another Mycellios space claim an installed Slack workspace", async () => {
  const f = fixture();
  const state = await begin(f);
  f.setInstallation({
    id: "other",
    spaceId: "space-b",
    userId: "user-b",
    botId: "bot-b",
    ciphertext: "other-secret",
  });
  await expect(f.manager.complete(state, "code")).rejects.toThrow("already connected");
  expect(f.secrets.put).not.toHaveBeenCalled();
  expect(f.prisma.messagingInstallation.updateMany).not.toHaveBeenCalled();
});
it("rechecks membership and bot ownership after authorization", async () => {
  const f = fixture();
  const state = await begin(f);
  f.prisma.spaceMember.findFirst.mockResolvedValueOnce(null as never);
  await expect(f.manager.complete(state, "code")).rejects.toThrow("owner");
  expect(f.provider.exchange).not.toHaveBeenCalled();
});
it("requires an owned, active bot before creating an install URL", async () => {
  const f = fixture();
  f.prisma.bot.findFirst.mockResolvedValueOnce(null as never);
  await expect(f.manager.start(actor, "bot-b")).rejects.toThrow("Bot not found");
  expect(f.prisma.messagingInstallSession.create).not.toHaveBeenCalled();
});
it("disconnects only an installation owned by the current space and user", async () => {
  const f = fixture();
  f.setInstallation({
    id: "installation-a",
    provider: "slack",
    spaceId: "space-a",
    userId: "user-a",
    ciphertext: "sealed-token",
  });
  await f.manager.remove({ ...actor, spaceId: "space-b" }, "installation-a");
  expect(f.prisma.messagingInstallation.deleteMany).not.toHaveBeenCalled();
  await f.manager.remove(actor, "installation-a");
  expect(f.prisma.messagingIdentity.deleteMany).toHaveBeenCalledWith({
    where: {
      spaceId: "space-a",
      provider: "slack",
      dmThreadId: { startsWith: "slack~installation-a:" },
    },
  });
  expect(f.getInstallation()).toBeNull();
  expect(f.secrets.delete).toHaveBeenCalledWith("sealed-token", "installation-a");
});
it("does not load credentials after the installation owner loses membership", async () => {
  const f = fixture();
  f.setInstallation({
    id: "installation-a",
    provider: "slack",
    spaceId: "space-a",
    userId: "user-a",
    botId: "bot-a",
    ciphertext: "sealed",
  });
  f.prisma.spaceMember.findFirst.mockResolvedValueOnce(null as never);
  expect(await f.manager.getById("installation-a")).toBeNull();
  expect(f.secrets.load).not.toHaveBeenCalled();
});

it("removes an old secret reference after a successful reconnect", async () => {
  const f = fixture();
  await f.manager.complete(await begin(f), "code");
  const id = f.getInstallation()!.id as string;
  vi.mocked(f.secrets.put).mockResolvedValueOnce({
    id,
    ref: "replacement",
    ciphertext: "replacement",
  });
  await f.manager.complete(await begin(f), "code");
  expect(f.secrets.delete).toHaveBeenCalledWith("sealed-token", id);
  expect(f.getInstallation()?.ciphertext).toBe("replacement");
});

it("removes an unreferenced secret if persisting an installation fails", async () => {
  const f = fixture();
  const state = await begin(f);
  f.prisma.messagingInstallation.create.mockRejectedValueOnce(new Error("write failed"));
  await expect(f.manager.complete(state, "code")).rejects.toThrow("write failed");
  expect(f.secrets.delete).toHaveBeenCalledWith("sealed-token", expect.any(String));
});

it("does not delete a credential when a write committed before a transport error", async () => {
  const f = fixture();
  const state = await begin(f);
  f.prisma.messagingInstallation.create.mockImplementationOnce(async ({ data }) => {
    f.setInstallation(data);
    throw new Error("response lost");
  });
  await expect(f.manager.complete(state, "code")).rejects.toThrow("response lost");
  expect(f.secrets.delete).not.toHaveBeenCalled();
});

it("disconnects installations and deletes their secret references before destroying a bot", async () => {
  const f = fixture();
  f.setInstallation({
    id: "install-a",
    provider: "slack",
    spaceId: actor.spaceId,
    userId: actor.userId,
    botId: "bot-a",
    ciphertext: "remote-reference",
  });
  f.prisma.messagingInstallation.findMany.mockResolvedValueOnce([f.getInstallation()] as never);
  await f.manager.removeForBot({ id: "bot-a", spaceId: actor.spaceId, userId: actor.userId });
  expect(f.prisma.messagingInstallation.findMany).toHaveBeenCalledWith({
    where: { botId: "bot-a", provider: "slack", spaceId: actor.spaceId, userId: actor.userId },
  });
  expect(f.secrets.delete).toHaveBeenCalledWith("remote-reference", "install-a");
});

it("keeps a completed reconnect successful when external cleanup needs a retry", async () => {
  const f = fixture();
  await f.manager.complete(await begin(f), "code");
  const id = f.getInstallation()!.id as string;
  vi.mocked(f.secrets.put).mockResolvedValueOnce({ id, ref: "new-ref", ciphertext: "new-ref" });
  vi.mocked(f.secrets.delete).mockRejectedValueOnce(new Error("secret store unavailable"));
  await expect(f.manager.complete(await begin(f), "code")).resolves.toBeUndefined();
  expect(f.getInstallation()?.ciphertext).toBe("new-ref");
  expect(f.cleanupJobs.enqueue).toHaveBeenCalledWith(
    expect.objectContaining({
      name: "messaging.credential-cleanup",
      payload: { installationId: id, ref: "sealed-token" },
    }),
  );
});

it("keeps a completed disconnect successful when external cleanup needs a retry", async () => {
  const f = fixture();
  await f.manager.complete(await begin(f), "code");
  const id = f.getInstallation()!.id as string;
  vi.mocked(f.secrets.delete).mockRejectedValueOnce(new Error("secret store unavailable"));
  await expect(f.manager.remove(actor, id)).resolves.toBeUndefined();
  expect(f.getInstallation()).toBeNull();
  expect(f.cleanupJobs.enqueue).toHaveBeenCalledWith(
    expect.objectContaining({ payload: { installationId: id, ref: "sealed-token" } }),
  );
});

function polled(grant: { cursor?: string }) {
  const f = fixture();
  const provider = {
    provider: "whatsapp-agent",
    verifyCredential: vi.fn(async () => ({
      workspaceId: "wa-1",
      workspaceName: "WhatsApp agent",
      credential: '{"v":1,"apiKey":"fake-key"}',
      ...grant,
    })),
  } as unknown as MessagingInstallProvider;
  const manager = new MessagingInstallations(
    f.prisma as unknown as PrismaClient,
    f.secrets,
    provider,
  );
  return { ...f, manager, provider };
}

it("stores the grant's poll cursor with a new pasted-credential installation", async () => {
  const f = polled({ cursor: "1002" });
  await f.manager.connect(actor, "bot-a", { workspaceId: "wa-1", token: "fake-key" });
  expect(f.getInstallation()).toMatchObject({ workspaceId: "wa-1", pollCursor: "1002" });
  expect(JSON.stringify(f.getInstallation())).not.toContain("fake-key");
});

it("leaves the cursor empty when the provider gives none", async () => {
  const f = polled({});
  await f.manager.connect(actor, "bot-a", { workspaceId: "wa-1", token: "fake-key" });
  expect(f.getInstallation()).not.toHaveProperty("pollCursor");
});

it("keeps an existing cursor when the same agent is connected again", async () => {
  const f = polled({ cursor: "9000" });
  f.setInstallation({
    id: "existing",
    spaceId: "space-a",
    userId: "user-a",
    botId: "bot-a",
    ciphertext: "old-sealed",
    pollCursor: "1500",
  });
  await f.manager.connect(actor, "bot-a", { workspaceId: "wa-1", token: "fake-key" });
  expect(f.getInstallation()).toMatchObject({ ciphertext: "sealed-token", pollCursor: "1500" });
});

it("adopts the grant's cursor on a reconnect that never had one", async () => {
  const f = polled({ cursor: "9000" });
  f.setInstallation({
    id: "existing",
    spaceId: "space-a",
    userId: "user-a",
    botId: "bot-a",
    ciphertext: "old-sealed",
    pollCursor: null,
  });
  await f.manager.connect(actor, "bot-a", { workspaceId: "wa-1", token: "fake-key" });
  expect(f.getInstallation()).toMatchObject({ pollCursor: "9000" });
});

it("reads the poll cursor and moves it only from the value it expects", async () => {
  const f = polled({});
  f.prisma.messagingInstallation.findUnique.mockResolvedValueOnce({ pollCursor: "1000" });
  expect(await f.manager.pollCursor("inst")).toBe("1000");
  f.prisma.messagingInstallation.findUnique.mockResolvedValueOnce(null);
  expect(await f.manager.pollCursor("gone")).toBeNull();

  f.prisma.messagingInstallation.updateMany.mockResolvedValueOnce({ count: 1 });
  expect(await f.manager.savePollCursor("inst", "1000", "1002")).toBe(true);
  expect(f.prisma.messagingInstallation.updateMany).toHaveBeenLastCalledWith({
    where: { id: "inst", pollCursor: "1000" },
    data: { pollCursor: "1002" },
  });
  f.prisma.messagingInstallation.updateMany.mockResolvedValueOnce({ count: 0 });
  expect(await f.manager.savePollCursor("inst", null, "1002")).toBe(false);
  expect(f.prisma.messagingInstallation.updateMany).toHaveBeenLastCalledWith({
    where: { id: "inst", pollCursor: null },
    data: { pollCursor: "1002" },
  });
});

type Row = {
  id: string;
  provider: string;
  workspaceId: string;
  workspaceName: string;
  spaceId: string;
  userId: string;
  botId: string;
  ciphertext: string;
  pollCursor: string | null;
  createdAt: Date;
};

/** A stateful in-memory table shared by several providers' stores, like the real database. */
function shared() {
  const rows: Row[] = [];
  const identities: Array<{ dmThreadId: string; provider: string; spaceId: string }> = [];
  const linkCodes: Array<{ botId: string }> = [];
  let tick = 0;
  const matches = (row: Row, where: Record<string, unknown> | undefined) =>
    Object.entries(where ?? {}).every(([key, value]) => {
      if (key === "provider_workspaceId") {
        const pair = value as { provider: string; workspaceId: string };
        return row.provider === pair.provider && row.workspaceId === pair.workspaceId;
      }
      if (key === "bot") return true;
      return (row as Record<string, unknown>)[key] === value;
    });
  const prisma = {
    bot: { findFirst: vi.fn(async () => ({ id: "bot-a" })) },
    spaceMember: { findFirst: vi.fn(async () => ({ id: "member-a" })) },
    messagingInstallation: {
      findUnique: vi.fn(
        async ({ where }: { where: Record<string, unknown> }) =>
          rows.find((row) => matches(row, where)) ?? null,
      ),
      findFirst: vi.fn(
        async ({ where }: { where: Record<string, unknown> }) =>
          rows.find((row) => matches(row, where)) ?? null,
      ),
      findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> } = {}) =>
        rows
          .filter((row) => matches(row, where))
          .sort(
            (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
          ),
      ),
      create: vi.fn(
        async ({
          data,
        }: {
          data: Omit<Row, "createdAt" | "pollCursor"> & { pollCursor?: string };
        }) => {
          const row = { pollCursor: null, ...data, createdAt: new Date(1_000 + tick++) };
          rows.push(row);
          return row;
        },
      ),
      updateMany: vi.fn(
        async ({ where, data }: { where: Record<string, unknown>; data: object }) => {
          const found = rows.filter((row) => matches(row, where));
          for (const row of found) Object.assign(row, data);
          return { count: found.length };
        },
      ),
      deleteMany: vi.fn(async ({ where }: { where: Record<string, unknown> }) => {
        const doomed = rows.filter((row) => matches(row, where));
        for (const row of doomed) rows.splice(rows.indexOf(row), 1);
        return { count: doomed.length };
      }),
    },
    messagingIdentity: {
      deleteMany: vi.fn(async () => ({ count: identities.length })),
    },
    messagingLinkCode: {
      deleteMany: vi.fn(async ({ where }: { where: { botId: string } }) => {
        const before = linkCodes.length;
        for (let index = linkCodes.length - 1; index >= 0; index--)
          if (linkCodes[index]!.botId === where.botId) linkCodes.splice(index, 1);
        return { count: before - linkCodes.length };
      }),
    },
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  let sealedCount = 0;
  const secrets = {
    put: vi.fn(async () => ({ ciphertext: `sealed-${++sealedCount}` })),
    load: vi.fn(async () => "plain-key"),
    delete: vi.fn(async () => undefined),
  } as unknown as SecretStore;
  const store = (name: string) =>
    new MessagingInstallations(prisma as unknown as PrismaClient, secrets, {
      provider: name,
      verifyCredential: async (input: { workspaceId: string }) => ({
        workspaceId: input.workspaceId,
        workspaceName: name,
        credential: `credential-${input.workspaceId}`,
      }),
    } as unknown as MessagingInstallProvider);
  return { rows, linkCodes, prisma, store };
}

const connectInput = (workspaceId: string) => ({ workspaceId, token: "token" });

it("removes only its own provider's installation, whoever shares the table", async () => {
  const f = shared();
  const whatsapp = f.store("whatsapp-agent");
  const discord = f.store("discord");
  const onWhatsApp = vi.fn();
  whatsapp.onChange(onWhatsApp);
  const wa = await whatsapp.connect(actor, "bot-a", connectInput("wa-1"));
  const dc = await discord.connect(actor, "bot-b", connectInput("app-1"));
  onWhatsApp.mockClear();

  // Another provider's store, asked for the WhatsApp row, leaves it and tells nobody.
  await discord.remove(actor, wa.id);
  expect(f.rows.map((row) => row.id).sort()).toEqual([wa.id, dc.id].sort());
  expect(onWhatsApp).not.toHaveBeenCalled();
  await whatsapp.remove(actor, dc.id);
  expect(f.rows).toHaveLength(2);

  await discord.removeForBot({ id: "bot-a", spaceId: actor.spaceId, userId: actor.userId });
  expect(f.rows.map((row) => row.id)).toContain(wa.id);
  expect(onWhatsApp).not.toHaveBeenCalled();

  await whatsapp.removeForBot({ id: "bot-a", spaceId: actor.spaceId, userId: actor.userId });
  expect(f.rows.map((row) => row.id)).toEqual([dc.id]);
  expect(onWhatsApp).toHaveBeenCalledWith(wa.id);
});

it("drops the replaced installation before announcing the new one, and only for the same Mico", async () => {
  const f = shared();
  const store = f.store("whatsapp-agent");
  const old = await store.connect(actor, "bot-a", connectInput("wa-old"));
  const events: string[] = [];
  store.onChange((id) =>
    events.push(`${id}:${f.rows.some((row) => row.id === id) ? "present" : "gone"}`),
  );
  const next = await store.connect(actor, "bot-a", connectInput("wa-new"), { replaceId: old.id });
  expect(f.rows.map((row) => row.id)).toEqual([next.id]);
  // The old row is already gone when listeners hear of it, and the new one is announced last.
  expect(events).toEqual([`${old.id}:gone`, `${next.id}:present`]);

  // A different Mico's agent is not a replaceable one: the new row is rolled back.
  const other = await store.connect(actor, "bot-b", connectInput("wa-other"));
  events.length = 0;
  await expect(
    store.connect(actor, "bot-a", connectInput("wa-third"), { replaceId: other.id }),
  ).rejects.toMatchObject({ reason: "replaced" });
  expect(f.rows.map((row) => row.workspaceId).sort()).toEqual(["wa-new", "wa-other"]);
  expect(events.filter((event) => event.endsWith(":present"))).toEqual([]);
});

it("rolls the new installation back when the replaced one cannot be removed", async () => {
  const f = shared();
  const store = f.store("whatsapp-agent");
  const old = await store.connect(actor, "bot-a", connectInput("wa-old"));
  const real = f.prisma.messagingInstallation.deleteMany.getMockImplementation()!;
  f.prisma.messagingInstallation.deleteMany.mockImplementationOnce(async () => {
    throw new Error("database unavailable");
  });
  const heard: string[] = [];
  store.onChange((id) => heard.push(`${f.rows.some((row) => row.id === id) ? "present" : "gone"}`));
  await expect(
    store.connect(actor, "bot-a", connectInput("wa-new"), { replaceId: old.id }),
  ).rejects.toThrow("database unavailable");
  expect(f.rows.map((row) => row.id)).toEqual([old.id]);
  f.prisma.messagingInstallation.deleteMany.mockImplementation(real);
  // The connection that did not happen is never announced as present.
  expect(heard).not.toContain("present");
});

it("rolls a connection back when the Mico or the person is already over the limit", async () => {
  const f = shared();
  const store = f.store("whatsapp-agent");
  const limits = { maxPerBot: 1, maxPerUser: 2 };
  const first = await store.connect(actor, "bot-a", connectInput("wa-1"), limits);
  // Two connections for one Mico raced past the route's pre-check: the later row is refused.
  await expect(store.connect(actor, "bot-a", connectInput("wa-2"), limits)).rejects.toMatchObject({
    reason: "bot",
  });
  expect(f.rows.map((row) => row.id)).toEqual([first.id]);

  await store.connect(actor, "bot-b", connectInput("wa-3"), limits);
  await expect(store.connect(actor, "bot-c", connectInput("wa-4"), limits)).rejects.toMatchObject({
    reason: "user",
  });
  expect(f.rows.map((row) => row.workspaceId).sort()).toEqual(["wa-1", "wa-3"]);
});

it("does not count the same agent connected again against the limits", async () => {
  const f = shared();
  const store = f.store("whatsapp-agent");
  const limits = { maxPerBot: 1, maxPerUser: 1 };
  const first = await store.connect(actor, "bot-a", connectInput("wa-1"), limits);
  const again = await store.connect(actor, "bot-a", connectInput("wa-1"), limits);
  expect(again.id).toBe(first.id);
});

it("deletes the Mico's pending link codes when asked", async () => {
  const f = shared();
  const store = f.store("whatsapp-agent");
  f.linkCodes.push({ botId: "bot-a" }, { botId: "bot-b" });
  await store.connect(actor, "bot-a", connectInput("wa-1"), { clearLinkCodes: true });
  expect(f.linkCodes).toEqual([{ botId: "bot-b" }]);
});

it("exposes a digest of the sealed credential, never the plaintext one", async () => {
  const f = shared();
  const store = f.store("whatsapp-agent");
  const connected = await store.connect(actor, "bot-a", connectInput("wa-1"));
  const loaded = await store.getById(connected.id);
  const [target] = await store.sealedTargets();
  expect(loaded?.sealedDigest).toBe(target?.sealedDigest);
  expect(loaded?.sealedDigest).not.toBe(credentialDigest(loaded!.credential));
});
