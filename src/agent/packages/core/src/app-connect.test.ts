import type { ConnectionCatalogItem, MessageBlock } from "@mycellios/contracts";
import { describe, expect, it } from "vitest";
import {
  appConnectCard,
  appConnectedInput,
  composioAppSlug,
  composioConnectCard,
  connectedAppBlocks,
  isComposioConnectBlock,
  matchAppCatalog,
} from "./app-connect.js";

const entry: ConnectionCatalogItem = {
  connectorId: "catalog",
  slug: "googlecalendar",
  name: "Google Calendar",
  logo: null,
  connected: false,
  noAuth: false,
};
describe("inline app cards", () => {
  it("matches exact names, slugs, and featured aliases", () => {
    for (const query of ["GOOGLECALENDAR", "Google Calendar", "gcal"])
      expect(matchAppCatalog([entry], query)).toBe(entry);
    expect(matchAppCatalog([entry], "unknown")).toBeUndefined();
  });
  it("builds trusted card fields and preserves unrelated blocks", () => {
    const card = appConnectCard(entry);
    const other = { ...card, connectorId: "other" };
    const text: MessageBlock = { kind: "text", text: "hello" };
    expect(connectedAppBlocks([card, other, text], "catalog", "gcal")).toEqual([
      { ...card, status: "connected" },
      other,
      text,
    ]);
    expect(card.description).toBe("Search events and schedule meetings.");
    expect(appConnectedInput("bot", "group-thread", card)).toEqual({
      botId: "bot",
      threadId: "group-thread",
      connectorId: "catalog",
      provider: "googlecalendar",
    });
  });
});

describe("composio connect card", () => {
  it("names the app it was shown for and is recognized as the Composio card", () => {
    const card = composioConnectCard("Google Sheets");
    expect(isComposioConnectBlock(card)).toBe(true);
    expect(card.forApp).toEqual({
      name: "Google Sheets",
      logo: "https://logos.composio.dev/api/googlesheets",
    });
    expect(composioConnectCard().forApp).toBeUndefined();
    expect(isComposioConnectBlock(appConnectCard(entry))).toBe(false);
  });
  it("maps common names to Composio slugs", () => {
    expect(composioAppSlug("gcal")).toBe("googlecalendar");
    expect(composioAppSlug("gsheet")).toBe("googlesheets");
    expect(composioAppSlug("Discord")).toBe("discord");
  });
});
