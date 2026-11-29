import { describe, expect, it } from "vitest";
import { hostedWebRoomService } from "./room.js";

const REVISION = "00000000-0000-4000-8000-000000000001";
const SITE = "00000000-0000-4000-8000-0000000000aa";
const SESSION = "a".repeat(32);
type Row = Record<string, unknown>;

function fakeDb(facts: { access: Row; bundle: unknown }) {
  let clock = Date.parse("2026-11-29T12:00:00.000Z");
  const presence = new Map<string, Row>();
  const messages: Row[] = [];
  const match = (row: Row, where: Row) =>
    Object.entries(where).every(([key, wanted]) =>
      wanted && typeof wanted === "object" && "gte" in (wanted as Row)
        ? new Date(row[key] as Date) >= new Date((wanted as { gte: Date }).gte)
        : wanted && typeof wanted === "object" && "lt" in (wanted as Row)
          ? new Date(row[key] as Date) < new Date((wanted as { lt: Date }).lt)
          : wanted && typeof wanted === "object" && "gt" in (wanted as Row)
            ? new Date(row[key] as Date) > new Date((wanted as { gt: Date }).gt)
            : row[key] === wanted,
    );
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
    hostedWebRoomPresence: {
      upsert: async ({ where, create, update }: { where: Row; create: Row; update: Row }) => {
        const key = (where.siteId_session as Row);
        const id = `${key.siteId}:${key.session}`;
        presence.set(id, { ...(presence.get(id) ?? create), ...update });
      },
      deleteMany: async ({ where }: { where: Row }) => {
        for (const [key, row] of presence) if (match(row, where)) presence.delete(key);
      },
      count: async ({ where }: { where: Row }) => [...presence.values()].filter((row) => match(row, where)).length,
    },
    hostedWebRoomMessage: {
      findMany: async ({ where, take }: { where: Row; take?: number }) =>
        messages
          .filter((row) => match(row, where))
          .sort((a, b) => (a.createdAt as Date).getTime() - (b.createdAt as Date).getTime())
          .slice(-(take ?? messages.length)),
      deleteMany: async ({ where }: { where: Row }) => {
        for (let index = messages.length - 1; index >= 0; index--)
          if (match(messages[index]!, where)) messages.splice(index, 1);
      },
      create: async ({ data }: { data: Row }) => {
        const row = { ...data, createdAt: new Date(clock) };
        messages.push(row);
        clock += 1000;
        return row;
      },
    },
  };
  db.$transaction = async (fn: (tx: unknown) => Promise<unknown>) => fn(db);
  return { db: db as never, presence, messages };
}

const actor = (userId: string, spaceId = "space") => ({ userId, spaceId }) as never;
const target = (session = SESSION) => ({ id: SITE, session });
const bundle = { capabilities: ["room"], files: [{ path: "index.html", base64: "" }] };

describe("hosted web room", () => {
  it("counts a viewer present and returns the recent messages", async () => {
    const facts = { access: { memberRole: "view" } as Row, bundle };
    const { db, presence } = fakeDb(facts);
    const room = hostedWebRoomService(db, { available: true, now: () => Date.parse("2026-11-29T12:00:05.000Z") });
    const state = await room.poll(actor("ana"), target());
    expect(state).toEqual({ present: 1, messages: [] });
    expect([...presence.values()][0]).toMatchObject({ siteId: SITE, spaceId: "space", role: "view" });
  });

  it("lets an interactor post and another viewer read it after its cursor", async () => {
    const facts = { access: { memberRole: "interact" } as Row, bundle };
    const { db } = fakeDb(facts);
    const room = hostedWebRoomService(db, { available: true, now: () => Date.parse("2026-11-29T12:00:05.000Z") });
    const posted = await room.post(actor("ana"), { ...target(), text: "hello" });
    expect(posted).toMatchObject({ role: "interact", text: "hello" });
    facts.access = { memberRole: "view" };
    const state = await room.poll(actor("bea"), target("b".repeat(32)));
    expect(state.messages).toMatchObject([{ role: "interact", text: "hello" }]);
    const later = await room.poll(actor("bea"), { ...target("b".repeat(32)), after: posted.at });
    expect(later.messages).toEqual([]);
  });

  it("refuses readers and public visitors a message, and stays off without the switch", async () => {
    const facts = { access: { memberRole: "view" } as Row, bundle };
    const service = hostedWebRoomService(fakeDb(facts).db, { available: true, now: () => Date.parse("2026-11-29T12:00:05.000Z") });
    await expect(service.post(actor("ana"), { ...target(), text: "hi" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    facts.access = { visibility: "public", viewerInSpace: false, memberRole: null };
    await expect(service.post(actor("stranger", "elsewhere"), { ...target(), text: "hi" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect((await service.poll(actor("stranger", "elsewhere"), target())).present).toBe(1);
    const off = hostedWebRoomService(fakeDb(facts).db, { available: false });
    await expect(off.poll(actor("ana"), target())).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});
