import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import {
  type Actor,
  HOSTED_WEB_DATA_LIMITS,
  type HostedWebCapability,
  type HostedWebRole,
  hostedWebRoleAtLeast,
} from "@mycellios/contracts";
import {
  type HostedWebAccess,
  type HostedWebAccessSite,
  type PrismaClient,
  resolveHostedWebAccess,
  runAsSystem,
  runAsTenant,
} from "@mycellios/db";
import { bundleCapabilities } from "./bundle.js";

export type AppTarget = { id: string; preview: boolean };
type Target = AppTarget;
const DENIED: Record<HostedWebCapability, string> = {
  downloads: "Esta app no tiene permiso para descargar archivos.",
  storage: "Esta app no tiene permiso para guardar datos.",
  files: "Esta app no tiene permiso para guardar archivos.",
  user: "Esta app no tiene permiso para saber quién la usa.",
  db: "Esta app no tiene permiso para guardar datos compartidos.",
  connectors: "Esta app no tiene permiso para usar tus conexiones.",
  model: "Esta app no tiene permiso para usar el modelo.",
  self: "Esta app no puede guardar una nueva versión de sí misma.",
  room: "Esta app no tiene sala.",
  assets: "Esta app no tiene permiso para alojar imágenes.",
  video: "Esta app no tiene permiso para grabar vídeos.",
};

/**
 * The viewer may open this app at `minimum` or above, read again on every call: the published
 * revision for visitors (visibility and role), the saved draft only for its owner and editors
 * (owner preview, separate namespace). Unknown or hidden apps are NOT_FOUND alike.
 */
export async function requireAppAccess(
  db: PrismaClient,
  actor: Actor,
  target: AppTarget,
  minimum: HostedWebRole = "view",
): Promise<{ site: HostedWebAccessSite; access: HostedWebAccess }> {
  const resolved = await resolveHostedWebAccess(db, actor, target.id);
  const access = resolved?.access;
  if (!resolved || !access) throw new ORPCError("NOT_FOUND");
  if (target.preview ? !hostedWebRoleAtLeast(access.role, "edit") : !resolved.site.liveRevisionId)
    throw new ORPCError("NOT_FOUND");
  if (!hostedWebRoleAtLeast(access.role, minimum)) throw new ORPCError("FORBIDDEN");
  return { site: resolved.site, access };
}

/**
 * The grant comes from the exact published revision (visitors) or the saved draft (owner and
 * editor previews); never from the request. The viewer must still be allowed to open the app.
 * Call inside runAsTenant.
 */
export async function requireAppCapability(
  db: PrismaClient,
  actor: Actor,
  target: AppTarget,
  capability: HostedWebCapability,
  minimum: HostedWebRole = "view",
) {
  const allowed = await requireAppAccess(db, actor, target, minimum);
  const frozen = await runAsSystem(
    "hosted web data: read the capabilities of the exact draft or published revision",
    async () => {
      if (target.preview) {
        const row = await db.hostedWeb.findFirst({
          where: { id: target.id },
          select: { draftBundle: true },
        });
        return row ? { bundle: row.draftBundle as unknown } : null;

      }
      const [row] = await db.$queryRaw<Array<{ bundle: unknown }>>`
        SELECT r.bundle FROM hosted_webs w
        JOIN hosted_web_revisions r ON r.id=COALESCE(w."publishedRevisionId",w."sharedRevisionId") AND r."siteId"=w.id
        WHERE w.id=${target.id} LIMIT 1`;
      return row ? { bundle: row.bundle } : null;
    },
  );
  if (!frozen) throw new ORPCError("NOT_FOUND");
  if (!bundleCapabilities(frozen.bundle).includes(capability))
    throw new ORPCError("FORBIDDEN", { message: DENIED[capability] });
  // The frozen bundle, for grants that carry settings (`db` rules, `connectors`).
  return { ...allowed, bundle: frozen.bundle };
}
/**
 * `_mycellios/` keys belong to the host (for example the `video` capability's purchase records):
 * a page's own `storage` can neither read, write, delete nor list them.
 */
export const HOSTED_WEB_RESERVED_DATA_PREFIX = "_mycellios/";
const reserved = (key: string) => key.startsWith(HOSTED_WEB_RESERVED_DATA_PREFIX);
/** Host rows never count against the page's own quota. */
const ownKeys = { NOT: { key: { startsWith: HOSTED_WEB_RESERVED_DATA_PREFIX } } };
const refuseReserved = (key: string) => {
  if (reserved(key)) throw new ORPCError("BAD_REQUEST", { message: "Esa clave está reservada." });
};
/** Stored as `{ v }` so arrays, null and primitives seal as one encrypted value. */
type Stored = { v: unknown };

/**
 * Per-user data for Hifa Store apps. Rows belong to the caller (user + Space), never
 * to the app owner, and exist only while the app grants `storage`: the published
 * revision for visitors, the owner's draft for private previews.
 */
export function hostedWebDataService(db: PrismaClient) {
  const scope = (actor: Actor, target: Target) => ({
    siteId: target.id,
    userId: actor.userId,
    spaceId: actor.spaceId,
    preview: target.preview,
  });
  // Same membership fence as the app service, then RLS on every statement.
  const scoped = async <T>(actor: Actor, target: Target, fn: () => Promise<T>) =>
    runAsTenant(actor, async () => {
      const member = await db.spaceMember.findUnique({
        where: { spaceId_userId: { spaceId: actor.spaceId, userId: actor.userId } },
      });
      if (!member) throw new ORPCError("FORBIDDEN");
      await requireAppCapability(db, actor, target, "storage");
      return fn();
    });
  const usage = async (actor: Actor, target: Target) => {
    const total = await db.hostedWebData.aggregate({
      where: { ...scope(actor, target), ...ownKeys },
      _count: { _all: true },
      _sum: { bytes: true },
    });
    return { keys: total._count._all, bytes: total._sum.bytes ?? 0 };
  };
  return {
    get: async (actor: Actor, target: Target & { key: string }) => {
      refuseReserved(target.key);
      return scoped(actor, target, async () => {
        const row = await db.hostedWebData.findFirst({
          where: { ...scope(actor, target), key: target.key },
          select: { id: true, userId: true, spaceId: true, value: true },
        });
        return row
          ? { found: true, value: ((row.value as Stored | null)?.v ?? null) as never }
          : { found: false, value: null };
      });
    },
    set: async (actor: Actor, target: Target & { key: string; value: unknown }) => {
      refuseReserved(target.key);
      const bytes = Buffer.byteLength(JSON.stringify(target.value), "utf8");
      if (bytes > HOSTED_WEB_DATA_LIMITS.valueBytes)
        throw new ORPCError("BAD_REQUEST", { message: "El valor supera 1 MB." });
      return scoped(actor, target, () =>
        db.$transaction(async (tx) => {
          // Serialize this user's writes to one app so quota checks cannot race.
          await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`web-data:${target.id}:${actor.spaceId}:${actor.userId}`}, 0))::text`;
          const where = scope(actor, target);
          const previous = await tx.hostedWebData.findFirst({
            where: { ...where, key: target.key },
            select: { bytes: true },
          });
          const total = await tx.hostedWebData.aggregate({
            where: { ...where, ...ownKeys },
            _count: { _all: true },
            _sum: { bytes: true },
          });
          const keys = total._count._all + (previous ? 0 : 1);
          const used = (total._sum.bytes ?? 0) - (previous?.bytes ?? 0) + bytes;
          if (keys > HOSTED_WEB_DATA_LIMITS.keys)
            throw new ORPCError("BAD_REQUEST", {
              message: "Esta app ya guarda el máximo de 1.000 elementos.",
            });
          if (used > HOSTED_WEB_DATA_LIMITS.totalBytes)
            throw new ORPCError("BAD_REQUEST", { message: "Esta app ya usa sus 5 MB de datos." });
          // Replace instead of update: each sealed value gets a fresh row id and AAD.
          await tx.hostedWebData.deleteMany({ where: { ...where, key: target.key } });
          await tx.hostedWebData.create({
            data: {
              id: randomUUID(),
              ...where,
              key: target.key,
              value: { v: target.value } as never,
              bytes,
            },
          });
          return { keys, bytes: used };
        }),
      );
    },
    delete: async (actor: Actor, target: Target & { key: string }) => {
      refuseReserved(target.key);
      return scoped(actor, target, async () => {
        await db.hostedWebData.deleteMany({ where: { ...scope(actor, target), key: target.key } });
        return usage(actor, target);
      });
    },
    list: (actor: Actor, target: Target & { prefix: string }) =>
      scoped(actor, target, async () => {
        // At most 1,000 small rows: filter in memory so "_" and "%" stay literal.
        const rows = await db.hostedWebData.findMany({
          where: { ...scope(actor, target), ...ownKeys },
          select: { key: true, bytes: true, updatedAt: true },
          orderBy: { key: "asc" },
        });
        return {
          entries: rows
            .filter((row) => !reserved(row.key) && row.key.startsWith(target.prefix))
            .slice(0, HOSTED_WEB_DATA_LIMITS.listPage)
            .map((row) => ({ ...row, updatedAt: row.updatedAt.toISOString() })),
          usage: await usage(actor, target),
        };
      }),
  };
}
