import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import {
  type Actor,
  HOSTED_WEB_ROOM_LIMITS,
  hostedWebRoleAtLeast,
  type HostedWebRoomMessage,
  type HostedWebRoomPoll,
  type HostedWebRoomPost,
  type HostedWebRoomState,
} from "@mycellios/contracts";
import { type PrismaClient, runAsSystem, runAsTenant } from "@mycellios/db";
import { requireAppCapability } from "./data.js";
import { minuteRateLimit } from "./viewer-home.js";

/**
 * `room` (specs/hosted-web-platform/spec.md, phase 7). Presences and short text among the
 * people viewing one app, off unless MYCELLIOS_HOSTED_WEB_ROOM_ENABLED=true. Viewers with
 * `interact` or more post; everyone who can open the app reads and appears as presence.
 * Messages live for an hour and presence expires when its poll stops; no identity is stored,
 * only the role. The API checks the capability and role first and then writes as system for
 * public visitors, whose Space is not the app's.
 */
export function hostedWebRoomEnabled(env: Record<string, string | undefined>): boolean {
  return env.MYCELLIOS_HOSTED_WEB_ROOM_ENABLED === "true";
}

export function hostedWebRoomService(
  db: PrismaClient,
  options: { available: boolean; now?: () => number },
) {
  const now = options.now ?? Date.now;
  const limited = minuteRateLimit(HOSTED_WEB_ROOM_LIMITS.messagesPerMinute, now);
  const target = (id: string) => ({ id, preview: false });
  const moment = (offsetMs: number) => new Date(now() - offsetMs);

  async function admit(actor: Actor, id: string) {
    if (!options.available) throw new ORPCError("FORBIDDEN", { message: "This app has no room." });
    return requireAppCapability(db, actor, target(id), "room");
  }

  /** Presence heartbeat and expiry; messages expire after an hour. */
  async function heartbeat(
    client: PrismaClient,
    siteId: string,
    spaceId: string,
    session: string,
    role: HostedWebRoomMessage["role"],
  ) {
    await client.hostedWebRoomPresence.upsert({
      where: { siteId_session: { siteId, session } },
      create: { siteId, spaceId, session, role, lastSeenAt: moment(0) },
      update: { role, lastSeenAt: moment(0) },
    });
    await client.hostedWebRoomPresence.deleteMany({
      where: { siteId, lastSeenAt: { lt: moment(HOSTED_WEB_ROOM_LIMITS.presentSeconds * 1000) } },
    });
    await client.hostedWebRoomMessage.deleteMany({
      where: { siteId, createdAt: { lt: moment(HOSTED_WEB_ROOM_LIMITS.ttlSeconds * 1000) } },
    });
  }

  return {
    async poll(actor: Actor, input: HostedWebRoomPoll): Promise<HostedWebRoomState> {
      const { site, access } = await admit(actor, input.id);
      const run = <T>(fn: (client: PrismaClient) => Promise<T>) =>
        access.identified
          ? runAsTenant(actor, () => fn(db))
          : runAsSystem("hosted web room: a public visitor reads an app's room", () => fn(db));
      return run(async (client) => {
        await heartbeat(client, site.id, site.spaceId, input.session, access.role);
        const [present, rows] = await Promise.all([
          client.hostedWebRoomPresence.count({
            where: {
              siteId: site.id,
              lastSeenAt: { gte: moment(HOSTED_WEB_ROOM_LIMITS.presentSeconds * 1000) },
            },
          }),
          client.hostedWebRoomMessage.findMany({
            where: {
              siteId: site.id,
              ...(input.after ? { createdAt: { gt: new Date(input.after) } } : {}),
            },
            orderBy: { createdAt: "desc" },
            take: HOSTED_WEB_ROOM_LIMITS.history,
            select: { id: true, role: true, body: true, createdAt: true },
          }),
        ]);
        return {
          present,
          messages: rows.reverse().map((row) => ({
            id: row.id,
            at: row.createdAt.toISOString(),
            role: row.role as HostedWebRoomMessage["role"],
            text: row.body,
          })),
        };
      });
    },

    async post(actor: Actor, input: HostedWebRoomPost): Promise<HostedWebRoomMessage> {
      const { site, access } = await admit(actor, input.id);
      if (!access.identified || !hostedWebRoleAtLeast(access.role, "interact"))
        throw new ORPCError("FORBIDDEN", { message: "People who can interact can write in this room." });
      if (!limited(`${input.id}:${input.session}`) || !limited(`${input.id}:${actor.userId}`))
        throw new ORPCError("TOO_MANY_REQUESTS", {
          message: "Too many messages. Wait a moment.",
        });
      return runAsTenant(actor, async () => {
        await heartbeat(db, site.id, site.spaceId, input.session, access.role);
        const row = await db.hostedWebRoomMessage.create({
          data: {
            id: randomUUID(),
            siteId: site.id,
            spaceId: site.spaceId,
            role: access.role,
            body: input.text,
          },
          select: { id: true, role: true, body: true, createdAt: true },
        });
        return {
          id: row.id,
          at: row.createdAt.toISOString(),
          role: row.role as HostedWebRoomMessage["role"],
          text: row.body,
        };
      });
    },
  };
}
