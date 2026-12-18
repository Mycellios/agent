import type { MessageBlock } from "@mycellios/contracts";
import { isComposioConnectBlock } from "@mycellios/core";
import { t } from "./i18n";

export type AppConnectBlock = Extract<MessageBlock, { kind: "app_connect" }>;

export function appConnectPresentation(block: AppConnectBlock, busy = false) {
  const connected = block.status === "connected";
  // Composio takes a personal key pasted on the web or desktop app; this app has no such step.
  const elsewhere = !connected && isComposioConnectBlock(block);
  return {
    title: block.name,
    description: elsewhere
      ? t("Connect Composio from Integrations on the web or the desktop app.")
      : block.description,
    showAuthorize: !connected && !elsewhere,
    actionLabel: connected ? t("Connected") : busy ? t("Waiting…") : t("Authorize"),
    connected,
  };
}
