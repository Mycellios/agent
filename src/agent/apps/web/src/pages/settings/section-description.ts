import { useLingui } from "@lingui/react/macro";
import type { SettingsSection } from "../shell-overlay";

export function useSettingsDescription(section: SettingsSection): string {
  const { t } = useLingui();
  switch (section) {
    case "general":
      return t`Choose your language and how you send and read messages.`;
    case "appearance":
      return t`Customize the theme, colors, fonts and interface size.`;
    case "notifications":
      return t`Choose which alerts you receive and how they sound.`;
    case "voice":
      return t`Set up dictation, spoken replies and voice services.`;
    case "agents":
      return t`Set instructions and preferences for your Micos.`;
    case "proactivity":
      return t`Choose what your Micos follow up on and how much they can spend.`;
    case "models":
      return t`Choose how to select a model and connect your providers.`;
    case "memory":
      return t`Control what your Micos remember between conversations.`;
    case "space-mcp":
      return t`Connect MCP servers and manage access to their tools.`;
    case "confirmations":
      return t`Decide when your Micos need to ask for permission.`;
    case "usage":
    case "profile":
      return t`Manage your personal details, security and account activity.`;
    case "archived-chats":
      return t`Find conversations you removed from the chat list.`;
    case "billing":
      return t`Check your Credit balance and review your payments.`;
    case "transfer":
      return t`Import or export Micos and their conversations.`;
    case "mobile":
      return t`Add a phone or review connected devices.`;
    case "api-keys":
      return t`Create keys and manage which apps can use the API.`;
    case "api-plan":
      return t`Check your plan and the tokens included each month.`;
    case "api-usage":
      return t`Review API requests and token usage.`;
    case "app-behavior":
      return t`Choose how Mycellios starts and runs in the background.`;
    case "dynamic-island":
      return t`Adjust the size of the island and when it appears.`;
    case "agent-dock":
      return t`Choose which Micos appear in the dock and where it sits.`;
    case "computer":
      return t`Manage how your Micos use this computer.`;
    case "updates":
      return t`Check the installed version and available updates.`;
    case "logs":
      return t`Inspect recent runs to troubleshoot issues.`;
  }
}
