import { expect, it, vi } from "vitest";
import { DEFAULT_FOLLOW_UP_SETTINGS, FollowUpProfile } from "@mycellios/contracts";
import { accountRoutes } from "./routes/account.js";

const actor = { userId: "test-user", spaceId: "test-space" };
const settings = { ...DEFAULT_FOLLOW_UP_SETTINGS, enabled: false, goal: false };
function setup(owner: boolean) {
  const prisma = {
    spaceMember: { findFirst: vi.fn(async () => (owner ? { userId: actor.userId } : null)) },
    user: {
      findUniqueOrThrow: vi.fn(async () => ({
        timezone: "Europe/Madrid",
        micoSettingsVersion: 12,
        micoDefaults: {
          followUps: settings,
          followUpProfileAt: 12345,
          followUpAlerts: false,
          followUpPins: ["a".repeat(64)],
        },
      })),
    },
  };
  const authed: Record<string, unknown> = new Proxy(
    {},
    {
      get(_, property) {
        return property === "handler" ? (fn: unknown) => fn : authed;
      },
    },
  );
  const routes = accountRoutes({ deps: { prisma }, authed, os: authed } as never) as unknown as {
    preferences: {
      followUpProfile: (request: {
        context: { actor: typeof actor };
        input?: { v: 2 };
      }) => Promise<unknown>;
    };
  };
  return { prisma, profile: routes.preferences.followUpProfile };
}
it("provides the owner's minimal versioned profile without evidence, pins or grants", async () => {
  const { profile, prisma } = setup(true);
  const base = {
    userId: actor.userId,
    revision: 12,
    startHour: 9,
    endHour: 19,
    at: 12345,
    alerts: false,
    zone: "Europe/Madrid",
  };
  expect(await profile({ context: { actor } })).toEqual(base);
  expect(FollowUpProfile.parse(await profile({ context: { actor }, input: { v: 2 } }))).toEqual({
    ...base,
    settings,
  });
  expect(prisma.spaceMember.findFirst).toHaveBeenCalledWith({
    where: { ...actor, role: "owner" },
    select: { userId: true },
  });
});
it("rejects a shared space before reading account preferences", async () => {
  const { profile, prisma } = setup(false);
  expect(await profile({ context: { actor }, input: { v: 2 } })).toBeNull();
  expect(prisma.user.findUniqueOrThrow).not.toHaveBeenCalled();
});
