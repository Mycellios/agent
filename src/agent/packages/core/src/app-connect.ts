import type { ConnectionCatalogItem, MessageBlock } from "@mycellios/contracts";
import {
  FEATURED_CONNECTOR_LABELS,
  featuredConnectorProvidersMatch,
  matchFeaturedConnectorId,
} from "./featured-connectors.js";

export type AppConnectBlock = Extract<MessageBlock, { kind: "app_connect" }>;

const APP_DESCRIPTIONS: Record<string, string> = {
  slack: "Search, read, and send messages.",
  gmail: "Search, read, draft, and send email.",
  googlecalendar: "Search events and schedule meetings.",
  notion: "Search and edit pages and databases.",
  googledocs: "Draft and edit documents.",
  hackernews: "Search stories and discussions.",
};

export function matchAppCatalog(catalog: ConnectionCatalogItem[], app: string) {
  const query = app.trim().toLowerCase();
  return (
    catalog.find(
      (entry) => entry.slug.toLowerCase() === query || entry.name.toLowerCase() === query,
    ) ?? catalog.find((entry) => featuredConnectorProvidersMatch(entry.slug, query))
  );
}

export function appConnectCard(entry: ConnectionCatalogItem): AppConnectBlock {
  const description =
    Object.entries(APP_DESCRIPTIONS).find(
      ([slug]) =>
        entry.slug.toLowerCase() === slug || featuredConnectorProvidersMatch(entry.slug, slug),
    )?.[1] ?? "";
  return {
    kind: "app_connect",
    connectorId: entry.connectorId,
    provider: entry.slug,
    name: entry.name,
    description,
    logo: entry.logo ?? null,
    status: entry.connected ? "connected" : "pending",
  };
}

export function matchesAppConnection(
  block: MessageBlock,
  connectorId: string,
  provider: string,
): block is AppConnectBlock {
  return (
    block.kind === "app_connect" &&
    (block.connectorId ?? "composio") === connectorId &&
    (block.provider.toLowerCase() === provider.toLowerCase() ||
      featuredConnectorProvidersMatch(block.provider, provider))
  );
}

export function connectedAppBlocks(
  blocks: MessageBlock[],
  connectorId: string,
  provider: string,
): MessageBlock[] {
  return blocks.map((block) =>
    matchesAppConnection(block, connectorId, provider) ? { ...block, status: "connected" } : block,
  );
}

/** Shared completion input for inline cards on every client. */
export function appConnectedInput(
  botId: string,
  threadId: string,
  block: AppConnectBlock,
  messageId?: string,
) {
  return {
    botId,
    threadId,
    ...(messageId ? { messageId } : {}),
    connectorId: block.connectorId,
    provider: block.provider,
  };
}

/** The built-in Composio Connect integration: one personal key, then every Composio app through it. */
export const COMPOSIO_CONNECT_ID = "composio-connect";
export const COMPOSIO_CONNECT_ENDPOINT = "https://connect.composio.dev/mcp";

const COMPOSIO_LOGO = "https://composio.dev/favicon.ico";
const COMPOSIO_APP_ALIASES: Record<string, string> = {
  gsheet: "googlesheets",
  gsheets: "googlesheets",
  googlesheet: "googlesheets",
  gdoc: "googledocs",
  gdocs: "googledocs",
  googledoc: "googledocs",
  x: "twitter",
};

/** The slug Composio uses for an app the person named, as far as the name alone tells. */
export function composioAppSlug(app: string): string {
  const featured = matchFeaturedConnectorId(app);
  const key = (featured ?? app).toLowerCase().replace(/[^a-z0-9]+/g, "");
  return COMPOSIO_APP_ALIASES[key] ?? key;
}

function composioAppName(app: string): string {
  const featured = matchFeaturedConnectorId(app);
  if (featured) return FEATURED_CONNECTOR_LABELS[featured];
  const trimmed = app.trim().replace(/\s+/g, " ");
  return trimmed ? `${trimmed[0]!.toUpperCase()}${trimmed.slice(1)}` : trimmed;
}

/** The card that connects Composio, optionally naming the app that made it necessary. */
export function composioConnectCard(forApp?: string): AppConnectBlock {
  const slug = forApp ? composioAppSlug(forApp) : "";
  return {
    kind: "app_connect",
    connectorId: COMPOSIO_CONNECT_ID,
    provider: COMPOSIO_CONNECT_ID,
    name: "Composio",
    description: "One connection for Gmail, Slack, Discord, Google Sheets and thousands more apps.",
    logo: COMPOSIO_LOGO,
    status: "pending",
    ...(forApp && slug
      ? {
          forApp: {
            name: composioAppName(forApp),
            logo: `https://logos.composio.dev/api/${slug}`,
          },
        }
      : {}),
  };
}

export function isComposioConnectBlock(block: MessageBlock): block is AppConnectBlock {
  return block.kind === "app_connect" && block.connectorId === COMPOSIO_CONNECT_ID;
}
