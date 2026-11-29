import { describe, expect, it } from "vitest";
import { hostedWebDbService } from "./db.js";
import { hostedWebPersonId } from "./view-token.js";

const REVISION = "00000000-0000-4000-8000-000000000001";
const SITE = "00000000-0000-4000-8000-0000000000aa";
const html = { path: "index.html", base64: "" };
type Row = Record<string, unknown>;

/**
 * resolveHostedWebAccess and the revision read answer from `facts`, which a test changes between
 * calls; hostedWebDoc keeps rows in memory with equality filters.
 */
function fakeDb(facts: { access: Row; bundle: unknown }) {
  const rows: Row[] = [];
  const match = (row: Row, where: Row) => Object.entries(where).every(([key, wanted]) => row[key] === wanted);
  const pick = (row: Row, select?: Row) =>
    select ? Object.fromEntries(Object.keys(select).map((key) => [key, row[key]])) : { ...row };
  const db: Record<string, unknown> = {
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join("?");
      if (sql.includes("viewerInSpace"))
        return [
          {
            id: SITE,
            slug: "synthetic",
            userId: "owner",
            spaceId: "space",
            visibility: "space",
            spaceRole: "view",
            liveRevisionId: REVISION,
            viewerInSpace: true,
            ownerInSpace: true,
            memberRole: null,
            ...facts.access,
          },
        ];
      if (sql.includes("r.bundle")) return [{ bundle: facts.bundle }];
      if (sql.includes("current_setting")) return [{ bypass: null }];
      return [];
    },
    hostedWebDoc: {
      findFirst: async ({ where, select }: { where: Row; select?: Row }) => {
        const row = rows.find((candidate) => match(candidate, where));
        return row ? pick(row, select) : null;
      },
      findMany: async ({ where, select }: { where: Row; select?: Row }) =>
        rows.filter((row) => match(row, where)).map((row) => pick(row, select)),
      aggregate: async ({ where }: { where: Row }) => {
        const found = rows.filter((row) => match(row, where));
        return { _count: { _all: found.length }, _sum: { bytes: found.reduce((n, row) => n + Number(row.bytes), 0) } };
      },
      create: async ({ data }: { data: Row }) => rows.push({ ...data }),
      deleteMany: async ({ where }: { where: Row }) => {
        const before = rows.length;
        rows.splice(0, rows.length, ...rows.filter((row) => !match(row, where)));
        return { count: before - rows.length };
      },
    },
  };
  db.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(db);
  return { db: db as never, rows };
}

const actor = (userId: string, spaceId = "space") => ({ userId, spaceId }) as never;
const target = { id: SITE, preview: false };

describe("hosted web db service", () => {
  it("rechecks the role on every call, so a lowered role stops writes at once", async () => {
    const facts = { access: { memberRole: "interact" } as Row, bundle: { capabilities: ["db"], files: [html] } };
    const { db, rows } = fakeDb(facts);
    const service = hostedWebDbService(db, { personSecret: "synthetic-person-secret" });
    expect(await service.set(actor("ana"), { ...target, path: "tasks/t1", value: { title: "Milk" } })).toEqual({
      path: "tasks/t1",
      version: 1,
    });
    // Shared rows belong to the app's Space; the author is stored for `self` and shown opaquely.
    expect(rows[0]).toMatchObject({ siteId: SITE, spaceId: "space", personUserId: null, authorUserId: "ana" });
    const read = await service.get(actor("ana"), { ...target, path: "tasks/t1" });
    expect(read.doc?.author).toBe(hostedWebPersonId("synthetic-person-secret", SITE, "ana"));
    facts.access = { memberRole: null };
    await expect(service.set(actor("ana"), { ...target, path: "tasks/t1", value: {} })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect((await service.get(actor("ana"), { ...target, path: "tasks/t1" })).doc?.value).toEqual({ title: "Milk" });
    facts.access = { visibility: "private" };
    await expect(service.get(actor("ana"), { ...target, path: "tasks/t1" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("answers public visitors only for view paths and never lets them write", async () => {
    const facts = {
      access: { visibility: "public", viewerInSpace: false },
      bundle: {
        capabilities: ["db"],
        dbRules: [
          { path: "scores", read: "view", write: "interact" },
          { path: "members", read: "interact", write: "interact" },
        ],
        files: [html],
      },
    };
    const { db } = fakeDb(facts);
    const service = hostedWebDbService(db, { personSecret: "s" });
    const visitor = actor("stranger", "elsewhere");
    expect((await service.query(visitor, { ...target, path: "scores", where: [], orderBy: [], limit: 10 })).docs).toEqual([]);
    await expect(service.set(visitor, { ...target, path: "scores/s", value: {} })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(service.get(visitor, { ...target, path: "members/m" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(service.get(visitor, { ...target, path: "people/{self}/a/b" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(service.summary(visitor, target)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("refuses apps whose revision did not declare db, and maps conflicts", async () => {
    const facts = { access: { userId: "ana" } as Row, bundle: { capabilities: ["storage"], files: [html] } };
    const { db } = fakeDb(facts);
    const service = hostedWebDbService(db);
    await expect(service.get(actor("ana"), { ...target, path: "tasks/t1" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    facts.bundle = { capabilities: ["db"], files: [html] };
    await service.set(actor("ana"), { ...target, path: "tasks/t1", value: {} });
    await expect(service.set(actor("ana"), { ...target, path: "tasks/t1", value: {}, ifVersion: 0 })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });
});
