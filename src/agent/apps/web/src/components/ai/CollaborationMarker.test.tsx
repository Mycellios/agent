import { renderToString } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ActiveBotGlyph, CollaborationMarker } from "./CollaborationMarker";

describe("collaboration transcript markers", () => {
  it("shows one left activity row with chevron, avatar and full label", () => {
    const html = renderToString(
      <CollaborationMarker
        ariaLabel="Message from Research"
        color="#14B8A6"
        identity="research"
        label="Message from Research"
        onOpenConversation={() => undefined}
        openConversationLabel="Open conversation"
      />,
    );

    expect(html).toContain('data-testid="peer-receipt-chip"');
    expect(html).toContain('aria-label="Message from Research"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("min-h-7");
    expect(html).toContain("pointer-coarse:min-h-11");
    expect(html).toContain('data-mico-avatar="plush"');
    expect(html).toContain("Message from Research");
    expect(html).not.toContain("Open conversation");
    expect(html).not.toContain("{peer}");
  });

  it("expands in place to show the body and the open-conversation action inside", () => {
    const html = renderToString(
      <CollaborationMarker
        ariaLabel="Update from Research"
        color="#14B8A6"
        identity="research"
        label="Update from Research"
        onOpenConversation={() => undefined}
        openConversationLabel="Open conversation"
        body="The release moved to Friday"
        replies={{ expanded: true, onToggle: () => undefined }}
      />,
    );
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('data-testid="peer-message-body"');
    expect(html).toContain("The release moved to Friday");
    expect(html).toContain('data-testid="peer-open-conversation"');
    expect(html).toContain("Open conversation");
  });

  it("keeps the message text folded until the row is opened", () => {
    const html = renderToString(
      <CollaborationMarker
        ariaLabel="Update from Research"
        color="#14B8A6"
        identity="research"
        label="Update from Research"
        onOpenConversation={() => undefined}
        openConversationLabel="Open conversation"
        body="The release moved to Friday"
      />,
    );
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("The release moved to Friday");
    expect(html).not.toContain('data-testid="peer-open-conversation"');
  });

  it("animates the active bot glyph from its run status", () => {
    const html = renderToString(
      <ActiveBotGlyph
        bots={[{ botId: "research", color: "#14B8A6", status: "running" }]}
        label="Searching the web: injury news"
      />,
    );

    expect(html).toContain('role="status"');
    expect(html).toContain('data-working="true"');
    expect(html).toContain('data-mycelium-lid');
  });
});
