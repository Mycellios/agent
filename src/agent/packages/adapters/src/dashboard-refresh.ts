import { randomUUID } from "node:crypto";
import type { ConnectorProvider } from "@mycellios/adapter-kit";
import { PanelSource } from "@mycellios/contracts";
import {
  connectorToolRequiresApproval,
  resolveActionApprovalDetail,
  type ActionApprovalRule,
} from "@mycellios/core";
import {
  IsolationError,
  listApprovalRules,
  Prisma,
  type PrismaClient,
  runAsTenant,
  visibleDashboard,
} from "@mycellios/db";
import { z } from "zod";
import { dashboardOperations } from "./installed-connectors.js";

type Owner = { spaceId: string; userId: string };
const reading = z.object({
  source: PanelSource,
  last: z.number().nullable(),
  at: z.string().nullable(),
});

export async function dashboardSources(db: PrismaClient, actor: Owner) {
  const scope = { spaceId: actor.spaceId, userId: actor.userId };
  const rules = (await listApprovalRules(db, scope)) as ActionApprovalRule[];
  const installs = await db.capabilityInstall.findMany({ where: { ...scope, kind: "api" } });
  const ids = installs.flatMap((install) => (install.secretId ? [install.secretId] : []));
  const available = new Set(
    ids.length
      ? (
          await db.secret.findMany({
            where: { ...scope, id: { in: ids } },
            select: { id: true },
          })
        ).map((row) => row.id)
      : [],
  );
  return installs
    .filter((install) => !install.secretId || available.has(install.secretId))
    .flatMap((install) =>
      dashboardOperations(install)
        .filter((op) =>
          [op.tool, op.alias].every(
            (toolName) =>
              !connectorToolRequiresApproval(toolName, true) &&
              [undefined, "installed"].every(
                (connectorKind) =>
                  resolveActionApprovalDetail({
                    toolName,
                    connectorKind,
                    readOnly: true,
                    rules,
                    site: new URL(install.source).hostname,
                  }).decision === "allow",
              ),
          ),
        )
        .map(({ install, tool, label, signature }) => ({ install, tool, label, signature })),
    );
}

async function authorize(db: PrismaClient, owner: Owner, familyId: string, source: PanelSource) {
  const [panel] = await db.$queryRaw<{ botId: string; id: string }[]>(Prisma.sql`
    SELECT a."botId",a.id ${visibleDashboard(owner)} AND COALESCE(a."rootArtifactId",a.id)=${familyId}
    AND EXISTS (SELECT 1 FROM space_members m WHERE m."spaceId"=a."spaceId" AND m."userId"=a."userId")
    ORDER BY a.version DESC LIMIT 1`);
  if (
    !panel ||
    !(await dashboardSources(db, owner)).some(
      (candidate) =>
        candidate.tool === source.tool &&
        candidate.install === source.install &&
        candidate.signature === source.signature,
    )
  )
    throw new IsolationError();
  return panel;
}

export async function scheduleDashboard(
  db: PrismaClient,
  actor: Owner,
  input: { familyId: string; source: PanelSource | null },
) {
  const where = { spaceId: actor.spaceId, userId: actor.userId, familyId: input.familyId };
  const previous = await db.dashboardItem.findFirst({ where });
  if (previous && !reading.safeParse(previous.value).success) throw new IsolationError();
  if (!input.source) {
    if (previous) await db.dashboardItem.deleteMany({ where: { ...where, id: previous.id, revision: previous.revision } });
    return { ok: true };
  }
  const source = PanelSource.parse(input.source);
  await authorize(db, actor, input.familyId, source);
  const data = {
    value: { source, last: null, at: null },
    nextRunAt: new Date(),
    failures: 0,
    leaseId: null,
    leaseUntil: null,
  };
  if (previous)
    await db.dashboardItem.update({
      where: { id: previous.id, revision: previous.revision },
      data: { ...data, revision: { increment: 1 } },
    });
  else await db.dashboardItem.create({ data: { id: randomUUID(), ...where, ...data } });
  return { ok: true };
}

export async function dashboardReadings(db: PrismaClient, actor: Owner) {
  const rows = await db.dashboardItem.findMany({
    where: { spaceId: actor.spaceId, userId: actor.userId },
  });
  return rows.filter((row) => reading.safeParse(row.value).success).map((row) => ({
    ...reading.parse(row.value),
    familyId: row.familyId,
    failed: row.failures > 0,
    paused: !row.nextRunAt,
  }));
}

export function extractDashboardNumber(result: unknown, path: string) {
  if (Buffer.byteLength(JSON.stringify(result) ?? "") > 65536) throw Error("Result too large");
  const response = z
    .object({
      error: z.undefined().optional(),
      isError: z.undefined().optional(),
      truncated: z.undefined().optional(),
      data: z.unknown(),
    })
    .parse(result);
  let value: unknown = response.data;
  for (const part of path.split(".")) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, part))
      throw Error("Missing field");
    value = (value as Record<string, unknown>)[part];
  }
  return z.number().finite().parse(value);
}

async function claim(db: PrismaClient, row: Owner & { id: string }) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${row.userId}))::text`;
    const now = new Date();
    if (
      (await tx.dashboardItem.count({ where: { userId: row.userId, leaseUntil: { gt: now } } })) >=
      2
    )
      return;
    const leaseId = randomUUID();
    const result = await tx.dashboardItem.updateMany({
      where: {
        id: row.id,
        nextRunAt: { lte: now },
        OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }],
      },
      data: { leaseId, leaseUntil: new Date(now.getTime() + 60000) },
    });
    if (result.count) return leaseId;
  });
}

async function refresh(
  db: PrismaClient,
  connector: ConnectorProvider,
  job: Owner & { id: string },
) {
  const leaseId = await claim(db, job);
  if (!leaseId) return;
  const owner = { userId: job.userId, spaceId: job.spaceId };
  const row = await db.dashboardItem.findFirst({ where: { id: job.id, leaseId } });
  if (!row) return;
  const where = { id: row.id, revision: row.revision, leaseId, leaseUntil: { gt: new Date() } };
  const signal = AbortSignal.timeout(55000);
  try {
    const value = reading.parse(row.value);
    const { source } = value;
    const read = async () => {
      const panel = await authorize(db, owner, row.familyId, source);
      signal.throwIfAborted();
      if (!(await db.dashboardItem.count({ where }))) throw new IsolationError();
      const route = {
        connectorId: "installed",
        resourceId: source.install,
        toolName: source.tool,
        resourceRevision: "dashboard:" + source.signature,
      };
      let last: number | undefined;
      for await (const event of connector.execute(
        { tool: source.tool, args: source.args, executionId: leaseId, route },
        { ...owner, operationId: leaseId, traceId: leaseId, botId: panel.botId, signal },
      )) {
        if (event.type === "error") throw Error("Read failed");
        if (event.type === "result") last = extractDashboardNumber(event.data, source.path);
      }
      if (last === undefined) throw Error("No result");
      const latest = await authorize(db, owner, row.familyId, source);
      if (latest.id !== panel.id) throw Error("Version changed");
      return last;
    };
    const last = await runAsTenant(owner, () =>
      Promise.race([
        read(),
        new Promise<never>((_, reject) =>
          signal.addEventListener("abort", () => reject(Error("Timed out")), { once: true }),
        ),
      ]),
    );
    await db.dashboardItem.updateMany({
      where: { ...where, leaseUntil: { gt: new Date() } },
      data: {
        value: { source, last, at: new Date().toISOString() },
        leaseId: null,
        leaseUntil: null,
        failures: 0,
        nextRunAt: new Date(Date.now() + source.minutes * 60000),
      },
    });
  } catch (error) {
    const minutes = reading.safeParse(row.value).data?.source.minutes ?? 1440;
    await db.dashboardItem.updateMany({
      where: { ...where, leaseUntil: { gt: new Date() } },
      data: {
        failures: { increment: 1 },
        leaseId: null,
        leaseUntil: null,
        nextRunAt:
          error instanceof IsolationError
            ? null
            : new Date(
                Date.now() + 60000 * Math.min(1440, minutes * 2 ** Math.min(8, row.failures + 1)),
              ),
      },
    });
  }
}

// Called by the worker in system context. Each read runs with the owner's current RLS.
export async function refreshDashboards(db: PrismaClient, connector: ConnectorProvider) {
  const now = new Date();
  const jobs = await db.dashboardItem.findMany({
    where: { nextRunAt: { lte: now }, OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
    orderBy: { nextRunAt: "asc" },
    select: { id: true, userId: true, spaceId: true },
    take: 12,
  });
  await Promise.all(jobs.map((job) => refresh(db, connector, job)));
}
