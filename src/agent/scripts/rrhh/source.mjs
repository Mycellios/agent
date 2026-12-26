import { readModelEvidence } from "./receipt.mjs";
// Only operator-provided credentials with SELECT privileges. Never load the app's environment.
import { digest } from "./review.mjs";
import { createRequire } from "node:module";

export async function collect(db, {userId, spaceId}, {start, end}, observation) {
  if (![userId,spaceId].every(x => typeof x === "string" && x.trim())) throw Error("Falta el ámbito");
  const scope = [userId, spaceId];
  const window = [...scope, start, end];
  const scoped = '"userId"=$1 AND "spaceId"=$2';
  const period = '"createdAt">=$3 AND "createdAt"<$4';
  const rows = async (sql, args) => (await db.query(sql, args)).rows;
  await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    const agents = await rows(`SELECT id, "modelProvider", "modelId", "thinkingLevel", "updatedAt",
      EXISTS (SELECT 1 FROM runs r WHERE r."botId"=bots.id AND r."userId"=$1 AND r."spaceId"=$2
        AND r.status NOT IN ('completed','failed','cancelled')) AS busy
      FROM bots WHERE ${scoped} AND "archivedAt" IS NULL ORDER BY id`, scope);
    // Only return owners. Keep task contents, inbox titles and dependency IDs in SQL.
    const work = await rows(`WITH owned AS (
        SELECT id,"botId","parentTaskId","delegationRootId",dependencies,
          (paused OR "workStopPending" OR status NOT IN ('completed','failed','cancelled')
           OR coalesce("delegationState",status) NOT IN ('completed','failed','cancelled')
           OR ("parentTaskId" IS NOT NULL AND "returnedToParentAt" IS NULL)) AS pending
        FROM tasks WHERE ${scoped}
      ), refs AS (
        SELECT unnest(coalesce(dependencies,ARRAY[]::text[]) ||
          ARRAY["parentTaskId","delegationRootId"]) AS id FROM owned WHERE pending
      )
      SELECT "botId" FROM owned WHERE pending
      UNION SELECT o."botId" FROM owned o JOIN refs r ON r.id=o.id
      UNION SELECT "botId" FROM task_inbox WHERE ${scoped} AND "archivedAt" IS NULL`,scope);
    const pendingOwners=new Set(work.map(row=>row.botId));
    for (const agent of agents) agent.internalWork=pendingOwners.has(agent.id);
    // Select only ownership, never credentials, addresses or conversation content.
    const bindings=await rows(`SELECT "botId" FROM hosted_web_agents WHERE ${scoped}
      UNION SELECT "botId" FROM messaging_identities WHERE ${scoped}
      UNION SELECT "botId" FROM messaging_installations WHERE ${scoped}
      UNION SELECT "botId" FROM external_conversations WHERE ${scoped}
      UNION SELECT "botId" FROM whatsapp_links WHERE ${scoped} AND "removedAt" IS NULL
      UNION SELECT "botId" FROM bot_mcp_servers WHERE ${scoped}
      UNION SELECT "botId" FROM mico_script_tokens WHERE ${scoped}
      UNION SELECT "botId" FROM mico_routine_tokens WHERE ${scoped} AND "expiresAt">CURRENT_TIMESTAMP
      UNION SELECT "botId" FROM mico_api_keys WHERE ${scoped} AND "expiresAt">CURRENT_TIMESTAMP
      UNION SELECT "controlBotId" FROM computers WHERE ${scoped} AND "controlBotId" IS NOT NULL
      UNION SELECT "executionBotId" FROM computers WHERE ${scoped} AND "executionBotId" IS NOT NULL`,scope);
    const bound=new Set(bindings.map(row=>row.botId));
    for (const agent of agents) agent.externalBinding=bound.has(agent.id);
    // Include archived owners to detect assignments left behind after a merger.
    const tickets = await rows(`SELECT t.id,t."assigneeBotId" AS owner FROM tickets t
      JOIN bots b ON b.id=t."assigneeBotId" AND b."spaceId"=t."spaceId"
      WHERE b."userId"=$1 AND t."spaceId"=$2 AND t.status<>'closed' ORDER BY t.id`,scope);
    const board = new Map();
    for (const {id,owner} of tickets) {
      if (!board.has(owner)) board.set(owner,[]);
      board.get(owner).push(digest([userId,spaceId,id]));
    }
    for (const agent of agents) agent.boardTickets=board.get(agent.id) ?? [];
    const usage = await rows(`WITH calls AS (
        SELECT "botId", provider, model, "costUsd", "costSource",
          currency='usd' AND "costUsd">=0 AND "costUsd"<'Infinity'::float8 AND
          ("costSource" IN ('provider-reported','pi-catalog-estimate') OR
           ("costUsd"=0 AND "usageSource" IN ('provider-rejected','not-started'))) AS priced,
          "costUsd" IS NULL AND "pricingSnapshot"->>'antseedReceiptState'='pending' AS pending
        FROM usage_records WHERE ${scoped} AND ${period})
      SELECT "botId", count(*)::int AS calls,
        (count(*) FILTER (WHERE priced IS NOT TRUE))::int AS unknown,
        (count(*) FILTER (WHERE pending))::int AS pending,
        coalesce(sum("costUsd"::numeric) FILTER (WHERE priced AND "costSource"='pi-catalog-estimate'),0)::text AS estimated,
        (count(*) FILTER (WHERE priced AND "costSource"='pi-catalog-estimate'))::int AS estimates,
        coalesce(sum("costUsd"::numeric) FILTER (WHERE priced AND "costSource"='provider-reported'
          AND calls.provider=b."modelProvider" AND calls.model=b."modelId"),0)::text AS "currentModelConfirmed",
        coalesce(sum("costUsd"::numeric) FILTER (WHERE priced AND "costSource" IS DISTINCT FROM 'pi-catalog-estimate'),0)::text AS confirmed
      FROM calls LEFT JOIN bots b ON b.id=calls."botId" AND b."userId"=$1 AND b."spaceId"=$2
        AND b."archivedAt" IS NULL
      GROUP BY "botId" ORDER BY "botId"`, window);
    const results = await rows(`SELECT "botId", "routineId",
        (count(*) FILTER (WHERE status='completed'))::int AS completed,
        (count(*) FILTER (WHERE status='failed'))::int AS failed,
        (count(*) FILTER (WHERE status='cancelled'))::int AS cancelled,
        (count(*) FILTER (WHERE status NOT IN ('completed','failed','cancelled')))::int AS open
      FROM runs WHERE ${scoped} AND ${period} GROUP BY "botId","routineId" ORDER BY "botId","routineId"`, window);
    const routineSelect = `SELECT id,"botId","updatedAt", ("createdByTokenId" IS NULL AND
      coalesce("createdByTokenName",'') IN ('mycellios:pending-review','mycellios:morning-brief',
      'mycellios:open-loops','mycellios:proactive-look')) AS managed`;
    const routines = await rows(`${routineSelect} FROM routines WHERE ${scoped} AND active ORDER BY id`, scope);
    const observed = {};
    if (["model-receipt","model-link"].includes(observation?.kind))
      observed.evidence=await readModelEvidence(db,userId,spaceId,observation.effectId,observation.kind==="model-link");
    if (observation?.kind==="pausar") {
      observed.routine = (await rows(`${routineSelect},active FROM routines
        WHERE ${scoped} AND "botId"=$3 AND id=$4`,[...scope,observation.id,observation.routine]))[0];
    } else if (["retirar","fusionar"].includes(observation?.kind)) {
      observed.remainingBinding=bound.has(observation.id);
      observed.remainingWork=pendingOwners.has(observation.id);
      observed.remainingTickets=board.get(observation.id) ?? [];
      observed.archive = (await rows(`SELECT id,"archivedAt" FROM bots
        WHERE ${scoped} AND id=$3 AND "archivedAt" IS NOT NULL`,[...scope,observation.id]))[0];
    }
    await db.query("COMMIT");
    return {agents, usage, results, routines, ...observed};
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export async function readWeekly(scope, week, observation) {
  const connectionString = process.env.RRHH_READONLY_URL;
  if (!connectionString) throw Error("Falta conexión de lectura");
  const { Client } = createRequire(import.meta.url)("pg");
  const db = new Client({connectionString, connectionTimeoutMillis:5000, statement_timeout:15000});
  await db.connect();
  try { return await collect(db, scope, week, observation); }
  finally { await db.end(); }
}
