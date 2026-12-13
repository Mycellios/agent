import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import type { Actor } from "@mycellios/contracts";
import { DEVICE_MODEL_PROVIDER_ID, pairedAntseedModelId } from "@mycellios/contracts";
import { z } from "zod";
import { DesktopRelayError } from "../../../packages/adapters/src/desktop-relay.js";
import type { RouterDeps } from "./router.js";

const catalogSchema = z.array(z.object({
  id: z.string().regex(/^[^\x00-\x1f\x7f]{1,256}$/),
  reasoning: z.boolean().optional(),
  supportsImages: z.boolean().optional(),
  contextWindow: z.number().int().positive().max(4_000_000).optional(),
  maxTokens: z.number().int().positive().max(1_000_000).optional(),
})).min(1).max(512);
const replySchema = z.union([
  z.object({ catalog: catalogSchema }),
  z.object({ error: z.enum(["key_rejected", "gateway_unavailable"]) }),
]);

export async function listPairedAntseedModels(prisma: RouterDeps["prisma"], actor: Actor) {
  const rows = await prisma.pairedAntseedConnection.findMany({
    where: { userId: actor.userId, spaceId: actor.spaceId },
    orderBy: { createdAt: "asc" },
    take: 8,
  });
  return rows.flatMap(row => {
    const catalog = catalogSchema.safeParse(row.catalog);
    return catalog.success ? catalog.data.map((model, index) => ({
      provider: DEVICE_MODEL_PROVIDER_ID,
      providerName: "AntSeed Desktop",
      id: pairedAntseedModelId(row.id, index),
      label: model.id,
      billing: "AntSeed",
      contextWindow: model.contextWindow,
      images: model.supportsImages,
    })) : [];
  });
}

export async function listPairedAntseedConnections(prisma: RouterDeps["prisma"], actor: Actor) {
  const rows = await prisma.pairedAntseedConnection.findMany({
    where: { userId: actor.userId, spaceId: actor.spaceId },
    orderBy: { createdAt: "asc" },
    take: 8,
  });
  return rows.flatMap(row => {
    const catalog = catalogSchema.safeParse(row.catalog);
    return catalog.success ? [{ id: row.id, deviceKey: row.deviceKey, modelIds: catalog.data.map(model => model.id) }] : [];
  });
}

async function requirePairedAntseedOwner(prisma: RouterDeps["prisma"], { userId, spaceId }: Actor) {
  const membership = await prisma.spaceMember.findUnique({
    where: { spaceId_userId: { spaceId, userId } },
    select: { role: true },
  });
  if (membership?.role !== "owner") throw new ORPCError("FORBIDDEN");
}

export async function removePairedAntseed(
  deps: Pick<RouterDeps, "pairedAntseedRequest" | "prisma">,
  actor: Actor,
  id: string,
  signal = AbortSignal.timeout(35_000),
) {
  const request = deps.pairedAntseedRequest;
  if (!request) throw new ORPCError("SERVICE_UNAVAILABLE");
  await requirePairedAntseedOwner(deps.prisma, actor);
  const where = { id, userId: actor.userId, spaceId: actor.spaceId };
  const connection = await deps.prisma.pairedAntseedConnection.findFirst({ where });
  if (!connection) throw new ORPCError("NOT_FOUND");
  let reply: unknown;
  try {
    reply = await request(actor, connection.deviceKey, { action: "remove", reference: id }, signal);
  } catch (error) {
    if (error instanceof DesktopRelayError)
      throw new ORPCError("SERVICE_UNAVAILABLE", { message: error.message });
    throw error;
  }
  if (!z.object({ removed: z.literal(true) }).safeParse(reply).success)
    throw new ORPCError("SERVICE_UNAVAILABLE", { message: "The selected Desktop could not remove the key." });
  await deps.prisma.pairedAntseedConnection.deleteMany({ where });
  return { removed: true as const };
}

export async function connectPairedAntseed(
  deps: Pick<RouterDeps, "pairedAntseedRequest" | "prisma">,
  actor: Actor,
  input: { deviceKey: string; apiKey: string; replaceConnectionId?: string },
  signal = AbortSignal.timeout(35_000),
) {
  const request = deps.pairedAntseedRequest;
  if (!request) throw new ORPCError("SERVICE_UNAVAILABLE");
  const { userId, spaceId } = actor;
  const { deviceKey } = input;
  await requirePairedAntseedOwner(deps.prisma, actor);
  const where = { spaceId_userId_deviceKey: { spaceId, userId, deviceKey } };
  const existing = await deps.prisma.pairedAntseedConnection.findUnique({ where, select: { id: true } });
  if (existing?.id !== input.replaceConnectionId)
    throw new ORPCError("CONFLICT", { message: "The connection changed. Refresh it before continuing." });
  const id = randomUUID();
  let raw: unknown;
  try {
    raw = await request(actor, deviceKey, { action: "connect", reference: id, apiKey: input.apiKey }, signal);
  } catch (error) {
    if (error instanceof DesktopRelayError)
      throw new ORPCError("SERVICE_UNAVAILABLE", { message: error.message });
    throw error;
  }
  const reply = replySchema.safeParse(raw);
  if (reply.success && "error" in reply.data && reply.data.error === "key_rejected")
    throw new ORPCError("BAD_REQUEST", { message: "AntSeed rejected the gateway key." });
  if (!reply.success || !("catalog" in reply.data))
    throw new ORPCError("SERVICE_UNAVAILABLE", { message: "Could not read the AntSeed catalog on the selected computer." });
  const { catalog } = reply.data;
  try {
    if (existing) {
      const updated = await deps.prisma.pairedAntseedConnection.updateMany({
        where: { id: existing.id, spaceId, userId, deviceKey }, data: { id, catalog },
      });
      if (updated.count !== 1) throw new ORPCError("CONFLICT");
    } else {
      await deps.prisma.pairedAntseedConnection.create({ data: { id, spaceId, userId, deviceKey, catalog } });
    }
  } catch (error) {
    await request(actor, deviceKey, { action: "remove", reference: id }, AbortSignal.timeout(5_000)).catch(() => undefined);
    throw error;
  }
  if (existing)
    await request(actor, deviceKey, { action: "remove", reference: existing.id }, AbortSignal.timeout(5_000)).catch(() => undefined);
  return { id, modelIds: catalog.map(model => model.id) };
}
