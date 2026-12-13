import { HOSTED_WEB_DB_LIMITS, type HostedWebDbRule, type HostedWebRole } from "@mycellios/contracts";
import { describe, expect, it } from "vitest";
import type { PrismaClient } from "./generated/prisma/client.js";
import { type HostedWebDbScope, hostedWebDocs } from "./hosted-web-docs.js";

type Row = Record<string, unknown>;
/** Just enough of the Prisma hostedWebDoc delegate for the service, with equality filters. */
function fakeDb() {
  const rows: Row[] = [];
  const match = (row: Row, where: Row) =>
    Object.entries(where).every(([key, wanted]) =>
      wanted && typeof wanted === "object" && "not" in (wanted as Row)
        ? row[key] !== (wanted as Row).not
        : row[key] === wanted,
    );
  const pick = (row: Row, select?: Row) =>
    select ? Object.fromEntries(Object.keys(select).map((key) => [key, row[key]])) : { ...row };
  const byDoc = (a: Row, b: Row) => String(a.docId).localeCompare(String(b.docId));
  const model = {
    findFirst: async ({ where, select }: { where: Row; select?: Row }) => {
      const row = rows.find((candidate) => match(candidate, where));
      return row ? pick(row, select) : null;
    },
    findMany: async ({ where, select, take }: { where: Row; select?: Row; take?: number }) =>
      rows.filter((row) => match(row, where)).sort(byDoc).slice(0, take).map((row) => pick(row, select)),
    aggregate: async ({ where }: { where: Row }) => {
      const found = rows.filter((row) => match(row, where));
      return {
        _count: { _all: found.length },
        _sum: { bytes: found.length ? found.reduce((sum, row) => sum + Number(row.bytes), 0) : null },
      };
    },
    count: async ({ where }: { where: Row }) => rows.filter((row) => match(row, where)).length,
    groupBy: async ({ where }: { where: Row }) => {
      const counts = new Map<string, number>();
      for (const row of rows.filter((candidate) => match(candidate, where)))
        counts.set(String(row.collection), (counts.get(String(row.collection)) ?? 0) + 1);
      return [...counts].sort().map(([collection, all]) => ({ collection, _count: { _all: all } }));
    },
    create: async ({ data }: { data: Row }) => {
      rows.push({ ...data });
      return data;
    },
    deleteMany: async ({ where }: { where: Row }) => {
      let count = 0;
      for (let index = rows.length - 1; index >= 0; index--)
        if (match(rows[index]!, where)) {
          rows.splice(index, 1);
          count++;
        }
      return { count };
    },
  };
  const db: Record<string, unknown> = {
    hostedWebDoc: model,
    $queryRaw: async () => [{ bypass: null }],
  };
  db.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(db);
  return { db: db as unknown as PrismaClient, rows };
}

const scope = (
  userId: string,
  role: HostedWebRole,
  rules?: HostedWebDbRule[] | null,
  identified = true,
): HostedWebDbScope => ({
  siteId: "site",
  spaceId: "space",
  preview: false,
  rules,
  viewer: { userId, role, identified },
  personId: (id) => `p-${id}`,
});
const query = (path: string, extra: Record<string, unknown> = {}) => ({
  path,
  where: [],
  orderBy: [],
  limit: 50,
  ...extra,
});

describe("hosted web db documents", () => {
  it("shares documents per app: interact writes, view reads, the author stays opaque", async () => {
    const { db } = fakeDb();
    const docs = hostedWebDocs(db);
    expect(await docs.set(scope("ana", "interact"), "tasks/t1", { title: "Milk" })).toEqual({ path: "tasks/t1", version: 1 });
    const read = await docs.get(scope("bo", "view"), "tasks/t1");
    expect(read.doc).toMatchObject({ id: "t1", path: "tasks/t1", value: { title: "Milk" }, version: 1, author: "p-ana" });
    await expect(docs.set(scope("bo", "view"), "tasks/t2", { title: "x" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(docs.get(scope("bo", "view"), "tasks")).rejects.toMatchObject({ code: "invalid" });
  });

  it("applies declared rules: longest prefix, deny elsewhere, malformed rules deny everything", async () => {
    const { db } = fakeDb();
    const docs = hostedWebDocs(db);
    const rules: HostedWebDbRule[] = [
      { path: "notes", read: "interact", write: "edit" },
      { path: "notes/pinned", read: "view", write: "owner" },
    ];
    await docs.set(scope("own", "owner", rules), "notes/pinned", { text: "hi" });
    await expect(docs.set(scope("ed", "edit", rules), "notes/pinned", { text: "x" })).rejects.toMatchObject({ code: "forbidden" });
    expect((await docs.get(scope("v", "view", rules), "notes/pinned")).doc?.value).toEqual({ text: "hi" });
    await docs.set(scope("ed", "edit", rules), "notes/n1", { text: "e" });
    await expect(docs.get(scope("v", "view", rules), "notes/n1")).rejects.toMatchObject({ code: "forbidden" });
    await expect(docs.set(scope("own", "owner", rules), "other/x", {})).rejects.toMatchObject({ code: "forbidden" });
    await expect(docs.get(scope("own", "owner", null), "notes/n1")).rejects.toMatchObject({ code: "forbidden" });
  });

  it("keeps a self document its author's: others may create but not change or delete it", async () => {
    const { db } = fakeDb();
    const docs = hostedWebDocs(db);
    const rules: HostedWebDbRule[] = [{ path: "posts", read: "view", write: "interact", self: true }];
    await docs.set(scope("ana", "interact", rules), "posts/a", { text: "mine" });
    await expect(docs.update(scope("bo", "edit", rules), "posts/a", { text: "taken" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(docs.delete(scope("bo", "owner", rules), "posts/a")).rejects.toMatchObject({ code: "forbidden" });
    await docs.set(scope("bo", "interact", rules), "posts/b", { text: "bo" });
    expect(await docs.update(scope("ana", "interact", rules), "posts/a", { more: 1 })).toEqual({ path: "posts/a", version: 2 });
    expect((await docs.get(scope("bo", "view", rules), "posts/a")).doc?.value).toEqual({ text: "mine", more: 1 });
  });

  it("lets public visitors read only view paths and never write or reach private data", async () => {
    const { db } = fakeDb();
    const docs = hostedWebDocs(db);
    const rules: HostedWebDbRule[] = [
      { path: "public", read: "view", write: "interact" },
      { path: "members", read: "interact", write: "interact" },
      { path: "people/{self}", read: "view", write: "view" },
    ];
    await docs.set(scope("own", "owner", rules), "public/p", { a: 1 });
    await docs.set(scope("own", "owner", rules), "members/m", { a: 1 });
    const visitor = scope("stranger", "view", rules, false);
    const read = await docs.get(visitor, "public/p");
    expect(read.doc?.value).toEqual({ a: 1 });
    // Public visitors are anonymous to the app: no author ids.
    expect(read.doc?.author).toBeNull();
    expect((await docs.query(visitor, query("public"))).docs).toHaveLength(1);
    await expect(docs.set(visitor, "public/q", {})).rejects.toMatchObject({ code: "forbidden" });
    await expect(docs.get(visitor, "members/m")).rejects.toMatchObject({ code: "forbidden" });
    await expect(docs.get(visitor, "people/{self}/x/y")).rejects.toMatchObject({ code: "forbidden" });
  });

  it("keeps people/{self} private to each viewer", async () => {
    const { db, rows } = fakeDb();
    const docs = hostedWebDocs(db);
    await docs.set(scope("ana", "view"), "people/{self}/notes/n", { text: "ana" });
    await docs.set(scope("bo", "view"), "people/{self}/notes/n", { text: "bo" });
    expect((await docs.get(scope("ana", "view"), "people/{self}/notes/n")).doc?.value).toEqual({ text: "ana" });
    expect((await docs.query(scope("bo", "view"), query("people/{self}/notes"))).docs?.map((doc) => doc.value)).toEqual([
      { text: "bo" },
    ]);
    expect(rows.map((row) => row.personUserId).sort()).toEqual(["ana", "bo"]);
    expect(rows.every((row) => row.collection === "people/{self}/notes")).toBe(true);
  });

  it("refuses stale versions with conflict and counts versions exactly", async () => {
    const { db } = fakeDb();
    const docs = hostedWebDocs(db);
    const ana = scope("ana", "interact");
    expect((await docs.set(ana, "t/1", { n: 1 }, 0)).version).toBe(1);
    await expect(docs.set(ana, "t/1", { n: 2 }, 0)).rejects.toMatchObject({ code: "conflict" });
    expect((await docs.update(ana, "t/1", { n: 2 }, 1)).version).toBe(2);
    await expect(docs.update(ana, "t/1", { n: 3 }, 1)).rejects.toMatchObject({ code: "conflict" });
    await expect(docs.delete(ana, "t/1", 1)).rejects.toMatchObject({ code: "conflict" });
    await expect(docs.update(ana, "t/missing", { n: 1 })).rejects.toMatchObject({ code: "not_found" });
    expect(await docs.delete(ana, "t/1", 2)).toEqual({ path: "t/1", version: 0 });
    expect((await docs.get(ana, "t/1")).doc).toBeNull();
  });

  it("enforces the document, app and per-person limits", async () => {
    const { db, rows } = fakeDb();
    const docs = hostedWebDocs(db);
    const ana = scope("ana", "interact");
    await expect(docs.set(ana, "t/big", { s: "x".repeat(HOSTED_WEB_DB_LIMITS.docBytes) })).rejects.toMatchObject({
      code: "limit",
    });
    for (let i = 0; i < HOSTED_WEB_DB_LIMITS.personDocs; i++)
      rows.push({ siteId: "site", spaceId: "space", preview: false, personUserId: "ana", path: `people/{self}/n/${i}`, docId: `${i}`, collection: "people/{self}/n", bytes: 1, version: 1 });
    await expect(docs.set(ana, "people/{self}/n/more", {})).rejects.toMatchObject({ code: "limit" });
    expect((await docs.set(scope("bo", "view"), "people/{self}/n/1", {})).version).toBe(1);
    for (let i = rows.length; i < HOSTED_WEB_DB_LIMITS.docs; i++)
      rows.push({ siteId: "site", spaceId: "space", preview: false, personUserId: null, path: `f/${i}`, docId: `${i}`, collection: "f", bytes: 1, version: 1 });
    await expect(docs.set(ana, "t/one-more", {})).rejects.toMatchObject({ code: "limit" });
    // Replacing an existing document does not count twice.
    expect((await docs.set(ana, "f/5000", { again: true })).version).toBe(2);
  });

  it("filters, sorts and limits queries, and reports an unchanged answer by etag", async () => {
    const { db } = fakeDb();
    const docs = hostedWebDocs(db);
    const ana = scope("ana", "interact");
    await docs.set(ana, "tasks/a", { n: 3, done: false });
    await docs.set(ana, "tasks/b", { n: 1, done: false });
    await docs.set(ana, "tasks/c", { n: 2, done: true });
    await docs.set(ana, "other/z", { n: 0, done: false });
    const open = query("tasks", { where: [{ field: "done", op: "==", value: false }], orderBy: [{ field: "n", direction: "desc" }] });
    const first = await docs.query(ana, open);
    expect(first.docs?.map((doc) => doc.id)).toEqual(["a", "b"]);
    expect((await docs.query(ana, query("tasks", { limit: 2 }))).docs?.map((doc) => doc.id)).toEqual(["a", "b"]);
    const again = await docs.query(ana, { ...open, etag: first.etag });
    expect(again).toEqual({ etag: first.etag, unchanged: true });
    await docs.update(ana, "tasks/c", { done: false });
    const changed = await docs.query(ana, { ...open, etag: first.etag });
    expect(changed.unchanged).toBeUndefined();
    expect(changed.docs?.map((doc) => doc.id)).toEqual(["a", "c", "b"]);
    const doc = await docs.get(ana, "tasks/a");
    expect(await docs.get(ana, "tasks/a", doc.etag)).toEqual({ etag: doc.etag, unchanged: true });
  });

  it("summarizes shared collections and counts private documents without listing them", async () => {
    const { db } = fakeDb();
    const docs = hostedWebDocs(db);
    await docs.set(scope("ana", "interact"), "tasks/a", {});
    await docs.set(scope("ana", "interact"), "tasks/b", {});
    await docs.set(scope("bo", "view"), "people/{self}/x/y", {});
    const summary = await docs.summary({ siteId: "site", spaceId: "space", preview: false });
    expect(summary).toMatchObject({ docs: 3, collections: [{ path: "tasks", docs: 2 }], personalDocs: 1 });
  });
});
