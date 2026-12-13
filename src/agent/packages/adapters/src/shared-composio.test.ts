import type { AdapterContext, ManagedConnectorProvider } from "@mycellios/adapter-kit";
import type { PrismaClient } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import { IntegrationProviderSettings } from "./integration-provider-settings.js";
import {
  isRetiredSharedComposio,
  SHARED_COMPOSIO_RETIRED_CODE,
  SHARED_COMPOSIO_RETIRED_MESSAGE,
  SHARED_COMPOSIO_RETIRED_TOOL,
  SharedComposioRetiredError,
  sharedComposioEnabled,
} from "./shared-composio.js";

const context: AdapterContext = {
  operationId: "op",
  traceId: "op",
  spaceId: "space",
  userId: "user",
  signal: new AbortController().signal,
  connectedConnections: [{ id: "c1", connectorId: "composio", externalId: "gmail", displayName: "Gmail" }],
};

function setup(sharedComposioEnabledOption?: boolean) {
  const inner = {
    describe: () => ({ id: "composio" }),
    catalog: vi.fn(async () => [{ connectorId: "composio", slug: "gmail", name: "Gmail", logo: null, connected: true, noAuth: false }]),
    discoverTools: vi.fn(async () => [{ name: "COMPOSIO_SEARCH_TOOLS", description: "", inputSchema: {} }]),
    listConnectedExternalIds: vi.fn(async () => ["gmail"]),
    listReconnectRefs: vi.fn(async () => ["ref"]),
    connectionReady: vi.fn(async () => true),
    begin: vi.fn(async () => ({ authorizationUrl: null, state: "s" })),
    complete: vi.fn(async () => ({ connectionRef: "r" })),
    revoke: vi.fn(async () => undefined),
    resolveCall: vi.fn(async () => undefined),
    execute: vi.fn(async function* () {
      yield { type: "result" as const, data: { ok: true } };
    }),
  } as unknown as ManagedConnectorProvider & Record<string, ReturnType<typeof vi.fn>>;
  const prisma = { integrationProviderConfig: { findUnique: vi.fn(async () => null) } } as unknown as PrismaClient;
  const secrets = { onChange: () => () => undefined } as never;
  const settings = new IntegrationProviderSettings(
    prisma,
    secrets,
    "identity",
    { composio: inner },
    undefined,
    sharedComposioEnabledOption === undefined ? {} : { sharedComposioEnabled: sharedComposioEnabledOption },
  );
  const [composio] = settings.providers();
  return { inner, settings, composio: composio! };
}
const drain = async (events: AsyncIterable<unknown>) => {
  const out: unknown[] = [];
  for await (const event of events) out.push(event);
  return out;
};

describe("the deployment's shared Composio account (specs/composio-x-extension-parity, phase 3)", () => {
  it("is off unless the operator opts in", () => {
    expect(sharedComposioEnabled({})).toBe(false);
    expect(sharedComposioEnabled({ MYCELLIOS_SHARED_COMPOSIO_ENABLED: "false" })).toBe(false);
    expect(sharedComposioEnabled({ MYCELLIOS_SHARED_COMPOSIO_ENABLED: "true" })).toBe(true);
    expect(sharedComposioEnabled({ MYCELLIOS_SHARED_COMPOSIO_ENABLED: " TRUE " })).toBe(true);
  });

  it("refuses execution with a stable code and never reaches the shared account when retired", async () => {
    const { inner, composio } = setup(false);
    const events = await drain(composio.execute({ tool: "COMPOSIO_MULTI_EXECUTE_TOOL", args: {} } as never, context));
    expect(events).toEqual([{ type: "error", code: SHARED_COMPOSIO_RETIRED_CODE, message: SHARED_COMPOSIO_RETIRED_MESSAGE }]);
    expect(SHARED_COMPOSIO_RETIRED_CODE).toBe("shared_composio_retired");
    expect(SHARED_COMPOSIO_RETIRED_MESSAGE).toMatch(/own Composio/);
    expect(inner.execute).not.toHaveBeenCalled();
  });

  it("offers no catalog, refuses new connections and keeps stored rows when its live list is unavailable", async () => {
    const { inner, settings, composio } = setup(false);
    expect(await composio.catalog(context)).toEqual([]);
    expect(await composio.listReconnectRefs?.(context)).toEqual([]);
    await expect(composio.begin({ provider: "gmail", redirectUrl: "https://x.test" }, context)).rejects.toBeInstanceOf(SharedComposioRetiredError);
    await expect(composio.complete({ state: "s" }, context)).rejects.toBeInstanceOf(SharedComposioRetiredError);
    await expect(composio.listConnectedExternalIds(context)).rejects.toMatchObject({ code: SHARED_COMPOSIO_RETIRED_CODE });
    expect(isRetiredSharedComposio(await settings.resolve("composio"))).toBe(true);
    for (const call of [inner.catalog, inner.begin, inner.complete, inner.listConnectedExternalIds, inner.listReconnectRefs, inner.discoverTools]) {
      expect(call).not.toHaveBeenCalled();
    }
  });

  it("lists only the reconnect tool, and only for people who have a shared connection", async () => {
    const { composio } = setup(false);
    expect((await composio.discoverTools(context)).map((tool) => tool.name)).toEqual([SHARED_COMPOSIO_RETIRED_TOOL]);
    expect(await composio.discoverTools({ ...context, connectedConnections: [], connectedProviders: [] })).toEqual([]);
  });

  it("still lets a person disconnect their own old authorization", async () => {
    const { inner, composio } = setup(false);
    await composio.revoke("ref", context);
    expect(inner.revoke).toHaveBeenCalledWith("ref", context);
  });

  it.each([undefined, true])("keeps today's behavior when enabled (%s)", async (option) => {
    const { inner, settings, composio } = setup(option);
    expect(isRetiredSharedComposio(await settings.resolve("composio"))).toBe(false);
    expect((await composio.catalog(context)).map((item) => item.slug)).toEqual(["gmail"]);
    expect(await composio.listConnectedExternalIds(context)).toEqual(["gmail"]);
    expect(await composio.begin({ provider: "gmail", redirectUrl: "https://x.test" }, context)).toEqual({ authorizationUrl: null, state: "s" });
    expect(await drain(composio.execute({ tool: "t", args: {} } as never, context))).toEqual([{ type: "result", data: { ok: true } }]);
    expect(inner.execute).toHaveBeenCalledTimes(1);
  });
});
