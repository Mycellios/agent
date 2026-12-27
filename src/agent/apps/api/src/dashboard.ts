import { randomUUID } from "node:crypto";
import { PanelDraft, PanelLayout, type PanelSnapshot, type PanelSync, type Actor, type DashboardReference } from "@mycellios/contracts";
import { IsolationError, visibleDashboard, Prisma, type PrismaClient } from "@mycellios/db";

export async function hasDashboard(db: PrismaClient, actor: Actor) {
  const rows = await db.$queryRaw<{ present: boolean }[]>(Prisma.sql`
    SELECT EXISTS (SELECT 1 ${visibleDashboard(actor)}) AS present`);
  return rows[0]?.present === true;
}

export async function listDashboard(
  db: Pick<PrismaClient, "$queryRaw">,
  actor: Actor,
  familyId?: string,
) {
  type Row = Omit<DashboardReference, "createdAt"> & { createdAt: Date };
  const rows = await db.$queryRaw<Row[]>(Prisma.sql`
    WITH latest AS (
      SELECT DISTINCT ON (COALESCE(a."rootArtifactId", a.id))
        COALESCE(a."rootArtifactId", a.id) AS "familyId", a.id, a.version, a."botId",
        a."createdAt", a."clientNonce", t.id AS "threadId", t."taskBotId" IS NOT NULL AS task
      ${visibleDashboard(actor)}
      ORDER BY COALESCE(a."rootArtifactId", a.id), a.version DESC
    )
    SELECT id, version, "botId", "threadId", "familyId", task, "createdAt",
      CASE WHEN "clientNonce" LIKE 'mico-panel:messages:%' THEN
        (SELECT count(*)::int FROM messages m WHERE m."threadId" = latest."threadId" AND m.role IN ('user','bot'))
      WHEN "clientNonce" LIKE 'mico-panel:completed_runs:%' THEN
        (SELECT count(*)::int FROM runs r WHERE r."threadId" = latest."threadId"
          AND r."botId" = latest."botId" AND r."spaceId" = ${actor.spaceId}
          AND r."userId" = ${actor.userId} AND r.status = 'completed')
      WHEN "clientNonce" LIKE 'mico-panel:open_tasks:%' THEN
        (SELECT count(*)::int FROM threads q WHERE q."spaceId"=${actor.spaceId} AND q."userId"=${actor.userId}
         AND q."taskBotId"=latest."botId" AND q."projectKey"='mico:' || latest."botId"
         AND q."archivedAt" IS NULL AND q."deleteAfter" IS NULL AND q."groupId" IS NULL
         AND q."memberUserId" IS NULL AND q."externalConversationId" IS NULL)
      WHEN "clientNonce" LIKE 'mico-panel:model_usage:%' THEN
        (SELECT count(*)::int FROM usage_records u JOIN runs r ON r.id=u."runId"
          WHERE u."spaceId"=${actor.spaceId} AND u."userId"=${actor.userId} AND u."botId"=latest."botId"
          AND r."spaceId"=u."spaceId" AND r."botId"=u."botId" AND r."userId"=u."userId" AND r."threadId"=latest."threadId")
      END AS "liveValue"
    FROM latest ${familyId ? Prisma.sql`WHERE "familyId"=${familyId}` : Prisma.empty} ORDER BY "createdAt" DESC, id DESC LIMIT 60`);
  return rows.map((row) => ({
    ...row,
    createdAt: row.createdAt.toISOString(),
  }));
}

export async function syncDashboard(
  db: PrismaClient,
  actor: Actor,
  input: PanelSync,
): Promise<PanelSnapshot> {
  // A new version inserts a foreign key to the family root. Keep it from
  // advancing between the successful-send check and the draft revision CAS.
  if (input.kind === "draft" && input.write?.clearVersion !== undefined) {
    return db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM artifacts WHERE id=${input.familyId} AND "spaceId"=${actor.spaceId} AND "userId"=${actor.userId} FOR UPDATE`;
      return syncPanel(tx, actor, input);
    });
  }
  return syncPanel(db, actor, input);
}

async function syncPanel(
  db: Pick<PrismaClient, "$queryRaw" | "dashboardState" | "dashboardDraft">,
  actor: Actor,
  input: PanelSync,
): Promise<PanelSnapshot> {
  const owner = { spaceId: actor.spaceId, userId: actor.userId };
  const draft = input.kind === "draft";
  const target = { ...owner, familyId: draft ? input.familyId : "" };
  const visible =
    draft || input.write ? await listDashboard(db, actor, draft ? input.familyId : undefined) : [];
  if (draft && !visible.length) throw new IsolationError();
  if (!draft && input.write) {
    const { order, sizes, main } = input.write.value;
    const allowed = new Set(visible.map((i) => i.familyId));
    if ([...order, ...Object.keys(sizes), ...(main ? [main] : [])].some((id) => !allowed.has(id)))
      throw new IsolationError();
  }
  const read = async () =>
    draft
      ? db.dashboardDraft.findFirst({ where: target })
      : db.dashboardState.findFirst({ where: owner });
  const row = await read();
  const snapshot = (r: typeof row, conflict: boolean): PanelSnapshot => ({
    revision: r?.revision ?? 0,
    conflict,
    value: r ? (draft ? PanelDraft : PanelLayout).parse(r.value) : null,
  });
  if (!input.write) return snapshot(row, false);
  const { revision, value } = input.write;
  if (
    (row?.revision ?? 0) !== revision ||
    (draft &&
      input.write.clearVersion !== undefined &&
      (!row || visible[0]?.version !== input.write.clearVersion))
  )
    return snapshot(row, true);
  const data = { value, revision: revision + 1 };
  const where = { id: row?.id, revision, ...owner };
  const result = row
    ? draft
      ? await db.dashboardDraft.updateMany({ where, data })
      : await db.dashboardState.updateMany({ where, data })
    : draft
      ? await db.dashboardDraft.createMany({
          data: [{ ...target, ...data, id: randomUUID() }],
          skipDuplicates: true,
        })
      : await db.dashboardState.createMany({
          data: [{ ...owner, ...data, id: randomUUID() }],
          skipDuplicates: true,
        });
  return result.count === 1 ? { ...data, conflict: false } : snapshot(await read(), true);
}
