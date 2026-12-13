import { createHash } from "node:crypto";
import { ORPCError } from "@orpc/server";
import type { Actor } from "@mycellios/contracts";
import { MODEL_REQUIRED_SEND_ERROR } from "@mycellios/core";
import { runAsTenant } from "@mycellios/db";
import { pickXAgent, X_AGENT_SPAWN_PREFIX } from "../../../../contracts/browser-x.js";
import { BrowserXReceiveError, type BrowserXRelayDeps } from "./browser-x-relay.js";
import { modelSetup } from "./routes/shared.js";
import type { RouterDeps } from "./router.js";
import { startTaskConversation } from "./task-conversation.js";

/**
 * The retry key of one extension message. The task inbox keeps one conversation per (Space, person,
 * nonce), so the same client message id always finds the conversation its first receipt created.
 */
export function xClientNonce(clientMessageId: string): string {
  const bytes = createHash("sha256").update(`browser-x:${clientMessageId.toLowerCase()}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Whether a failure says the person's setup, not the server, is the reason. */
function failureCode(error: unknown): string {
  if (error instanceof ORPCError) {
    if (error.message === MODEL_REQUIRED_SEND_ERROR) return "model_required";
    if (error.code === "NOT_FOUND" || error.code === "FORBIDDEN") return "no_x_agent";
  }
  return "failed";
}

/** The two operations the relay needs, over the same task conversations the Tasks screen shows. */
export function createBrowserXAgent(deps: RouterDeps): Pick<BrowserXRelayDeps, "findXAgent" | "receive"> {
  return {
    findXAgent: (actor: Actor) =>
      runAsTenant(actor, async () => {
        // Only the caller's own Micos: another member's X Mico is never visible here, whoever owns the Space.
        const found = pickXAgent(
          await deps.prisma.bot.findMany({
            where: {
              spaceId: actor.spaceId,
              userId: actor.userId,
              archivedAt: null,
              spawnKey: { startsWith: X_AGENT_SPAWN_PREFIX },
            },
            select: { id: true, createdAt: true, archivedAt: true, spawnKey: true, agentEngine: true },
          }),
        );
        if (!found) return null;
        // The same rule as sending: a Mico on the built-in engine needs a main model.
        const builtIn = !found.agentEngine || found.agentEngine === "pi";
        return { id: found.id, needsModel: builtIn && (await modelSetup(deps, actor)).needsModel };
      }),
    receive: (actor, input) =>
      runAsTenant(actor, async () => {
        const clientNonce = xClientNonce(input.clientMessageId);
        const known = async () =>
          (
            await deps.prisma.$queryRaw<Array<{ botId: string }>>`SELECT "botId" FROM task_inbox WHERE "spaceId"=${actor.spaceId} AND "userId"=${actor.userId} AND "clientNonce"=${clientNonce}`
          )[0];
        const prior = await known().catch(() => undefined);
        try {
          await startTaskConversation(deps, actor, { botId: input.botId, text: input.text, clientNonce });
          return { duplicate: prior?.botId === input.botId };
        } catch (error) {
          const code = failureCode(error);
          // A refused send leaves only the empty conversation: the reply itself never arrived.
          const reached = code !== "model_required" && Boolean(await known().catch(() => undefined));
          throw new BrowserXReceiveError(code, reached);
        }
      }),
  };
}
