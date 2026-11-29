import { createHash, randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import {
  type Actor,
  canonicalHostedWebDbRules,
  HOSTED_WEB_LIMITS,
  HostedWebBundle,
  type HostedWebDraft,
  type HostedWebSave,
} from "@mycellios/contracts";
import {
  type HostedWebProfiles,
  type HostedWebRole,
  hostedWebRoleAtLeast,
  type HostedWebSharing,
  type HostedWebSharingSet,
  type HostedWebTeam,
  type HostedWebViewer,
  HOSTED_WEB_MEMBER_LIMIT,
  HostedWebMemberRole,
  HostedWebVisibility,
} from "@mycellios/contracts";
import {
  hostedWebPeople,
  type HostedWebSnapshotSource,
  listHostedWebs,
  type PrismaClient,
  publishedHostedWeb,
  recordHostedWebSnapshot,
  resolveHostedWebAccess,
  runAsSystem,
  runAsTenant,
} from "@mycellios/db";
import type * as z from "zod";
import { admitStaticBundle } from "./bundle.js";
import { requireAppCapability } from "./data.js";
import { HOSTED_WEB_VIEW_TTL_MS, hostedWebPersonId, signHostedWebView } from "./view-token.js";

type Save = z.infer<typeof HostedWebSave>;
type RevisionColumns = { publishedRevisionId: string | null; sharedRevisionId: string | null };
/**
 * The revision viewers open. publishedRevisionId is reserved for public apps: the previous release
 * serves, lists and clones every app that has it, so a shared app keeps its revision in
 * sharedRevisionId and survives an image rollback unexposed.
 */
const liveRevision = (row: RevisionColumns) => row.publishedRevisionId ?? row.sharedRevisionId;
/** An app with publishedRevisionId is public, also when the previous release published it. */
const liveVisibility = (row: { publishedRevisionId: string | null; visibility: string }) =>
  row.publishedRevisionId
    ? ("public" as const)
    : (HostedWebVisibility.safeParse(row.visibility).data ?? "private");
/** The columns that make `revisionId` live for an app of this visibility. */
const liveColumns = (visibility: string, revisionId: string | null) =>
  visibility === "public"
    ? { visibility: "public", publishedRevisionId: revisionId, sharedRevisionId: null }
    : { publishedRevisionId: null, sharedRevisionId: revisionId };
const sameCapabilities = (a: readonly string[] | undefined, b: readonly string[] | undefined) =>
  [...new Set(a ?? [])].sort().join(",") === [...new Set(b ?? [])].sort().join(",");
/** The db rules are part of the grant: compared in canonical form (admission already sorted them). */
const sameDbRules = (a: HostedWebBundle["dbRules"], b: HostedWebBundle["dbRules"]) =>
  JSON.stringify(canonicalHostedWebDbRules(a ?? [])) === JSON.stringify(canonicalHostedWebDbRules(b ?? []));
const TEAM_ROOT_LIMIT = 50;
const TEAM_RUN_LIMIT = 100;
export function hostedWebService(
  db: PrismaClient,
  options: {
    filesAvailable?: boolean;
    /** Signs viewer-bound document addresses (SCREEN_PROXY_SECRET; rotation ends open ones). */
    secret?: string;
    /** Derives opaque per-app person ids; must be stable (`hostedWebPersonKey`). */
    personSecret?: string;
  } = {},
) {
  const secret = options.secret ?? "";
  const personSecret = options.personSecret ?? "";
  /**
   * The app's owner, as the actor its draft, revisions and snapshots belong to. A person with
   * `edit` changes and publishes the draft through the owner's rows, after their own role was
   * checked; everything else they do keeps their own identity.
   */
  const editing = async (
    actor: Actor,
    id: string,
    minimum: HostedWebRole = "edit",
  ): Promise<{ owner: Actor; role: HostedWebRole }> => {
    const resolved = await resolveHostedWebAccess(db, actor, id);
    const role = resolved?.access?.role;
    if (!resolved || !role || !hostedWebRoleAtLeast(role, minimum)) throw new ORPCError("NOT_FOUND");
    return {
      owner: role === "owner" ? actor : { ...actor, userId: resolved.site.userId },
      role,
    };
  };
  const where = (actor: Actor, id?: string) => ({
    userId: actor.userId,
    spaceId: actor.spaceId,
    ...(id ? { id } : {}),
  });
  const admitted = (bundle: unknown) => {
    try {
      return admitStaticBundle(bundle);
    } catch (error) {
      throw new ORPCError("BAD_REQUEST", {
        message: error instanceof Error ? error.message : "Invalid website.",
      });
    }
  };
  const scoped = async <T>(actor: Actor, fn: () => Promise<T>): Promise<T> =>
    runAsTenant(actor, async () => {
      if (
        !(await db.spaceMember.findUnique({
          where: {
            spaceId_userId: { spaceId: actor.spaceId, userId: actor.userId },
          },
        }))
      )
        throw new ORPCError("FORBIDDEN");
      return fn();
    });
  const draft = async (
    actor: Actor,
    id: string,
    role: HostedWebRole = "owner",
  ): Promise<HostedWebDraft> => {
    const row = await db.hostedWeb.findFirst({ where: where(actor, id) });
    if (!row) throw new ORPCError("NOT_FOUND");
    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      summary: row.summary,
      bundle: HostedWebBundle.parse(row.draftBundle),
      version: row.version,
      published: liveRevision(row) !== null,
      role,
      visibility: liveVisibility(row),
    };
  };
  const sharing = async (actor: Actor, id: string): Promise<HostedWebSharing> => {
    const site = await db.hostedWeb.findFirst({
      where: where(actor, id),
      select: {
        id: true,
        visibility: true,
        spaceRole: true,
        publishedRevisionId: true,
        space: { select: { isDefault: true } },
      },
    });
    if (!site) throw new ORPCError("NOT_FOUND");
    const [people, members] = site.space.isDefault
      ? [[], []]
      : await Promise.all([
          db.spaceMember.findMany({
            where: { spaceId: actor.spaceId, userId: { not: actor.userId } },
            select: {
              userId: true,
              member: { select: { user: { select: { name: true } } } },
            },
            orderBy: { createdAt: "asc" },
            take: HOSTED_WEB_MEMBER_LIMIT,
          }),
          db.hostedWebMember.findMany({
            where: { siteId: id, spaceId: actor.spaceId },
            select: { userId: true, role: true },
          }),
        ]);
    const roles = new Map(members.map((row) => [row.userId, HostedWebMemberRole.safeParse(row.role).data ?? null]));
    return {
      id: site.id,
      visibility: liveVisibility(site),
      spaceRole: HostedWebMemberRole.safeParse(site.spaceRole).data ?? "view",
      spaceShared: !site.space.isDefault,
      // Everyone else in the Space; the app's owner is implicit.
      people: people.map((row) => ({
          userId: row.userId,
          name: row.member.user.name.trim(),
        role: roles.get(row.userId) ?? null,
      })),
    };
  };
  /** Runs `fn` as the app's owner after checking the actor's own membership and role. */
  const asEditor = <T>(
    actor: Actor,
    id: string,
    fn: (owner: Actor, role: HostedWebRole) => Promise<T>,
  ): Promise<T> =>
    scoped(actor, async () => {
      const { owner, role } = await editing(actor, id);
      return role === "owner" ? fn(owner, role) : scoped(owner, () => fn(owner, role));
    });
  return {
    agent: (actor: Actor, id: string) =>
      scoped(actor, async () => {
        await draft(actor, id);
        const binding = await db.hostedWebAgent.findFirst({
          where: { siteId: id, ...where(actor), bot: { archivedAt: null } },
          include: { bot: true },
        });
        return binding
          ? {
              botId: binding.botId,
              threadId: binding.threadId,
              name: binding.bot.name,
              color: binding.bot.color,
            }
          : null;
      }),
    /**
     * Micos with running or queued work on this app: the assigned conversation and the
     * work it delegated. Read from real run states, never from presence signals.
     */
    team: (actor: Actor, id: string): Promise<HostedWebTeam> =>
      scoped(actor, async () => {
        await draft(actor, id);
        const binding = await db.hostedWebAgent.findFirst({
          where: { siteId: id, ...where(actor) },
          select: { threadId: true },
        });
        if (!binding) return { members: [] };
        const roots = await db.task.findMany({
          where: { ...where(actor), threadId: binding.threadId },
          orderBy: { createdAt: "desc" },
          take: TEAM_ROOT_LIMIT,
          select: { id: true },
        });
        const children = roots.length
          ? await db.task.findMany({
              where: {
                ...where(actor),
                delegationRootId: { in: roots.map((root) => root.id) },
                paused: false,
              },
              take: TEAM_RUN_LIMIT,
              select: { id: true },
            })
          : [];
        const runs = await db.run.findMany({
          where: {
            ...where(actor),
            status: { in: ["running", "queued"] },
            OR: [
              { threadId: binding.threadId },
              ...(children.length ? [{ taskId: { in: children.map((task) => task.id) } }] : []),
            ],
          },
          take: TEAM_RUN_LIMIT,
          select: { status: true, bot: { select: { id: true, name: true, color: true, archivedAt: true } } },
        });
        const members = new Map<string, HostedWebTeam["members"][number]>();
        for (const run of runs) {
          if (run.bot.archivedAt) continue;
          const state = run.status === "running" ? "running" : "queued";
          const known = members.get(run.bot.id);
          if (known?.state === "running") continue;
          members.set(run.bot.id, {
            botId: run.bot.id,
            name: run.bot.name,
            color: run.bot.color,
            state,
          });
        }
        return { members: [...members.values()] };
      }),
    /** Confirms the actor owns the app before a presence stream opens. */
    assertOwner: (actor: Actor, id: string) =>
      scoped(actor, async () => {
        await draft(actor, id);
      }),
    revision: (actor: Actor, id: string) =>
      asEditor(actor, id, async (owner) => {
        const row = await db.hostedWeb.findFirst({
          where: where(owner, id),
          select: { version: true },
        });
        if (!row) throw new ORPCError("NOT_FOUND");
        return row.version;
      }),
    assignAgent: (actor: Actor, id: string, botId: string | null) =>
      scoped(actor, async () => {
        return db.$transaction(async (tx) => {
          const locked = await tx.$queryRaw<
            Array<{ id: string }>
          >`SELECT id FROM hosted_webs WHERE id=${id} AND "userId"=${actor.userId} AND "spaceId"=${actor.spaceId} FOR UPDATE`;
          if (!locked.length) throw new ORPCError("NOT_FOUND");
          if (!botId) {
            await tx.hostedWebAgent.deleteMany({
              where: {
                siteId: id,
                userId: actor.userId,
                spaceId: actor.spaceId,
              },
            });
            return null;
          }
          const bot = await tx.bot.findFirst({
            where: {
              id: botId,
              userId: actor.userId,
              spaceId: actor.spaceId,
              archivedAt: null,
            },
          });
          if (!bot) throw new ORPCError("NOT_FOUND");
          const taskKey = `mico-task:${botId}:app:${id}`;
          const thread = await tx.thread.upsert({
            where: {
              spaceId_userId_taskKey: {
                spaceId: actor.spaceId,
                userId: actor.userId,
                taskKey,
              },
            },
            create: {
              spaceId: actor.spaceId,
              userId: actor.userId,
              taskBotId: botId,
              taskKey,
              projectKey: `mico:${botId}`,
              title: "App",
              titleSource: "auto",
              startedBy: "user",
            },
            update: {},
          });
          await tx.hostedWebAgent.upsert({
            where: { siteId: id },
            create: {
              siteId: id,
              userId: actor.userId,
              spaceId: actor.spaceId,
              botId,
              threadId: thread.id,
            },
            update: { botId, threadId: thread.id },
          });
          return {
            botId,
            threadId: thread.id,
            name: bot.name,
            color: bot.color,
          };
        });
      }),
    list: (
      actor: Actor,
      filter: "discover" | "trending" | "pinned" | "mine",
      query: string,
    ) => scoped(actor, () => listHostedWebs(db, actor, filter, query)),
    /** Published apps only: the same public projection and Space membership check as `list`. */
    card: (actor: Actor, id: string) =>
      scoped(actor, async () => (await listHostedWebs(db, actor, "discover", "", id))[0] ?? null),
    draft: (actor: Actor, id: string) => asEditor(actor, id, (owner, role) => draft(owner, id, role)),
    /**
     * Saves a draft. A new app (version 0) belongs to the actor and needs `canCreate` (people
     * in a Space someone else owns cannot create apps there); an existing one needs `edit`.
     */
    async save(
      actor: Actor,
      input: Save,
      forkedFrom: string | null = null,
      source: HostedWebSnapshotSource = "manual",
      permission: { canCreate?: boolean } = {},
    ): Promise<HostedWebDraft> {
      if (input.version !== 0)
        return asEditor(actor, input.id, (owner, role) =>
          this.saveOwned(owner, input, forkedFrom, source, role),
        );
      if (permission.canCreate === false) throw new ORPCError("FORBIDDEN");
      return this.saveOwned(actor, input, forkedFrom, source, "owner");
    },
    /** The owner-side save; callers have already checked the actor's role. */
    async saveOwned(
      actor: Actor,
      input: Save,
      forkedFrom: string | null,
      source: HostedWebSnapshotSource,
      role: HostedWebRole,
    ): Promise<HostedWebDraft> {
      const { bundle, digest, bytes } = admitted(input.bundle);
      const grantsFiles = bundle.capabilities?.includes("files") ?? false;
      return scoped(actor, async () => {
        try {
          await db.$transaction(async (tx) => {
            // Serialize owner quota admission; only this feature's writes use this lock.
            await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${actor.spaceId + ":" + actor.userId}, 0))::text`;
            const previous = await tx.hostedWeb.findFirst({
              where: where(actor, input.id),
            });
            // A new `files` grant needs the operator switch; an existing one may stay.
            if (
              grantsFiles &&
              !options.filesAvailable &&
              !(previous && HostedWebBundle.parse(previous.draftBundle).capabilities?.includes("files"))
            )
              throw new ORPCError("BAD_REQUEST", {
                message: "Guardar archivos no está disponible por ahora.",
              });
            if (!previous) {
              if (input.version !== 0) throw new ORPCError("NOT_FOUND");
              if (
                (await tx.hostedWeb.count({ where: where(actor) })) >=
                HOSTED_WEB_LIMITS.sites
              )
                throw new ORPCError("BAD_REQUEST", {
                  message: "Website limit reached (20 per Space/account).",
                });
              await tx.hostedWeb.create({
                data: {
                  id: input.id,
                  userId: actor.userId,
                  spaceId: actor.spaceId,
                  slug: input.slug,
                  title: input.title,
                  summary: input.summary,
                  draftBundle: bundle,
                  forkedFrom,
                },
              });
              await recordHostedWebSnapshot(tx, {
                siteId: input.id,
                ...where(actor),
                version: 1,
                source,
                title: input.title,
                summary: input.summary,
                bundle,
                digest,
                bytes,
              });
            } else {
              // Editors change source, title and summary; the address and the browser rights
              // the app is granted stay the owner's decisions.
              if (role !== "owner" && previous.slug !== input.slug)
                throw new ORPCError("FORBIDDEN", {
                  message: "Only the owner can change the app address.",
                });
              const before = HostedWebBundle.parse(previous.draftBundle);
              if (
                role !== "owner" &&
                (!sameCapabilities(bundle.capabilities, before.capabilities) ||
                  !sameDbRules(bundle.dbRules, before.dbRules) ||
                  // The connector allowlist is a permission too; both sides are canonical.
                  JSON.stringify(bundle.connectors ?? null) !== JSON.stringify(before.connectors ?? null))
              )
                throw new ORPCError("FORBIDDEN", {
                  message: "Only the owner can change the app permissions.",
                });
              if (liveRevision(previous) && previous.slug !== input.slug)
                throw new ORPCError("BAD_REQUEST", {
                  message: "Unpublish before changing the website address.",
                });
              const changed = await tx.hostedWeb.updateMany({
                where: { ...where(actor, input.id), version: input.version },
                data: {
                  slug: input.slug,
                  title: input.title,
                  summary: input.summary,
                  draftBundle: bundle,
                  version: { increment: 1 },
                },
              });
              if (changed.count !== 1)
                throw new ORPCError("CONFLICT", {
                  message:
                    "This draft changed elsewhere. Reload it before saving.",
                });
              await recordHostedWebSnapshot(tx, {
                siteId: input.id,
                ...where(actor),
                version: input.version + 1,
                source,
                title: input.title,
                summary: input.summary,
                bundle,
                digest,
                bytes,
              });
            }
          });
        } catch (error) {
          if (
            error &&
            typeof error === "object" &&
            "code" in error &&
            error.code === "P2002"
          )
            throw new ORPCError("CONFLICT", {
              message:
                "That website address is already in use. Choose another.",
            });
          throw error;
        }
        return draft(actor, input.id, role);
      });
    },
    /** Publishes the reviewed draft as a frozen revision; never changes who may open it. */
    publish: (actor: Actor, id: string, version: number) =>
      scoped(actor, async () => {
        await asEditor(actor, id, (owner) => db.$transaction(async (tx) => {
          const lock = await tx.$queryRaw<
            Array<{ id: string }>
          >`SELECT id FROM hosted_webs WHERE id=${id} AND "userId"=${owner.userId} AND "spaceId"=${owner.spaceId} FOR UPDATE`;
          if (!lock.length) throw new ORPCError("NOT_FOUND");
          const row = await tx.hostedWeb.findFirstOrThrow({
            where: where(owner, id),
          });
          if (row.version !== version)
            throw new ORPCError("CONFLICT", {
              message:
                "The draft changed. Review the current version before publishing.",
            });
          const { bundle, digest: sourceDigest } = admitted(row.draftBundle);
          const digest = createHash("sha256")
            .update(
              JSON.stringify({
                sourceDigest,
                title: row.title,
                summary: row.summary,
              }),
            )
            .digest("hex");
          const previous = await tx.hostedWebRevision.findFirst({
            where: { siteId: id },
            orderBy: { number: "desc" },
          });
          // The revision goes live in the column for the app's current visibility.
          if (previous?.digest === digest) {
            await tx.hostedWeb.update({
              where: { id },
              data: liveColumns(liveVisibility(row), previous.id),
            });
            return;
          }
          if ((previous?.number ?? 0) >= HOSTED_WEB_LIMITS.revisions)
            throw new ORPCError("BAD_REQUEST", {
              message: "Revision limit reached (100).",
            });
          const revision = await tx.hostedWebRevision.create({
            data: {
              id: randomUUID(),
              siteId: id,
              userId: owner.userId,
              spaceId: owner.spaceId,
              number: (previous?.number ?? 0) + 1,
              digest,
              title: row.title,
              summary: row.summary,
              bundle,
            },
          });
          await tx.hostedWeb.update({
            where: { id },
            data: liveColumns(liveVisibility(row), revision.id),
          });
        }));
        const result = (await listHostedWebs(db, actor, "mine")).find(
          (row) => row.id === id,
        );
        if (!result) throw new ORPCError("NOT_FOUND");
        return result;
      }),
    history: (actor: Actor, id: string) =>
      scoped(actor, async () => {
        const site = await db.hostedWeb.findFirst({
          where: where(actor, id),
          select: { version: true },
        });
        if (!site) throw new ORPCError("NOT_FOUND");
        const rows = await db.hostedWebSnapshot.findMany({
          where: { siteId: id, ...where(actor) },
          orderBy: { version: "desc" },
          select: { id: true, version: true, source: true, title: true, createdAt: true, bytes: true },
        });
        return rows.map((row) => ({
          ...row,
          source: row.source as HostedWebSnapshotSource,
          createdAt: row.createdAt.toISOString(),
          current: row.version === site.version,
        }));
      }),
    /** Restores a snapshot as a new draft version; never publishes. */
    async restore(actor: Actor, id: string, snapshotId: string, version: number) {
      return scoped(actor, async () => {
        const snapshot = await db.hostedWebSnapshot.findFirst({
          where: { id: snapshotId, siteId: id, ...where(actor) },
        });
        if (!snapshot) throw new ORPCError("NOT_FOUND");
        const current = await draft(actor, id);
        if (current.version !== version)
          throw new ORPCError("CONFLICT", {
            message: "This draft changed elsewhere. Reload it before restoring.",
          });
        return this.save(
          actor,
          {
            id,
            version,
            slug: current.slug,
            title: snapshot.title,
            summary: snapshot.summary,
            bundle: HostedWebBundle.parse(snapshot.bundle),
          },
          null,
          "restore",
        );
      });
    },
    unpublish: (actor: Actor, id: string) =>
      scoped(actor, async () => {
        const result = await db.hostedWeb.updateMany({
          where: where(actor, id),
          data: { publishedRevisionId: null, sharedRevisionId: null },
        });
        if (result.count !== 1) throw new ORPCError("NOT_FOUND");
        return { ok: true as const };
      }),
    pin: (actor: Actor, id: string, pinned: boolean) =>
      scoped(actor, async () => {
        // Only an app the viewer may open (published), or one they may edit.
        const resolved = await resolveHostedWebAccess(db, actor, id);
        const role = resolved?.access?.role;
        if (!role || !(resolved.site.liveRevisionId || hostedWebRoleAtLeast(role, "edit")))
          throw new ORPCError("NOT_FOUND");
        const key = {
          siteId: id,
          userId: actor.userId,
          spaceId: actor.spaceId,
        };
        if (pinned)
          await db.hostedWebPin.upsert({
            where: { siteId_userId_spaceId: key },
            create: key,
            update: {},
          });
        else await db.hostedWebPin.deleteMany({ where: key });
        return { ok: true as const };
      }),
    async clone(actor: Actor, id: string, newId: string) {
      return scoped(actor, async () => {
        // A public app anyone may copy; a shared one only its owner.
        const resolved = await resolveHostedWebAccess(db, actor, id);
        const role = resolved?.access?.role;
        if (!resolved || !role || !resolved.site.liveRevisionId) throw new ORPCError("NOT_FOUND");
        if (resolved.site.visibility !== "public" && role !== "owner") throw new ORPCError("NOT_FOUND");
        const slug = resolved.site.slug;
        const source = await publishedHostedWeb(db, slug, undefined, { anyVisibility: true });
        if (!source) throw new ORPCError("NOT_FOUND");
        return this.save(
          actor,
          {
            id: newId,
            version: 0,
            slug: `web-${newId}`,
            title: `${source.title.slice(0, 65)} (copia)`,
            summary: source.summary,
            // A clone starts without browser rights; its new owner grants them explicitly.
            bundle: { files: HostedWebBundle.parse(source.bundle).files },
          },
          slug,
        );
      });
    },
    /** Who the app is shared with, for its owner. */
    sharing: (actor: Actor, id: string): Promise<HostedWebSharing> =>
      scoped(actor, () => sharing(actor, id)),
    /**
     * Replaces who the app is shared with; owner only. People must be members of the app's Space
     * (never its owner); a Personal Space has only `private` and `public`. People who lose access
     * stop at their next call.
     */
    setSharing: (actor: Actor, input: HostedWebSharingSet): Promise<HostedWebSharing> =>
      scoped(actor, async () => {
        await db.$transaction(async (tx) => {
          const [locked] = await tx.$queryRaw<Array<RevisionColumns>>`
            SELECT "publishedRevisionId", "sharedRevisionId" FROM hosted_webs WHERE id=${input.id} AND "userId"=${actor.userId} AND "spaceId"=${actor.spaceId} FOR UPDATE`;
          if (!locked) throw new ORPCError("NOT_FOUND");
          const space = await tx.space.findUnique({
            where: { id: actor.spaceId },
            select: { isDefault: true },
          });
          if (space?.isDefault && (input.visibility === "space" || input.visibility === "people"))
            throw new ORPCError("BAD_REQUEST", {
              message: "A Personal Space has nobody to share with.",
            });
          const members = space?.isDefault ? [] : input.members;
          const people = new Set(
            (
              await tx.spaceMember.findMany({
                where: { spaceId: actor.spaceId, userId: { in: members.map((m) => m.userId) } },
                select: { userId: true },
              })
            ).map((row) => row.userId),
          );
          for (const member of members)
            if (member.userId === actor.userId || !people.has(member.userId))
              throw new ORPCError("BAD_REQUEST", {
                message: "Apps are shared only with other members of their Space.",
              });
          await tx.hostedWeb.updateMany({
            where: where(actor, input.id),
            // The live revision moves with the visibility, so only public apps ever have
            // publishedRevisionId (what the previous release serves to everyone).
            data: {
              visibility: input.visibility,
              spaceRole: input.spaceRole,
              ...liveColumns(input.visibility, liveRevision(locked)),
            },
          });
          await tx.hostedWebMember.deleteMany({
            where: {
              siteId: input.id,
              spaceId: actor.spaceId,
              userId: { notIn: members.map((m) => m.userId) },
            },
          });
          for (const member of members)
            await tx.hostedWebMember.upsert({
              where: { siteId_userId: { siteId: input.id, userId: member.userId } },
              create: {
                siteId: input.id,
                spaceId: actor.spaceId,
                userId: member.userId,
                role: member.role,
              },
              update: { role: member.role },
            });
        });
        return sharing(actor, input.id);
      }),
    /**
     * A viewer-bound address for the frame of an app that is not public. It never carries a
     * session; the document route checks this viewer's access again for every file.
     */
    open: (actor: Actor, id: string) =>
      scoped(actor, async () => {
        const resolved = await resolveHostedWebAccess(db, actor, id);
        const revisionId = resolved?.site.liveRevisionId;
        if (!resolved?.access || !revisionId || !secret) throw new ORPCError("NOT_FOUND");
        const expiresAt = Date.now() + HOSTED_WEB_VIEW_TTL_MS;
        const token = signHostedWebView(secret, {
          siteId: id,
          revisionId,
          userId: actor.userId,
          spaceId: actor.spaceId,
          expiresAt,
        });
        return { path: `/api/web-view/${token}/`, expiresAt: new Date(expiresAt).toISOString() };
      }),
    /**
     * The `user` capability for the exact frame's app: declared by the revision (or draft, for
     * previews), and only for viewers the app knows. Public-only visitors get null.
     */
    viewer: (actor: Actor, target: { id: string; preview: boolean }): Promise<HostedWebViewer | null> =>
      scoped(actor, async () => {
        const { access } = await requireAppCapability(db, actor, target, "user");
        if (!access.identified || !personSecret) return null;
        return {
          isOwner: access.role === "owner",
          role: access.role,
          id: hostedWebPersonId(personSecret, target.id, actor.userId),
        };
      }),
    /** Display names for opaque ids of people who may currently open the app, for `user`. */
    profiles: (
      actor: Actor,
      target: { id: string; preview: boolean; ids: string[] },
    ): Promise<HostedWebProfiles> =>
      scoped(actor, async () => {
        const { site, access } = await requireAppCapability(db, actor, target, "user");
        if (!access.identified || !personSecret || !target.ids.length) return { profiles: [] };
        const wanted = new Set(target.ids);
        const profiles = [];
        for (const person of await hostedWebPeople(db, site)) {
          const id = hostedWebPersonId(personSecret, site.id, person.userId);
          if (wanted.has(id)) profiles.push({ id, name: person.name });
        }
        return { profiles };
      }),
  };
}
