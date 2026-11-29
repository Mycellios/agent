import { createHash, randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import {
  type Actor,
  HOSTED_WEB_LIMITS,
  HOSTED_WEB_SELF_LIMITS,
  HostedWebBundle,
  type HostedWebSelfFile,
  type HostedWebSelfSave,
} from "@mycellios/contracts";
import { type PrismaClient, runAsTenant } from "@mycellios/db";
import { admitStaticBundle } from "./bundle.js";
import { requireAppCapability } from "./data.js";
import { minuteRateLimit } from "./viewer-home.js";

/**
 * `self` (specs/hosted-web-platform/spec.md, phase 4). A viewer with `interact` or more saves the
 * page it rendered as a new live revision. The grants frozen in the revision are kept: a page may
 * replace its files, never widen its capabilities, db rules or connector allowlist. The bridge
 * supplies the revision it rendered, so a stale page is refused with CONFLICT.
 */
export function hostedWebSelfService(
  db: PrismaClient,
  options: { now?: () => number } = {},
) {
  const limited = minuteRateLimit(HOSTED_WEB_SELF_LIMITS.savesPerMinute, options.now);

  const files = (input: HostedWebSelfFile[]) =>
    input.map((file) => ({
      path: file.path,
      base64:
        file.base64 ?? Buffer.from(file.content ?? "", "utf8").toString("base64"),
    }));

  return {
    async save(actor: Actor, input: HostedWebSelfSave) {
      const target = { id: input.id, preview: false };
      const { site } = await runAsTenant(actor, () =>
        requireAppCapability(db, actor, target, "self", "interact"),
      );
      if (!limited(`${input.id}:${actor.userId}`))
        throw new ORPCError("TOO_MANY_REQUESTS", {
          message: "This app is saving too often. Wait a moment.",
        });
      const owner: Actor = { ...actor, userId: site.userId, spaceId: site.spaceId };
      return runAsTenant(owner, () =>
        db.$transaction(async (tx) => {
          const [locked] = await tx.$queryRaw<
            Array<{
              publishedRevisionId: string | null;
              sharedRevisionId: string | null;
            }>
          >`SELECT "publishedRevisionId", "sharedRevisionId" FROM hosted_webs
            WHERE id=${input.id} AND "userId"=${owner.userId} AND "spaceId"=${owner.spaceId}
            FOR UPDATE`;
          if (!locked) throw new ORPCError("NOT_FOUND");
          const liveId = locked.publishedRevisionId ?? locked.sharedRevisionId;
          if (!liveId)
            throw new ORPCError("NOT_FOUND", {
              message: "This app is not live yet.",
            });
          const live = await tx.hostedWebRevision.findFirst({
            where: { siteId: input.id, id: liveId },
          });
          if (!live) throw new ORPCError("NOT_FOUND");
          if (live.number !== input.baseRevision)
            throw new ORPCError("CONFLICT", {
              message: "The app changed. Reload it and save again.",
            });
          const previousBundle = HostedWebBundle.parse(live.bundle);
          const { bundle, digest: sourceDigest } = admitStaticBundle({
            ...(previousBundle.capabilities
              ? { capabilities: previousBundle.capabilities }
              : {}),
            ...(previousBundle.dbRules ? { dbRules: previousBundle.dbRules } : {}),
            ...(previousBundle.connectors
              ? { connectors: previousBundle.connectors }
              : {}),
            files: files(input.files),
          });
          const digest = createHash("sha256")
            .update(
              JSON.stringify({
                sourceDigest,
                title: live.title,
                summary: live.summary,
              }),
            )
            .digest("hex");
          // An identical regeneration is not a new version.
          if (digest === live.digest) return { revision: live.number };
          const latest = await tx.hostedWebRevision.findFirst({
            where: { siteId: input.id },
            orderBy: { number: "desc" },
            select: { number: true },
          });
          if ((latest?.number ?? 0) >= HOSTED_WEB_LIMITS.revisions)
            throw new ORPCError("BAD_REQUEST", {
              message: "Revision limit reached. The owner must publish a new version.",
            });
          const revision = await tx.hostedWebRevision.create({
            data: {
              id: randomUUID(),
              siteId: input.id,
              userId: owner.userId,
              spaceId: owner.spaceId,
              number: (latest?.number ?? 0) + 1,
              digest,
              title: live.title,
              summary: live.summary,
              bundle,
            },
          });
          await tx.hostedWeb.update({
            where: { id: input.id },
            data:
              locked.publishedRevisionId !== null
                ? { visibility: "public", publishedRevisionId: revision.id, sharedRevisionId: null }
                : { publishedRevisionId: null, sharedRevisionId: revision.id },
          });
          return { revision: revision.number };
        }),
      );
    },
  };
}
