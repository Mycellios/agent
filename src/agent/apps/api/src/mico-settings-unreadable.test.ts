import { DEFAULT_FOLLOW_UP_SETTINGS } from "@mycellios/contracts";
import { describe, expect, it, vi } from "vitest";
import { updateMicoSettings } from "./mico-settings.js";

const actor = { userId: "u1", spaceId: "s1" } as never;

/** A fake transaction: one Mico per id, with whatever preferences the test stores. */
function setup(preferences: Record<string, unknown>) {
  const update = vi.fn(async () => undefined);
  const lockedIds: string[] = [];
  const tx = {
    $queryRaw: vi.fn(async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      lockedIds.push(String(values[0]));
      return [];
    }),
    user: {
      update: vi.fn(),
      updateMany: vi.fn(async () => ({ count: 1 })),
      findUniqueOrThrow: vi.fn(async () => ({ micoDefaults: {}, micoSettingsVersion: 1 })),
    },
    bot: {
      findMany: vi.fn(async ({ orderBy }: { orderBy?: { id?: string } } = {}) => {
        const ids = Object.keys(preferences);
        // The database order is not guaranteed: only an explicit order by id gives one.
        return (orderBy?.id === "asc" ? [...ids].sort() : ids.reverse()).map((id) => ({
          id,
          micoPreferences: preferences[id],
        }));
      }),
      findUniqueOrThrow: vi.fn(async ({ where }: { where: { id: string } }) => ({
        micoPreferences: preferences[where.id],
      })),
      update,
    },
  };
  const db = { $transaction: async (fn: (client: unknown) => Promise<unknown>) => fn(tx) } as never;
  return { db, update, updateUser: tx.user.update, locked: () => lockedIds };
}

it("versions a follow-up edit made through the general Mico settings", async () => {
  const { db, updateUser } = setup({});
  const followUps = { ...DEFAULT_FOLLOW_UP_SETTINGS, enabled: false };
  const start = Date.now();
  await updateMicoSettings(db, actor, { revision: 1, kind: "defaults", patch: { followUps } });
  expect(updateUser.mock.calls[0]?.[0].data.micoDefaults.followUpProfileAt).toBeGreaterThanOrEqual(
    start,
  );
  await updateMicoSettings(db, actor, {
    revision: 2,
    kind: "defaults",
    patch: { responseStyle: "natural" },
  });
  expect(updateUser.mock.calls[1]?.[0].data.micoDefaults).not.toHaveProperty("followUpProfileAt");
});

describe("updateMicoSettings with preferences this server cannot read", () => {
  it("refuses a single Mico and leaves its preferences untouched", async () => {
    const { db, update } = setup({ b1: { showPlan: true, aFutureKey: 1 } });
    await expect(
      updateMicoSettings(db, actor, {
        revision: 1,
        kind: "bot",
        botId: "b1",
        key: "showPlan" as never,
        value: false,
      }),
    ).rejects.toThrow(/newer version/);
    expect(update).not.toHaveBeenCalled();
  });

  it("skips an unreadable Mico when changing all of them, and still updates the readable ones", async () => {
    const { db, update } = setup({ b1: { aFutureKey: 1 }, b2: {} });
    await updateMicoSettings(db, actor, {
      revision: 1,
      kind: "all",
      key: "showPlan" as never,
      value: true,
    }).catch(() => undefined);
    const written = update.mock.calls.map(
      (call) => (call as unknown as [{ where: { id: string } }])[0].where.id,
    );
    expect(written).toEqual(["b2"]);
  });

  it("locks the Micos' rows in id order, as the morning brief does, so the two never wait on each other in a cycle", async () => {
    // Before: changing all Micos locked their rows in whatever order the database returned them, while a
    // move of the morning brief locked them by id: two such writers could deadlock.
    const { db, update, locked } = setup({ b2: {}, b1: {}, b3: {} });
    await updateMicoSettings(db, actor, {
      revision: 1,
      kind: "all",
      key: "showPlan" as never,
      value: true,
    }).catch(() => undefined);
    expect(locked()).toEqual(["b1", "b2", "b3"]);
    expect(update).toHaveBeenCalledTimes(3);
  });
});

it("keeps model mode outside the strict account preferences used by earlier versions", async () => {
  const micoDefaults = { automaticBackup: false, accountInstructions: "Keep this" };
  const update = vi.fn();
  const tx = {
    user: {
      updateMany: async () => ({ count: 1 }),
      findUniqueOrThrow: async () => ({
        automaticModel: true,
        micoDefaults,
        micoSettingsVersion: 2,
      }),
      update,
    },
    bot: { findMany: async () => [] },
  };
  const db = { $transaction: async (fn: (client: unknown) => Promise<unknown>) => fn(tx) } as never;
  const state = await updateMicoSettings(db, actor, {
    revision: 1,
    kind: "defaults",
    patch: { automaticModel: true },
  });
  expect(update).toHaveBeenCalledWith({ where: { id: "u1" }, data: { automaticModel: true } });
  expect(state.defaults).toMatchObject({ ...micoDefaults, automaticModel: true });
});
