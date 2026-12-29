import { describe, it, expect } from "vitest";
import { PanelSource } from "@mycellios/contracts";
import { extractDashboardNumber } from "./dashboard-refresh.js";
import { dashboardOperations, InstalledConnectorProvider } from "./installed-connectors.js";

describe("scheduled numeric readings", () => {
  it("requires a finite number in a bounded, complete response", () => {
    expect(extractDashboardNumber({ data: { counts: [{ total: 42 }] } }, "counts.0.total")).toBe(
      42,
    );
    for (const data of [
      { data: { value: "42" } },
      { data: { value: Infinity } },
      { error: true, data: { value: 42 } },
      { truncated: true, data: { value: 42 } },
      { data: { value: 42, excess: "x".repeat(65536) } },
    ])
      expect(() => extractDashboardNumber(data, "value")).toThrow();
  });
  it("limits intervals, argument size and paths", () => {
    const source = {
      install: "i",
      tool: "get_count",
      signature: "a".repeat(64),
      args: {},
      minutes: 5,
      path: "counts.0.total",
    };
    expect(PanelSource.safeParse(source).success).toBe(true);
    for (const patch of [
      { minutes: 4 },
      { minutes: 1441 },
      { path: "__proto__.x" },
      { path: "eval()" },
      { args: { x: "a".repeat(5000) } },
    ])
      expect(PanelSource.safeParse({ ...source, ...patch }).success).toBe(false);
  });
  it("admits only declared free GET reads", () => {
    const operation = {
      id: "get_count",
      method: "GET",
      path: "/count",
      readOnly: true,
      costMicros: 0,
    };
    const ops = (patch: object) =>
      dashboardOperations({
        id: "i",
        name: "Fixture",
        kind: "api",
        source: "https://example.invalid",
        secretId: null,
        config: { operations: [{ ...operation, ...patch }] },
      });
    expect(ops({})).toHaveLength(1);
    for (const patch of [
      { method: "POST" },
      { costMicros: 1 },
      { costMicros: undefined },
      { readOnly: false },
    ])
      expect(ops(patch)).toEqual([]);
  });
});

it("rechecks the selected install and credential before issuing a GET", async () => {
  const op = { id: "get_count", method: "GET", path: "/count", readOnly: true, costMicros: 0 };
  const install = {
    id: "i",
    name: "Fixture",
    kind: "api",
    source: "https://example.invalid",
    secretId: "removed",
    config: { operations: [op] },
  };
  const source = dashboardOperations(install)[0]!;
  let calls = 0;
  const provider = new InstalledConnectorProvider(
    {
      capabilityInstall: { findFirst: async () => install },
      secret: { findFirst: async () => null },
    } as never,
    {} as never,
    {
      fetch: async () => {
        calls++;
        return Response.json({ total: 3 });
      },
    },
  );
  async function execute() {
    const results = [];
    for await (const event of provider.execute(
      {
        tool: op.id,
        executionId: "synthetic",
        args: {},
        route: {
          connectorId: "installed",
          resourceId: "i",
          toolName: op.id,
          resourceRevision: "dashboard:" + source.signature,
        },
      },
      {
        userId: "u",
        spaceId: "s",
        operationId: "read",
        traceId: "read",
        signal: new AbortController().signal,
      },
    ))
      results.push(event);
    return results;
  }
  expect(await execute()).toMatchObject([{ type: "error", message: "Dashboard access revoked" }]);
  op.method = "POST";
  expect(await execute()).toMatchObject([{ type: "error", message: "Dashboard source changed" }]);
  expect(calls).toBe(0);
});
