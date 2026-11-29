import { expect, it, vi } from "vitest";
import { parseAuthorizedNodeCommand } from "../../../../contracts/node-control.js";
import { contributionAccount, powerLevelOf, powerLimits, powerState, workingDevice } from "./contribution-account.js";

const ownerLimits = { maxConcurrency: 1, maxCpuPercent: 80, maxRamMiB: 12_288, maxVramMiB: 4_096, maxDiskMiB: 40_000, maxTemperatureC: 85 };

it("maps power levels to the node's own limits, keeping RAM, disk and temperature", () => {
  expect(powerLimits("light", ownerLimits, 16_384)).toEqual({ ...ownerLimits, maxCpuPercent: 30, maxConcurrency: 1, maxVramMiB: 5_734 });
  expect(powerLimits("max", ownerLimits, 16_384)).toEqual({ ...ownerLimits, maxCpuPercent: 90, maxConcurrency: 2, maxVramMiB: 14_745 });
  // An unknown accelerator leaves the offered GPU memory as it was.
  expect(powerLimits("balanced", ownerLimits, 0)).toMatchObject({ maxCpuPercent: 60, maxVramMiB: 4_096 });
  expect([powerLevelOf({ ...ownerLimits, maxCpuPercent: 30 }), powerLevelOf({ ...ownerLimits, maxCpuPercent: 60 }), powerLevelOf(ownerLimits), powerLevelOf(null)])
    .toEqual(["light", "balanced", "max", null]);
});

it("sets a power level with a limits command and reports it pending, never twice", async () => {
  let commands: { type: string; state: string }[] = [];
  const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const route = String(url).replace("https://www.mycellios.com/v1", "");
    if (route === "/nodes") return Response.json({ data: [{ nodeId: "own-node", status: "active", generation: 7, connected: true,
      observed: { contributionEnabled: true, limits: ownerLimits, diagnostics: { capacity: { primaryAccelerator: { totalMemoryMiB: 8_192 } } } }, commands }] });
    if (route === "/account") return Response.json({ user_id: "verified-account" });
    if (route.endsWith("/commands")) { commands = [{ type: JSON.parse(String(init?.body)).type, state: "queued" }]; return Response.json({ state: "queued" }, { status: 202 }); }
    throw new Error("Unexpected route");
  });
  const api = contributionAccount("private-session", transport as typeof fetch);
  expect(await api.status("own-node")).toMatchObject({ power: "max", powerPending: false });
  expect(await api.power("own-node", "light")).toMatchObject({ powerPending: true });
  const call = transport.mock.calls.find(([url]) => String(url).endsWith("/commands"))!;
  expect(JSON.parse(String(call[1]?.body))).toMatchObject({ type: "set-limits", actor: { scopes: ["node:limits"] }, generation: 7,
    payload: { version: 1, ...ownerLimits, maxCpuPercent: 30, maxVramMiB: 2_867 } });
  // An uncertain command is never sent again over it.
  await expect(api.power("own-node", "max")).rejects.toMatchObject({ code: "CONFLICT" });
});

it("sends a set-limits command the coordinator and the node accept as is", async () => {
  let sent: unknown;
  const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const route = String(url).replace("https://www.mycellios.com/v1", "");
    if (route === "/nodes") return Response.json({ data: [{ nodeId: "own-node", status: "active", generation: 7, connected: true,
      observed: { contributionEnabled: true, limits: ownerLimits, diagnostics: { capacity: { primaryAccelerator: { totalMemoryMiB: 8_192 } } } }, commands: [] }] });
    if (route === "/account") return Response.json({ user_id: "verified-account" });
    if (route.endsWith("/commands")) { sent = JSON.parse(String(init?.body)); return Response.json({ state: "queued" }, { status: 202 }); }
    throw new Error("Unexpected route");
  });
  for (const level of ["light", "balanced", "max"] as const) {
    await contributionAccount("private-session", transport as typeof fetch).power("own-node", level);
    // The shared contract the coordinator enqueues with and the node authorizes against.
    const command = parseAuthorizedNodeCommand(sent, { minimumGeneration: 7, consumedNonces: new Set(), expectedNodeId: "own-node" });
    expect(command).toMatchObject({ type: "set-limits", actor: { kind: "account", id: "verified-account" } });
  }
});

it("keeps a power change pending until the node reports it, and reports a refused one", () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const observed = (maxCpuPercent: number) => ({ contributionEnabled: true, observedAt: "2026-11-28T11:59:00Z", limits: { ...ownerLimits, maxCpuPercent } });
  const desired = { limits: { ...ownerLimits, maxCpuPercent: 30 } };
  const node = (state: string, cpu: number, completedAt: string | null = null) =>
    ({ observed: observed(cpu), desired, commands: [{ type: "set-limits", state, completedAt }, { type: "pause", state: "applied" }] });
  expect(powerState(node("queued", 80), now)).toEqual({ power: "max", powerTarget: "light", powerPending: true, powerRejected: false });
  // Applied: the node restarts before it reports the new limits.
  expect(powerState(node("applied", 80, "2026-11-28T11:59:30Z"), now)).toMatchObject({ power: "max", powerTarget: "light", powerPending: true });
  expect(powerState(node("applied", 30, "2026-11-28T11:59:30Z"), now)).toMatchObject({ power: "light", powerPending: false, powerRejected: false });
  // Past the grace period the observed level stands; the picker never stays stuck.
  expect(powerState(node("applied", 80, "2026-11-28T11:50:00Z"), now)).toMatchObject({ power: "max", powerPending: false, powerRejected: false });
  expect(powerState(node("rejected", 80, "2026-11-28T11:59:30Z"), now)).toMatchObject({ power: "max", powerPending: false, powerRejected: true });
  expect(powerState(node("expired", 30, "2026-11-28T11:59:30Z"), now)).toMatchObject({ powerRejected: false });
  expect(powerState({ observed: observed(80), desired, commands: [] }, now)).toEqual({ power: "max", powerTarget: null, powerPending: false, powerRejected: false });
});

it("reports whether the node works on its GPU or its CPU", () => {
  expect(workingDevice({ runtime: { backend: "cuda" }, diagnostics: { capacity: { primaryAccelerator: { name: "RTX 3060" } } } })).toEqual({ kind: "gpu", name: "RTX 3060" });
  expect(workingDevice({ runtime: { backend: "cpu" } })).toEqual({ kind: "cpu", name: null });
  expect(workingDevice({ runtime: { backend: null } })).toBeNull();
  expect(workingDevice(null)).toBeNull();
});

it("refuses a power level before the node reports its limits", async () => {
  const transport = vi.fn(async (url: string | URL | Request) => String(url).endsWith("/nodes")
    ? Response.json({ data: [{ nodeId: "own-node", status: "active", generation: 7, connected: true, observed: { contributionEnabled: false }, commands: [] }] })
    : Response.json({ user_id: "verified-account" }));
  await expect(contributionAccount("private-session", transport as typeof fetch).power("own-node", "balanced"))
    .rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
});
