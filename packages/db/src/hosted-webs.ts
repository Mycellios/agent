import { randomUUID } from "node:crypto";
import {
  type Actor,
  HOSTED_WEB_CAPABILITIES,
  type HostedWebCard,
  type HostedWebRole,
  type HostedWebVisibility,
} from "@mycellios/contracts";
import type { PrismaClient } from "./generated/prisma/client.js";
import { Prisma } from "./generated/prisma/client.js";
import { runAsSystem } from "./row-security.js";

/**
 * The Store projection: published apps the viewer may open, plus the owner's (and editors')
 * drafts for `mine`/`pinned`. It excludes draft source and all account/Space identity; a draft
 * title is shown only to people who may edit it. The role follows `hostedWebAccessRole`.
 * Covers are listed only for public apps, whose public URL serves them. The live revision is
 * publishedRevisionId for a public app and sharedRevisionId otherwise; an app that has
 * publishedRevisionId is public (see hostedWebVisibilitySql).
 */
export async function listHostedWebs(
  db: PrismaClient,
  actor: Pick<Actor, "userId" | "spaceId"> | null,
  filter: "discover" | "trending" | "pinned" | "mine",
  query = "",
  /** Restricts the result to one site, still under the filter's visibility rules. */
  siteId: string | null = null,
): Promise<HostedWebCard[]> {
  const user = actor?.userId ?? "",
    space = actor?.spaceId ?? "";
  const rows = await runAsSystem(
    "hosted webs: published projection the viewer may open plus exact owner/editor metadata",
    () =>
      db.$queryRaw<
        Array<{
          id: string;
          slug: string;
          title: string;
          summary: string;
          published: boolean;
          revision: number;
          views: number;
          recentViews: number;
          pinned: boolean;
          owned: boolean;
          updatedAt: Date;
          forkedFrom: string | null;
          coverPath:Exclude<HostedWebCard["coverPath"],undefined>; coverRevisionId:string|null;
          capabilities: unknown;
          role: HostedWebRole;
          visibility: HostedWebVisibility;
        }>
      >(Prisma.sql`
    WITH facts AS (
      SELECT w.*, CASE WHEN w."publishedRevisionId" IS NOT NULL THEN 'public' ELSE w.visibility END AS "liveVisibility",
        r.id AS "revisionId", r.title AS "revisionTitle", r.summary AS "revisionSummary",
        r.number AS "revisionNumber", r."createdAt" AS "revisionAt", r.bundle AS "revisionBundle",
        m.role AS "memberRole",
        (w."spaceId"=${space} AND EXISTS(SELECT 1 FROM space_members v WHERE v."spaceId"=w."spaceId" AND v."userId"=${user})) AS "viewerInSpace",
        EXISTS(SELECT 1 FROM space_members o WHERE o."spaceId"=w."spaceId" AND o."userId"=w."userId") AS "ownerInSpace"
      FROM hosted_webs w
      LEFT JOIN hosted_web_revisions r ON r.id=COALESCE(w."publishedRevisionId",w."sharedRevisionId") AND r."siteId"=w.id
      LEFT JOIN hosted_web_members m ON m."siteId"=w.id AND m."spaceId"=w."spaceId" AND m."userId"=${user}
      WHERE (${siteId}::text IS NULL OR w.id=${siteId})
    ), access AS (
      SELECT f.*, CASE
        WHEN f."viewerInSpace" AND f."userId"=${user} THEN 'owner'
        WHEN NOT f."ownerInSpace" OR f."liveVisibility"='private' THEN NULL
        WHEN f."liveVisibility"='space' AND f."viewerInSpace" THEN
          CASE WHEN array_position(ARRAY['view','interact','edit'], COALESCE(f."memberRole",'view'))
                  > array_position(ARRAY['view','interact','edit'], f."spaceRole")
            THEN f."memberRole" ELSE f."spaceRole" END
        WHEN f."liveVisibility" IN ('people','public') AND f."viewerInSpace" AND f."memberRole" IS NOT NULL THEN f."memberRole"
        WHEN f."liveVisibility"='public' THEN 'view'
        ELSE NULL
      END AS role
      FROM facts f
    )
    SELECT a.id,a.slug,
      CASE WHEN a.role IN ('owner','edit') THEN a.title ELSE a."revisionTitle" END AS title,
      CASE WHEN a.role IN ('owner','edit') THEN a.summary ELSE a."revisionSummary" END AS summary,
      (a."revisionId" IS NOT NULL) AS published, COALESCE(a."revisionNumber",0) AS revision,
      (SELECT count(*)::int FROM hosted_web_views v WHERE v."siteId"=a.id) AS views,
      (SELECT count(*)::int FROM hosted_web_views v WHERE v."siteId"=a.id AND v."createdAt">CURRENT_TIMESTAMP-INTERVAL '7 days') AS "recentViews",
      EXISTS(SELECT 1 FROM hosted_web_pins p WHERE p."siteId"=a.id AND p."userId"=${user} AND p."spaceId"=${space}) AS pinned,
      (a.role='owner') AS owned,
      COALESCE(a."revisionAt",a."updatedAt") AS "updatedAt", a."forkedFrom",
      CASE WHEN a."liveVisibility"='public' THEN (SELECT f->>'path' FROM jsonb_array_elements(a."revisionBundle"->'files') f WHERE f->>'path' IN ('mycellios-cover.png','mycellios-cover.jpg','mycellios-cover.webp') ORDER BY f->>'path' LIMIT 1) END AS "coverPath",
      CASE WHEN a."liveVisibility"='public' THEN a."revisionId" END AS "coverRevisionId",
      COALESCE(a."revisionBundle"->'capabilities','[]'::jsonb) AS capabilities,
      a.role, a."liveVisibility" AS visibility
    FROM access a
    WHERE a.role IS NOT NULL
      AND (a."revisionId" IS NOT NULL OR (${filter} IN ('mine','pinned') AND a.role IN ('owner','edit')))
      AND (${filter}<>'mine' OR a.role IN ('owner','edit'))
      AND (${filter}<>'pinned' OR EXISTS(SELECT 1 FROM hosted_web_pins p WHERE p."siteId"=a.id AND p."userId"=${user} AND p."spaceId"=${space}))
      AND (position(lower(${query}) in lower(COALESCE(a."revisionTitle",a.title)||' '||COALESCE(a."revisionSummary",a.summary)))>0)
    ORDER BY CASE WHEN ${filter}='trending' THEN (SELECT count(*) FROM hosted_web_views v WHERE v."siteId"=a.id AND v."createdAt">CURRENT_TIMESTAMP-INTERVAL '7 days') ELSE 0 END DESC,
      COALESCE(a."revisionAt",a."updatedAt") DESC,a.id LIMIT 100
  `),
  );
  return rows.map(({ visibility, ...row }) => ({
    ...row,
    updatedAt: row.updatedAt.toISOString(),
    // Only the published revision's grants are public; unknown values grant nothing.
    capabilities: Array.isArray(row.capabilities)
      ? HOSTED_WEB_CAPABILITIES.filter((name) => (row.capabilities as unknown[]).includes(name))
      : [],
    // Who else may open the app is its owner's and editors' business; others learn only
    // that an app is public, which its public address says anyway.
    ...(row.role === "owner" || row.role === "edit" || visibility === "public" ? { visibility } : {}),
  }));
}

/**
 * The revision the public document route serves: only public apps, which are exactly the apps
 * with publishedRevisionId (shared apps keep theirs in sharedRevisionId and are reached through
 * the viewer-bound document route instead).
 */
export async function publishedHostedWeb(
  db: PrismaClient,
  slug: string,
  revisionId?: string,
  /** For callers that already checked the viewer's access (an owner cloning their own app). */
  options: { anyVisibility?: boolean } = {},
) {
  const anyVisibility = options.anyVisibility === true;
  return runAsSystem(
    "hosted webs: read only the immutable revision selected by the publication pointer",
    async () => {
      const [row] = await db.$queryRaw<
        Array<{
          siteId: string;
          id: string;
          bundle: unknown;
          title: string;
          summary: string;
          number: number;
        }>
      >`
      SELECT r."siteId",r.id,r.bundle,r.title,r.summary,r.number FROM hosted_webs w
      JOIN hosted_web_revisions r ON r."siteId"=w.id AND r.id=COALESCE(${revisionId ?? null},
        CASE WHEN ${anyVisibility} THEN COALESCE(w."publishedRevisionId",w."sharedRevisionId") ELSE w."publishedRevisionId" END)
      WHERE w.slug=${slug} AND (w."publishedRevisionId" IS NOT NULL
        OR (${anyVisibility} AND w."sharedRevisionId" IS NOT NULL)) LIMIT 1`;
      return row ?? null;
    },
  );
}

export const HOSTED_WEB_HISTORY = { snapshots: 50, bytes: 64 * 1024 * 1024 } as const;
export type HostedWebSnapshotSource = "manual" | "mico" | "restore";

/**
 * Records the draft as saved at `version`, inside the caller's transaction (after
 * its CAS update), then prunes the oldest snapshots beyond 50 or 64 MiB. An
 * unchanged bundle/title/summary is not recorded again.
 */
export async function recordHostedWebSnapshot(
  tx: Pick<Prisma.TransactionClient, "hostedWebSnapshot">,
  snapshot: {
    siteId: string;
    userId: string;
    spaceId: string;
    version: number;
    source: HostedWebSnapshotSource;
    title: string;
    summary: string;
    bundle: unknown;
    digest: string;
    bytes: number;
  },
) {
  const latest = await tx.hostedWebSnapshot.findFirst({
    where: { siteId: snapshot.siteId },
    orderBy: { version: "desc" },
    select: { digest: true, title: true, summary: true },
  });
  if (
    latest?.digest === snapshot.digest &&
    latest.title === snapshot.title &&
    latest.summary === snapshot.summary
  )
    return;
  await tx.hostedWebSnapshot.create({
    data: { id: randomUUID(), ...snapshot, bundle: snapshot.bundle as Prisma.InputJsonValue },
  });
  const rows = await tx.hostedWebSnapshot.findMany({
    where: { siteId: snapshot.siteId },
    orderBy: { version: "desc" },
    select: { id: true, bytes: true },
  });
  let kept = 0;
  let bytes = 0;
  const drop: string[] = [];
  for (const row of rows) {
    // The newest snapshot is always kept, even if it alone is large.
    if (kept > 0 && (kept >= HOSTED_WEB_HISTORY.snapshots || bytes + row.bytes > HOSTED_WEB_HISTORY.bytes))
      drop.push(row.id);
    else {
      kept++;
      bytes += row.bytes;
    }
  }
  if (drop.length) await tx.hostedWebSnapshot.deleteMany({ where: { id: { in: drop } } });
}
