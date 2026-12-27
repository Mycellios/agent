import { PGlite } from "@electric-sql/pglite";
import type { Actor } from "@mycellios/contracts";
import type { Prisma, PrismaClient } from "@mycellios/db";
import { describe, expect, it } from "vitest";
import { hasDashboard, listDashboard } from "./dashboard.js";

describe("owner dashboard index", () => {
  it("selects only current versions in the originating private chat, with live thread totals", async () => {
    const pg = new PGlite();
    try {
      await pg.exec(`
        CREATE TABLE bots (id text, "spaceId" text, "userId" text, "archivedAt" timestamp);
        CREATE TABLE threads (id text, "spaceId" text, "userId" text, "botId" text, "taskBotId" text,
          "projectKey" text, "archivedAt" timestamp, "deleteAfter" timestamp, "memberUserId" text,
          "groupId" text, "externalConversationId" text);
        CREATE TABLE runs (id text, "spaceId" text, "userId" text, "botId" text, "threadId" text, status text);
        CREATE TABLE usage_records ("spaceId" text,"userId" text,"botId" text,"runId" text);
        CREATE TABLE messages ("threadId" text, role text);
        CREATE TABLE artifacts (id text, "spaceId" text, "userId" text, "botId" text, "runId" text,
          "clientNonce" text, version int, "rootArtifactId" text, "createdAt" timestamptz DEFAULT now(),
          "groupId" text, "memberUserId" text);
        INSERT INTO bots VALUES ('b','s','u');
        INSERT INTO threads VALUES ('t','s','u',null,'b','mico:b');
        INSERT INTO runs VALUES ('r','s','u','b','t','completed');
        INSERT INTO messages VALUES ('t','user'),('t','bot'),('t','system'),('elsewhere','user');
        INSERT INTO artifacts VALUES ('card','s','u','b','r','mico-panel:static:card',1,null),
          ('next','s','u','b','r','mico-panel:messages:next',2,'card'),
          ('runs','s','u','b','r','mico-panel:completed_runs:runs',1,null),
          ('upload','s','u','b',null,'mico-panel:messages:upload',1,null),
          ('other','s','u','b','r',null,1,null);
      `);
      const db = {
        $queryRaw: async (sql: Prisma.Sql) =>
          (await pg.query(sql.text, sql.values)).rows,
      } as unknown as PrismaClient;
      const actor = { spaceId: "s", userId: "u" } as Actor;
      expect(await hasDashboard(db, actor)).toBe(true);
      expect(await listDashboard(db, actor)).toEqual([
        expect.objectContaining({ id: "runs", liveValue: 1 }),
        expect.objectContaining({
          id: "next",
          familyId: "card",
          task: true,
          threadId: "t",
          liveValue: 2,
        }),
      ]);
      await pg.exec(`
        INSERT INTO usage_records VALUES ('s','u','b','r'),('s','other','b','r'),('s','u','b','foreign');
        INSERT INTO artifacts VALUES ('usage','s','u','b','r','mico-panel:model_usage:usage',1,null),
          ('tasks','s','u','b','r','mico-panel:open_tasks:tasks',1,null);`);
      for (const id of ["tasks", "usage"]) {
        expect(await listDashboard(db, actor, id)).toEqual([
          expect.objectContaining({ id, liveValue: 1 }),
        ]);
      }
      expect(await listDashboard(db, { ...actor, userId: "other" })).toEqual(
        [],
      );
      expect(await hasDashboard(db, { ...actor, spaceId: "other" })).toBe(
        false,
      );
      await pg.exec(`
        INSERT INTO threads VALUES ('routine','s','u',null,'b','routine:q');
        INSERT INTO runs VALUES ('tick','s','u','b','routine','completed');
        INSERT INTO artifacts VALUES ('updated','s','u','b','tick','mico-panel:routine:tick',3,'card');`);
      expect(await listDashboard(db, actor, "card")).toEqual([
        expect.objectContaining({ id: "updated", threadId: "t", version: 3 }),
      ]);
      await pg.exec('UPDATE threads SET "archivedAt" = now()');
      expect(await listDashboard(db, actor)).toEqual([]);
    } finally {
      await pg.close();
    }
  });
});
