import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  credential: null as null | Record<string, unknown>,
  recordMicoRoutineWrite: vi.fn(async () => undefined),
}));
vi.mock("@mycellios/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mycellios/db")>()),
  runAsSystem: (_reason: string, fn: () => unknown) => fn(),
  runAsTenant: (_actor: unknown, fn: () => unknown) => fn(),
  findMicoRoutineCredential: vi.fn(async () => db.credential),
  findMicoApiKeyRoutineCredential: vi.fn(async () => db.credential),
  countMicoRoutineWrites: vi.fn(async () => 0),
  recordMicoRoutineWrite: db.recordMicoRoutineWrite,
}));
const adapters = vi.hoisted(() => ({ createScheduleFromTool: vi.fn(async () => ({ routineId: "r-new" })) }));
vi.mock("@mycellios/adapters", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mycellios/adapters")>()),
  createScheduleFromTool: adapters.createScheduleFromTool,
  userTimeZone: vi.fn(async () => "Europe/Madrid"),
}));

import { mountMicoRoutinesHttp } from "./mico-routines-http.js";

const TOKEN = `mycr_${"a".repeat(43)}`;

function app(name: string) {
  db.credential = {
    id: "tok-1", name, botId: "bot1", spaceId: "space", userId: "owner",
    maxRoutines: 5, namePrefix: null, minIntervalMinutes: 60, allowWatch: false,
    expiresAt: new Date("2027-01-01T00:00:00Z"),
  };
  const prisma = {
    thread: { findFirst: vi.fn(async () => ({ id: "main" })) },
    routine: {
      findFirst: vi.fn(async () => null),
      count: vi.fn(async () => 0),
    },
  };
  const hono = new Hono();
  mountMicoRoutinesHttp(hono, { prisma } as never);
  return hono;
}

function put(hono: Hono) {
  return hono.request("/api/v1/micos/bot1/routines/by-name/daily", {
    method: "PUT",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ prompt: "Check the inbox", schedule: { cron: "0 9 * * *" } }),
  });
}

describe("Mico routine API", () => {
  it("never creates a routine through a credential named like a managed routine", async () => {
    // Before: an older credential named "mycellios:morning-brief" wrote that name as the routine's
    // provenance, so the routine could pass for the morning brief.
    const response = await put(app("mycellios:morning-brief"));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "reserved_name" });
    expect(adapters.createScheduleFromTool).not.toHaveBeenCalled();
  });

  it("creates it through an ordinarily named credential", async () => {
    adapters.createScheduleFromTool.mockClear();
    const response = await put(app("Home Assistant"));
    expect(response.status).not.toBe(422);
    expect(adapters.createScheduleFromTool).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      provenance: expect.objectContaining({ createdByTokenId: "tok-1", createdByTokenName: "Home Assistant" }),
    }));
  });
});
