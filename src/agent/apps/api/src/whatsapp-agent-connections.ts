import {
  MessagingConnectRefused,
  WHATSAPP_AGENT_LIMIT,
  WHATSAPP_AGENT_PROVIDER,
  WhatsAppAgentCredentialError,
  whatsappAgentWorkspaceId,
} from "@mycellios/adapters";
import type { Actor, WhatsAppAgent, WhatsAppAgentsStatus } from "@mycellios/contracts";
import { runAsSystem } from "@mycellios/db";
import { ORPCError } from "@orpc/server";
import type { RouterDeps } from "./router.js";

type Deps = Pick<RouterDeps, "prisma" | "whatsappAgentInstallations" | "whatsappAgentPollers">;

/**
 * People's own WhatsApp agents (specs/whatsapp-agent-platform/spec.md): list, connect and remove.
 * The API key goes straight to the sealed store; nothing returned from here carries it. Only
 * reasons the owner can fix are shown; anything else is an ordinary server error.
 */
export function whatsappAgentConnections(deps: Deps) {
  const store = deps.whatsappAgentInstallations;
  const ownerWide = <T>(fn: () => Promise<T>) =>
    runAsSystem("the account's WhatsApp agents and chat links across Spaces", fn);

  async function toAgents(
    installations: Array<{ id: string; botId: string }>,
  ): Promise<WhatsAppAgent[]> {
    if (installations.length === 0) return [];
    const linked = await ownerWide(() =>
      deps.prisma.messagingIdentity.findMany({
        where: { installationId: { in: installations.map((installation) => installation.id) } },
        select: { installationId: true },
      }),
    );
    const linkedIds = new Set(linked.map((identity) => identity.installationId));
    return installations.map((installation) => ({
      id: installation.id,
      botId: installation.botId,
      linked: linkedIds.has(installation.id),
      state: deps.whatsappAgentPollers?.state(installation.id) ?? "connecting",
    }));
  }

  /** The rules a new connection must meet before WhatsApp is asked anything. */
  async function refuseIfBlocked(
    actor: Actor,
    botId: string,
    workspaceId: string,
    replacedId: string | null,
  ): Promise<void> {
    const [identity, sameMico, owned] = await ownerWide(() =>
      Promise.all([
        deps.prisma.messagingIdentity.findUnique({
          where: { botId },
          select: { installationId: true },
        }),
        deps.prisma.messagingInstallation.findFirst({
          where: { botId, provider: WHATSAPP_AGENT_PROVIDER },
          select: { id: true, workspaceId: true },
        }),
        deps.prisma.messagingInstallation.findMany({
          where: { userId: actor.userId, provider: WHATSAPP_AGENT_PROVIDER },
          select: { id: true, workspaceId: true },
        }),
      ]),
    );
    // The same key again is a reconnect of the same agent, not a second one.
    const reconnect = sameMico?.workspaceId === workspaceId;
    if (
      identity &&
      !(replacedId && identity.installationId === replacedId) &&
      !(reconnect && identity.installationId === sameMico?.id)
    )
      throw new ORPCError("BAD_REQUEST", {
        message: "That Mico is already linked to a chat app. Unlink it first.",
      });
    if (sameMico && sameMico.id !== replacedId && !reconnect)
      throw new ORPCError("BAD_REQUEST", {
        message: "That Mico already has a WhatsApp agent. Remove it first.",
      });
    const others = owned.filter(
      (installation) => installation.id !== replacedId && installation.workspaceId !== workspaceId,
    );
    if (others.length >= WHATSAPP_AGENT_LIMIT)
      throw new ORPCError("BAD_REQUEST", {
        message: `You can connect up to ${WHATSAPP_AGENT_LIMIT} WhatsApp agents.`,
      });
  }

  return {
    async list(actor: Actor): Promise<WhatsAppAgentsStatus> {
      if (!store) return { available: false, limit: WHATSAPP_AGENT_LIMIT, agents: [] };
      return {
        available: true,
        limit: WHATSAPP_AGENT_LIMIT,
        agents: await toAgents(await store.list(actor)),
      };
    },

    async connect(
      actor: Actor,
      input: { botId: string; apiKey: string; replaceId?: string | undefined },
    ): Promise<WhatsAppAgent> {
      if (!store) throw new ORPCError("BAD_REQUEST");
      const replaced = input.replaceId
        ? await ownerWide(() =>
            deps.prisma.messagingInstallation.findFirst({
              where: {
                id: input.replaceId,
                provider: WHATSAPP_AGENT_PROVIDER,
                userId: actor.userId,
                spaceId: actor.spaceId,
                // A replacement keeps answering as the same Mico.
                botId: input.botId,
              },
              select: { id: true },
            }),
          )
        : null;
      if (input.replaceId && !replaced) throw new ORPCError("NOT_FOUND");
      const workspaceId = whatsappAgentWorkspaceId(input.apiKey);
      await refuseIfBlocked(actor, input.botId, workspaceId, replaced?.id ?? null);
      let connected: { id: string };
      try {
        // The store drops the replaced agent and re-checks the limits with the new row in place.
        connected = await store.connect(
          actor,
          input.botId,
          { workspaceId, token: input.apiKey },
          {
            ...(replaced ? { replaceId: replaced.id } : {}),
            maxPerBot: 1,
            maxPerUser: WHATSAPP_AGENT_LIMIT,
            clearLinkCodes: true,
          },
        );
      } catch (error) {
        if (error instanceof MessagingConnectRefused) {
          if (error.reason === "replaced") throw new ORPCError("NOT_FOUND");
          throw new ORPCError("BAD_REQUEST", {
            message:
              error.reason === "bot"
                ? "That Mico already has a WhatsApp agent. Remove it first."
                : `You can connect up to ${WHATSAPP_AGENT_LIMIT} WhatsApp agents.`,
          });
        }
        if (error instanceof WhatsAppAgentCredentialError)
          throw new ORPCError("BAD_REQUEST", { message: error.message });
        if (error instanceof Error && error.message === "Bot not found")
          throw new ORPCError("NOT_FOUND");
        if (error instanceof Error && error.message === "Workspace is already connected")
          throw new ORPCError("BAD_REQUEST", {
            message: "This WhatsApp agent is already connected to another Mico.",
          });
        throw error;
      }
      const [agent] = await toAgents([{ id: connected.id, botId: input.botId }]);
      return agent!;
    },

    async remove(actor: Actor, id: string): Promise<void> {
      if (!store) throw new ORPCError("BAD_REQUEST");
      await store.remove(actor, id);
    },
  };
}
