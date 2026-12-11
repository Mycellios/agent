import {
  MessagingConnectRefused,
  WhatsAppAgentCredentialError,
  whatsappAgentWorkspaceId,
} from "@mycellios/adapters";
import type { Actor } from "@mycellios/contracts";
import { ORPCError } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "./router.js";
import { whatsappAgentConnections } from "./whatsapp-agent-connections.js";

const actor: Actor = {
  spaceId: "space-1",
  userId: "user-1",
  email: "user@mycellios.test",
  isDeploymentOwner: false,
};
const KEY = "agent-api-key-0000000001";
const OTHER_KEY = "agent-api-key-0000000002";

type Row = { id: string; botId: string; workspaceId: string; userId?: string; spaceId?: string };

function fixture(
  options: {
    installations?: Row[];
    identities?: Array<{ installationId: string | null; botId: string }>;
    connect?: () => Promise<unknown>;
    state?: "connecting" | "connected" | "limited" | "refused";
    store?: boolean;
  } = {},
) {
  const installations = options.installations ?? [];
  const identities = options.identities ?? [];
  const prisma = {
    messagingIdentity: {
      findUnique: vi.fn(
        async ({ where }: { where: { botId: string } }) =>
          identities.find((identity) => identity.botId === where.botId) ?? null,
      ),
      findMany: vi.fn(async ({ where }: { where: { installationId: { in: string[] } } }) =>
        identities.filter((identity) => where.installationId.in.includes(identity.installationId!)),
      ),
    },
    messagingInstallation: {
      findFirst: vi.fn(
        async ({
          where,
        }: {
          where: { id?: string; botId?: string; userId?: string; spaceId?: string };
        }) =>
          installations.find(
            (row) =>
              (where.id === undefined || row.id === where.id) &&
              (where.botId === undefined || row.botId === where.botId) &&
              (where.userId === undefined || (row.userId ?? "user-1") === where.userId) &&
              (where.spaceId === undefined || (row.spaceId ?? "space-1") === where.spaceId),
          ) ?? null,
      ),
      findMany: vi.fn(async ({ where }: { where: { userId: string } }) =>
        installations.filter((row) => (row.userId ?? "user-1") === where.userId),
      ),
    },
  };
  const store = {
    list: vi.fn(async () => installations.map((row) => ({ ...row, provider: "whatsapp-agent" }))),
    connect: vi.fn(
      options.connect ?? (async (_actor: Actor, botId: string) => ({ id: "inst-new", botId })),
    ),
    remove: vi.fn(async () => undefined),
  };
  const state = vi.fn(() => options.state ?? "connected");
  const deps = {
    prisma,
    whatsappAgentInstallations: options.store === false ? undefined : store,
    whatsappAgentPollers: { state, refresh: vi.fn() },
  } as unknown as Pick<
    RouterDeps,
    "prisma" | "whatsappAgentInstallations" | "whatsappAgentPollers"
  >;
  return { connections: whatsappAgentConnections(deps), prisma, store, state };
}

const refusal = async (promise: Promise<unknown>) => {
  const error = (await promise.catch((reason: unknown) => reason)) as ORPCError<string, unknown>;
  expect(error).toBeInstanceOf(ORPCError);
  return error;
};

describe("whatsappAgentConnections.list", () => {
  it("is unavailable without the operator opt-in", async () => {
    const { connections } = fixture({ store: false });
    expect(await connections.list(actor)).toEqual({ available: false, limit: 5, agents: [] });
  });

  it("lists agents with their link and polling state, never a key", async () => {
    const { connections } = fixture({
      installations: [
        { id: "inst-1", botId: "bot-1", workspaceId: "wa-1" },
        { id: "inst-2", botId: "bot-2", workspaceId: "wa-2" },
      ],
      identities: [{ installationId: "inst-1", botId: "bot-1" }],
      state: "limited",
    });
    expect(await connections.list(actor)).toEqual({
      available: true,
      limit: 5,
      agents: [
        { id: "inst-1", botId: "bot-1", linked: true, state: "limited" },
        { id: "inst-2", botId: "bot-2", linked: false, state: "limited" },
      ],
    });
  });
});

describe("whatsappAgentConnections.connect", () => {
  it("hands the key to the store under its derived workspace id and returns the agent", async () => {
    const { connections, store } = fixture();
    const agent = await connections.connect(actor, { botId: "bot-1", apiKey: KEY });
    expect(store.connect).toHaveBeenCalledWith(
      actor,
      "bot-1",
      { workspaceId: whatsappAgentWorkspaceId(KEY), token: KEY },
      // The store re-checks both limits once its row exists and clears the Mico's link codes.
      { maxPerBot: 1, maxPerUser: 5, clearLinkCodes: true },
    );
    expect(agent).toEqual({ id: "inst-new", botId: "bot-1", linked: false, state: "connected" });
    expect(JSON.stringify(agent)).not.toContain(KEY);
  });

  it("refuses a Mico that is already linked to another chat app", async () => {
    const { connections, store } = fixture({
      identities: [{ installationId: null, botId: "bot-1" }],
    });
    const error = await refusal(connections.connect(actor, { botId: "bot-1", apiKey: KEY }));
    expect(error.code).toBe("BAD_REQUEST");
    expect(error.message).toContain("already linked to a chat app");
    expect(store.connect).not.toHaveBeenCalled();
  });

  it("refuses a Mico that already has a WhatsApp agent, unless it is the same agent again", async () => {
    const existing = {
      id: "inst-1",
      botId: "bot-1",
      workspaceId: whatsappAgentWorkspaceId(OTHER_KEY),
    };
    const { connections, store } = fixture({ installations: [existing] });
    const error = await refusal(connections.connect(actor, { botId: "bot-1", apiKey: KEY }));
    expect(error.message).toContain("already has a WhatsApp agent");
    expect(store.connect).not.toHaveBeenCalled();
    // Pasting the key it already has (even while linked) is a reconnect.
    const again = fixture({
      installations: [existing],
      identities: [{ installationId: "inst-1", botId: "bot-1" }],
    });
    await again.connections.connect(actor, { botId: "bot-1", apiKey: OTHER_KEY });
    expect(again.store.connect).toHaveBeenCalledOnce();
    expect(again.store.remove).not.toHaveBeenCalled();
  });

  it("allows five agents across Spaces and refuses the sixth", async () => {
    const rows = (count: number): Row[] =>
      Array.from({ length: count }, (_, index) => ({
        id: `inst-${index}`,
        botId: `bot-${index + 10}`,
        workspaceId: `wa-${index}`,
        spaceId: index % 2 ? "space-2" : "space-1",
      }));
    const four = fixture({ installations: rows(4) });
    await four.connections.connect(actor, { botId: "bot-1", apiKey: KEY });
    expect(four.store.connect).toHaveBeenCalledOnce();

    const five = fixture({ installations: rows(5) });
    const error = await refusal(five.connections.connect(actor, { botId: "bot-1", apiKey: KEY }));
    expect(error.message).toBe("You can connect up to 5 WhatsApp agents.");
    expect(five.store.connect).not.toHaveBeenCalled();
  });

  it("does not count another account's agents", async () => {
    const others: Row[] = Array.from({ length: 5 }, (_, index) => ({
      id: `inst-${index}`,
      botId: `bot-${index + 10}`,
      workspaceId: `wa-${index}`,
      userId: "user-2",
    }));
    const { connections, store } = fixture({ installations: others });
    await connections.connect(actor, { botId: "bot-1", apiKey: KEY });
    expect(store.connect).toHaveBeenCalledOnce();
  });

  it("lets the store replace the old agent, once its row exists and only for this Mico", async () => {
    const old: Row = {
      id: "inst-old",
      botId: "bot-1",
      workspaceId: whatsappAgentWorkspaceId(OTHER_KEY),
    };
    const { connections, store } = fixture({
      installations: [old],
      identities: [{ installationId: "inst-old", botId: "bot-1" }],
    });
    const agent = await connections.connect(actor, {
      botId: "bot-1",
      apiKey: KEY,
      replaceId: "inst-old",
    });
    expect(agent.id).toBe("inst-new");
    expect(store.connect).toHaveBeenCalledWith(
      actor,
      "bot-1",
      expect.anything(),
      expect.objectContaining({ replaceId: "inst-old" }),
    );
    // Removal is the store's step now, so the route never drops the old agent on its own.
    expect(store.remove).not.toHaveBeenCalled();
  });

  it("will not replace an agent of another Mico", async () => {
    const { connections, store } = fixture({
      installations: [{ id: "inst-other", botId: "bot-9", workspaceId: "wa-other" }],
    });
    const error = await refusal(
      connections.connect(actor, { botId: "bot-1", apiKey: KEY, replaceId: "inst-other" }),
    );
    expect(error.code).toBe("NOT_FOUND");
    expect(store.connect).not.toHaveBeenCalled();
  });

  it("explains a limit the store found after its row was in place", async () => {
    const refused = (reason: "bot" | "user" | "replaced") =>
      fixture({
        connect: async () => {
          throw new MessagingConnectRefused(reason);
        },
      }).connections.connect(actor, { botId: "bot-1", apiKey: KEY });
    expect(await refusal(refused("bot"))).toMatchObject({
      code: "BAD_REQUEST",
      message: "That Mico already has a WhatsApp agent. Remove it first.",
    });
    expect(await refusal(refused("user"))).toMatchObject({
      code: "BAD_REQUEST",
      message: "You can connect up to 5 WhatsApp agents.",
    });
    expect((await refusal(refused("replaced"))).code).toBe("NOT_FOUND");
  });

  it("keeps the old agent when the new key is not accepted", async () => {
    const old: Row = { id: "inst-old", botId: "bot-1", workspaceId: "wa-old" };
    const { connections, store } = fixture({
      installations: [old],
      connect: async () => {
        throw new WhatsAppAgentCredentialError("WhatsApp did not accept this API key");
      },
    });
    const error = await refusal(
      connections.connect(actor, { botId: "bot-1", apiKey: KEY, replaceId: "inst-old" }),
    );
    expect(error).toMatchObject({
      code: "BAD_REQUEST",
      message: "WhatsApp did not accept this API key",
    });
    expect(store.remove).not.toHaveBeenCalled();
  });

  it("does not remove the agent it just reconnected", async () => {
    const same: Row = { id: "inst-1", botId: "bot-1", workspaceId: whatsappAgentWorkspaceId(KEY) };
    const { connections, store } = fixture({
      installations: [same],
      connect: async () => ({ id: "inst-1", botId: "bot-1" }),
    });
    await connections.connect(actor, { botId: "bot-1", apiKey: KEY, replaceId: "inst-1" });
    expect(store.remove).not.toHaveBeenCalled();
  });

  it("answers not found for a replaceId that is not the caller's agent", async () => {
    const { connections, store } = fixture({
      installations: [{ id: "inst-x", botId: "bot-9", workspaceId: "wa-x", userId: "user-2" }],
    });
    const error = await refusal(
      connections.connect(actor, { botId: "bot-1", apiKey: KEY, replaceId: "inst-x" }),
    );
    expect(error.code).toBe("NOT_FOUND");
    expect(store.connect).not.toHaveBeenCalled();
  });

  it("maps store failures to owner-readable errors", async () => {
    const failing = (message: string) =>
      fixture({
        connect: async () => {
          throw new Error(message);
        },
      }).connections.connect(actor, { botId: "bot-1", apiKey: KEY });
    expect((await refusal(failing("Bot not found"))).code).toBe("NOT_FOUND");
    const taken = await refusal(failing("Workspace is already connected"));
    expect(taken).toMatchObject({
      code: "BAD_REQUEST",
      message: "This WhatsApp agent is already connected to another Mico.",
    });
    // Anything else is a server error and must not be dressed up as one the owner can fix.
    await expect(failing("db exploded")).rejects.toThrow("db exploded");
  });

  it("is unavailable without the operator opt-in", async () => {
    const { connections } = fixture({ store: false });
    expect((await refusal(connections.connect(actor, { botId: "bot-1", apiKey: KEY }))).code).toBe(
      "BAD_REQUEST",
    );
    expect((await refusal(connections.remove(actor, "inst-1"))).code).toBe("BAD_REQUEST");
  });
});

describe("whatsappAgentConnections.remove", () => {
  it("removes through the owner-scoped store", async () => {
    const { connections, store } = fixture();
    await connections.remove(actor, "inst-1");
    expect(store.remove).toHaveBeenCalledWith(actor, "inst-1");
  });
});
