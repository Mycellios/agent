import { describe, expect, it } from "vitest";
import { hostedWebSelfService } from "./self.js";

const REVISION = "00000000-0000-4000-8000-000000000001";
const SITE = "00000000-0000-4000-8000-0000000000aa";
type Row = Record<string, unknown>;

/** resolveHostedWebAccess, the lock and the live revision read from `facts`. */
function fakeDb(facts: {
  access: Row;
  bundle: unknown;
  revision?: Row;
  latest?: Row;
}) {
  const revision = facts.revision ?? {
    id: REVISION,
    siteId: SITE,
    number: 1,
    digest: "a".repeat(64),
    title: "Panel",
    summary: "",
    bundle: facts.bundle,
  };
  const created: Row[] = [];
  const updates: Row[] = [];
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
      if (sql.includes("FOR UPDATE"))
        return [
          {
            publishedRevisionId: null,
            sharedRevisionId: REVISION,
          },
        ];
      return [];
    },
    hostedWebRevision: {
      findFirst: async ({ where }: { where: Row }) => {
        if (where.id) return where.id === revision.id ? revision : null;
        return facts.latest ?? revision;
      },
      create: async ({ data }: { data: Row }) => {
        created.push(data);
        return data;
      },
    },
    hostedWeb: {
      update: async ({ data }: { data: Row }) => {
        updates.push(data);
        return data;
      },
    },
  };
  db.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(db);
  return { db: db as never, created, updates };
}

const actor = (userId: string, spaceId = "space") => ({ userId, spaceId }) as never;
const bundle = { capabilities: ["self", "db"], files: [{ path: "index.html", base64: "PGgxPmhpPC9oMT4=" }] };
const input = {
  id: SITE,
  baseRevision: 1,
  files: [{ path: "index.html", content: "<h1>new</h1>" }],
};

describe("hosted web self service", () => {
  it("saves an interactor's page as a new live revision and keeps the grants", async () => {
    const facts = { access: { memberRole: "interact" } as Row, bundle };
    const { db, created, updates } = fakeDb(facts);
    const service = hostedWebSelfService(db);
    expect(await service.save(actor("ana"), input)).toEqual({ revision: 2 });
    expect(created[0]).toMatchObject({ siteId: SITE, userId: "owner", spaceId: "space", number: 2 });
    const saved = created[0]!.bundle as { capabilities: string[]; files: Array<{ path: string }> };
    expect(saved.capabilities).toEqual(["db", "self"]);
    expect(saved.files.map((file) => file.path)).toEqual(["index.html"]);
    expect(updates[0]).toMatchObject({ sharedRevisionId: created[0]!.id, publishedRevisionId: null });
  });

  it("refuses viewers who can only read, and public visitors", async () => {
    const facts = { access: { memberRole: null } as Row, bundle };
    const service = hostedWebSelfService(fakeDb(facts).db);
    await expect(service.save(actor("ana"), input)).rejects.toMatchObject({ code: "FORBIDDEN" });
    facts.access = { visibility: "public", viewerInSpace: false, liveRevisionId: REVISION };
    await expect(service.save(actor("stranger", "elsewhere"), input)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("refuses a page rendered from an older revision", async () => {
    const facts = { access: { memberRole: "interact" } as Row, bundle };
    const service = hostedWebSelfService(fakeDb(facts).db);
    await expect(service.save(actor("ana"), { ...input, baseRevision: 4 })).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });

  it("refuses apps whose revision did not declare self", async () => {
    const facts = { access: { memberRole: "interact" } as Row, bundle: { capabilities: ["db"], files: bundle.files } };
    const service = hostedWebSelfService(fakeDb(facts).db);
    await expect(service.save(actor("ana"), input)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
