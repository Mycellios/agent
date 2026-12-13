import type {
  AdapterContext,
  ConnectorCall,
  ConnectorEvent,
  ConnectorTool,
  ManagedConnectorProvider,
} from "@mycellios/adapter-kit";

/**
 * The deployment's own Composio account (server `COMPOSIO_API_KEY` or the account saved in Integrations
 * settings) is retired for people (specs/composio-x-extension-parity, phase 3). Each person brings their own
 * Composio key through the `composio-connect` built-in. `MYCELLIOS_SHARED_COMPOSIO_ENABLED=true` turns the
 * shared account back on; rows and data are never touched, so switching it on again restores them.
 */
export const SHARED_COMPOSIO_RETIRED_CODE = "shared_composio_retired";
export const SHARED_COMPOSIO_RETIRED_MESSAGE =
  "The shared Composio account is no longer available. Reconnect with your own Composio account in Integrations → Composio (sign in or paste your own key).";
export const SHARED_COMPOSIO_NEW_CONNECTION_MESSAGE =
  "New connections through the shared Composio account are no longer offered. Connect your own Composio account in Integrations → Composio (sign in or paste your own key).";
/** The one tool a retired account still lists, so a Mico can tell the person what to do. */
export const SHARED_COMPOSIO_RETIRED_TOOL = "composio_reconnect_required";

/** Off unless the operator sets `MYCELLIOS_SHARED_COMPOSIO_ENABLED=true`. */
export function sharedComposioEnabled(source: Record<string, string | undefined>): boolean {
  return source.MYCELLIOS_SHARED_COMPOSIO_ENABLED?.trim().toLowerCase() === "true";
}

export class SharedComposioRetiredError extends Error {
  readonly code = SHARED_COMPOSIO_RETIRED_CODE;
  constructor(message = SHARED_COMPOSIO_RETIRED_MESSAGE) {
    super(message);
    this.name = "SharedComposioRetiredError";
  }
}

export function isRetiredSharedComposio(provider: unknown): provider is RetiredSharedComposioProvider {
  return provider instanceof RetiredSharedComposioProvider;
}

/**
 * Wraps the deployment's Composio provider while the shared account is retired. It never calls the shared
 * account for catalogs, tool lists, connection checks or execution; only `revoke` still reaches it, so a
 * person can disconnect their own old authorization.
 */
export class RetiredSharedComposioProvider implements ManagedConnectorProvider {
  constructor(private readonly inner: ManagedConnectorProvider) {}

  describe() {
    return this.inner.describe();
  }

  async catalog() {
    return [];
  }

  async listConnectedExternalIds(): Promise<string[]> {
    // A failure, not an empty list: callers keep the stored rows instead of marking them disconnected.
    throw new SharedComposioRetiredError();
  }

  async listReconnectRefs() {
    return [];
  }

  async describeConnection() {
    return null;
  }

  async connectionReady(): Promise<boolean> {
    throw new SharedComposioRetiredError(SHARED_COMPOSIO_NEW_CONNECTION_MESSAGE);
  }

  async begin(): Promise<{ authorizationUrl: string | null; state: string }> {
    throw new SharedComposioRetiredError(SHARED_COMPOSIO_NEW_CONNECTION_MESSAGE);
  }

  async complete(): Promise<{ connectionRef: string }> {
    throw new SharedComposioRetiredError(SHARED_COMPOSIO_NEW_CONNECTION_MESSAGE);
  }

  revoke(ref: string, context: AdapterContext) {
    return this.inner.revoke(ref, context);
  }

  async discoverTools(context: AdapterContext): Promise<ConnectorTool[]> {
    const hasConnection =
      (context.connectedConnections ?? []).some((connection) => connection.connectorId === "composio") ||
      (context.connectedProviders ?? []).length > 0;
    if (!hasConnection) return [];
    return [
      {
        name: SHARED_COMPOSIO_RETIRED_TOOL,
        description:
          "Composio apps connected through the shared account are retired. Call this to tell the person to reconnect with their own Composio account.",
        inputSchema: { type: "object", properties: {} },
        readOnly: true,
        route: { connectorId: "composio", toolName: SHARED_COMPOSIO_RETIRED_TOOL },
      },
    ];
  }

  async resolveCall() {
    return undefined;
  }

  async *execute(_call: ConnectorCall, _context: AdapterContext): AsyncIterable<ConnectorEvent> {
    yield { type: "error", code: SHARED_COMPOSIO_RETIRED_CODE, message: SHARED_COMPOSIO_RETIRED_MESSAGE };
  }

  async warmDirectory(): Promise<void> {}
}
