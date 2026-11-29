import { randomUUID } from "node:crypto";
import type { AdapterContext, ArtifactStore } from "@mycellios/adapter-kit";
import type { Actor } from "@mycellios/contracts";
import { runAsSystem, type PrismaClient } from "@mycellios/db";
import { ORPCError } from "@orpc/server";
import { HOSTED_WEB_ASSET_OBJECT_PREFIX } from "./asset-store.js";
import { hostedWebAssetObjects } from "./asset-objects.js";
import { requireAppCapability } from "./data.js";
import { sweepHostedWebFiles, type HostedWebFilesConfig } from "./files.js";
import { signHostedWebView } from "./view-token.js";

export function hostedWebAssetService(
  db: PrismaClient,
  artifacts: ArtifactStore,
  config: HostedWebFilesConfig,
  env: Record<string, string | undefined>,
  secret?: string,
) {
  const objects = hostedWebAssetObjects(artifacts, config, env);

  const address = (key: string, actor: Actor, siteId: string, revisionId: string, id: string) => {
    const expiresAt = Date.now() + 5 * 60 * 1000;
    const token = signHostedWebView(key, {
      siteId, revisionId, userId: actor.userId, spaceId: actor.spaceId, expiresAt,
    });
    return {
      id,
      path: `/api/web-view/${token}/_mycellios/assets/${id}.webp`,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  };

  return {
    status: () => ({ available: objects.available && Boolean(secret) }),
    async open(actor: Actor, input: { id: string; assetId: string }) {
      if (!objects.available || !secret) throw new ORPCError("NOT_FOUND");
      const { site } = await requireAppCapability(db, actor, { id: input.id, preview: false }, "assets");
      const revisionId = site.liveRevisionId;
      if (!revisionId) throw new ORPCError("NOT_FOUND");
      const asset = await runAsSystem("hosted web media: resolve admitted image", () =>
        db.hostedWebAsset.findFirst({
          where: { id: input.assetId, siteId: site.id, revisionId },
          select: { id: true },
        }),
      );
      if (!asset) throw new ORPCError("NOT_FOUND");
      return address(secret, actor, site.id, revisionId, asset.id);
    },
    async put(actor: Actor, input: { id: string; revision: number; contentBase64: string }) {
      if (!objects.available || !secret) throw new ORPCError("PRECONDITION_FAILED");
      const target = { id: input.id, preview: false };
      const { site } = await requireAppCapability(db, actor, target, "assets", "edit");
      const revisionId = site.liveRevisionId;
      const live = await runAsSystem("hosted web media: match reviewed revision", () =>
        db.hostedWebRevision.findFirst({
          where: { siteId: site.id, id: revisionId ?? "", number: input.revision },
          select: { id: true },
        }),
      );
      if (!revisionId || !live) throw new ORPCError("CONFLICT");

      const bytes = Buffer.from(input.contentBase64, "base64");
      if (bytes.toString("base64") !== input.contentBase64) throw new ORPCError("BAD_REQUEST");
      const id = randomUUID();
      const context: AdapterContext = {
        operationId: id,
        traceId: id,
        userId: site.userId,
        spaceId: site.spaceId,
        signal: new AbortController().signal,
      };
      const object = await objects.put(bytes, context);
      if (!object) throw new ORPCError("BAD_REQUEST", { message: "Invalid or oversized image." });
      try {
        await runAsSystem("hosted web media: attach object after editor admission", () =>
          db.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT id FROM hosted_webs WHERE id=${site.id} FOR UPDATE`;
            const current = await requireAppCapability(tx as PrismaClient, actor, target, "assets", "edit");
            if (current.site.liveRevisionId !== revisionId)
              throw new ORPCError("CONFLICT");
            const usage = await tx.hostedWebAsset.aggregate({
              where: { siteId: site.id },
              _count: { _all: true },
              _sum: { bytes: true },
            });
            if (usage._count._all >= config.files ||
                (usage._sum.bytes ?? 0) + object.bytes > config.quotaBytes)
              throw new ORPCError("BAD_REQUEST", { message: "App media quota reached." });
            await tx.hostedWebAsset.create({
              data: {
                id, siteId: site.id, revisionId: revisionId,
                spaceId: site.spaceId, userId: site.userId, ...object,
              },
            });
          }),
        );
      } catch (error) {
        await runAsSystem("hosted web media: queue uncommitted object for cleanup", async () => {
          const retained = await db.hostedWebAsset.findUnique({ where: { id }, select: { id: true } });
          if (retained) return;
          await db.hostedWebFileTombstone.upsert({
            where: { storageKey: object.storageKey },
            create: { storageKey: object.storageKey, spaceId: site.spaceId, userId: site.userId },
            update: {},
          });
          void sweepHostedWebFiles(
            db, artifacts, 50, object.storageKey.startsWith(HOSTED_WEB_ASSET_OBJECT_PREFIX),
          ).catch(() => undefined);
        });
        throw error;
      }

      return address(secret, actor, site.id, revisionId, id);
    },
  };
}
