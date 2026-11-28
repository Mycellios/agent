import {
  type HostedWebMemberRole,
  hostedWebMaxRole,
  HostedWebMemberRole as MemberRoleSchema,
  type HostedWebRole,
  type HostedWebVisibility,
  HostedWebVisibility as VisibilitySchema,
} from "@mycellios/contracts";
import type { PrismaClient } from "./generated/prisma/client.js";
import { Prisma } from "./generated/prisma/client.js";
import { runAsSystem } from "./row-security.js";

/**
 * Who may open a hosted web (specs/hosted-web-platform/spec.md, Sharing and roles). Resolved
 * again as system on every call, so withdrawal and role removal take effect on the next one.
 */
export type HostedWebAccessSite = {
  id: string;
  slug: string;
  userId: string;
  spaceId: string;
  visibility: HostedWebVisibility;
  spaceRole: HostedWebMemberRole;
  /**
   * The revision viewers open: publishedRevisionId for a public app, sharedRevisionId otherwise.
   * Null while the app is not published.
   */
  liveRevisionId: string | null;
};
export type HostedWebAccessFacts = {
  /** The viewer is still a member of the app's Space (and is in that Space now). */
  viewerInSpace: boolean;
  /** The owner is still a member of the app's Space; otherwise nobody else may open it. */
  ownerInSpace: boolean;
  /** The viewer's row in hosted_web_members, if any. */
  memberRole: HostedWebMemberRole | null;
};
export type HostedWebAccess = {
  role: HostedWebRole;
  /**
   * The viewer is known to the app: its owner, a listed person or a Space member. Visitors who
   * reach it only because it is public stay anonymous (`user` answers null).
   */
  identified: boolean;
};
export type HostedWebViewerScope = { userId: string; spaceId: string };

/** The viewer's role in one app, or null when they may not open it. Pure: tested directly. */
export function hostedWebAccessRole(
  site: Pick<HostedWebAccessSite, "userId" | "spaceId" | "visibility" | "spaceRole">,
  viewer: HostedWebViewerScope | null,
  facts: HostedWebAccessFacts,
): HostedWebAccess | null {
  const sameSpace = viewer !== null && viewer.spaceId === site.spaceId && facts.viewerInSpace;
  if (sameSpace && viewer.userId === site.userId) return { role: "owner", identified: true };
  if (!facts.ownerInSpace) return null;
  const listed = sameSpace ? facts.memberRole : null;
  switch (site.visibility) {
    case "private":
      return null;
    case "people":
      return listed ? { role: listed, identified: true } : null;
    case "space":
      if (!sameSpace) return null;
      return { role: listed ? hostedWebMaxRole(listed, site.spaceRole) : site.spaceRole, identified: true };
    case "public":
      return listed ? { role: listed, identified: true } : { role: "view", identified: false };
  }
}

/**
 * The effective visibility of hosted_webs `w`. publishedRevisionId is reserved for public apps
 * (the previous release serves every app that has it publicly), so an app it publishes is public
 * whatever the column says; the new release never sets it on an app that is not public.
 */
export const hostedWebVisibilitySql = Prisma.sql`(CASE WHEN w."publishedRevisionId" IS NOT NULL THEN 'public' ELSE w.visibility END) AS visibility`;

const visibility = (value: string): HostedWebVisibility =>
  VisibilitySchema.safeParse(value).data ?? "private";
const memberRole = (value: string | null): HostedWebMemberRole | null =>
  value === null ? null : (MemberRoleSchema.safeParse(value).data ?? null);

/** The app and the viewer's access to it, read as system. Null when the app does not exist. */
export async function resolveHostedWebAccess(
  db: PrismaClient,
  viewer: HostedWebViewerScope | null,
  siteId: string,
): Promise<{ site: HostedWebAccessSite; access: HostedWebAccess | null } | null> {
  const user = viewer?.userId ?? "",
    space = viewer?.spaceId ?? "";
  const [row] = await runAsSystem(
    "hosted webs: resolve one viewer's visibility and role for an app",
    () =>
      db.$queryRaw<
        Array<{
          id: string;
          slug: string;
          userId: string;
          spaceId: string;
          visibility: string;
          spaceRole: string;
          liveRevisionId: string | null;
          viewerInSpace: boolean;
          ownerInSpace: boolean;
          memberRole: string | null;
        }>
      >`
      SELECT w.id, w.slug, w."userId", w."spaceId", ${hostedWebVisibilitySql}, w."spaceRole",
        COALESCE(w."publishedRevisionId", w."sharedRevisionId") AS "liveRevisionId",
        (w."spaceId"=${space} AND EXISTS(SELECT 1 FROM space_members m WHERE m."spaceId"=w."spaceId" AND m."userId"=${user})) AS "viewerInSpace",
        EXISTS(SELECT 1 FROM space_members m WHERE m."spaceId"=w."spaceId" AND m."userId"=w."userId") AS "ownerInSpace",
        (SELECT p.role FROM hosted_web_members p WHERE p."siteId"=w.id AND p."spaceId"=w."spaceId" AND p."userId"=${user}) AS "memberRole"
      FROM hosted_webs w WHERE w.id=${siteId} LIMIT 1`,
  );
  if (!row) return null;
  const site: HostedWebAccessSite = {
    id: row.id,
    slug: row.slug,
    userId: row.userId,
    spaceId: row.spaceId,
    visibility: visibility(row.visibility),
    spaceRole: memberRole(row.spaceRole) ?? "view",
    liveRevisionId: row.liveRevisionId,
  };
  return {
    site,
    access: hostedWebAccessRole(site, viewer, {
      viewerInSpace: row.viewerInSpace,
      ownerInSpace: row.ownerInSpace,
      memberRole: memberRole(row.memberRole),
    }),
  };
}

/**
 * Everyone who currently has an identified role in the app: the owner, its listed people and,
 * while visibility is `space`, every member of its Space. For display names (`user.profiles`).
 */
export async function hostedWebPeople(
  db: PrismaClient,
  site: Pick<HostedWebAccessSite, "id" | "userId" | "spaceId" | "visibility">,
): Promise<Array<{ userId: string; name: string }>> {
  return runAsSystem("hosted webs: names of the people who may open an app", async () => {
    const rows = await db.$queryRaw<Array<{ userId: string; name: string }>>`
      SELECT m."userId", u.name FROM space_members m JOIN "user" u ON u.id=m."userId"
      WHERE m."spaceId"=${site.spaceId} AND (
        m."userId"=${site.userId}
        OR (${site.visibility}='space')
        OR (${site.visibility} IN ('people','public') AND EXISTS(
          SELECT 1 FROM hosted_web_members p WHERE p."siteId"=${site.id} AND p."spaceId"=m."spaceId" AND p."userId"=m."userId"))
      )
      ORDER BY m."createdAt" LIMIT 200`;
    return rows.map((row) => ({ userId: row.userId, name: row.name.trim() }));
  });
}
