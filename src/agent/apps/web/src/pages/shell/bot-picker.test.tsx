// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { BotCreatePicker } from "./bot-picker";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
}));
vi.mock("@mycellios/ui-web", () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    BotAvatar: () => null, Command: Box, CommandEmpty: () => null, CommandGroup: Box, CommandList: Box,
    CommandSeparator: () => null,
    CommandItem: ({ children, onSelect, "data-testid": testId }: { children: ReactNode; onSelect(): void; "data-testid"?: string }) =>
      <button type="button" data-testid={testId} onClick={onSelect}>{children}</button>,
  };
});
vi.mock("../../components/IconTooltip", () => ({ IconTooltip: ({ children }: { children: ReactNode }) => children }));

afterEach(() => vi.unstubAllGlobals());

it("lists New chat first, then Mico, group, project and chat folder", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const noop = () => undefined;
  const onNewChat = vi.fn();
  try {
    await act(async () => root.render(<BotCreatePicker bots={[]} onNewChat={onNewChat} onCreateBot={noop}
      onShowBot={noop} onCreateGroup={noop} onCreateSpace={noop} onCreateChatFolder={noop} onCreateFolder={noop} />));
    const ids = [...host.querySelectorAll<HTMLElement>('[data-testid^="create-"]')].map(node => node.dataset.testid);
    expect(ids).toEqual(["create-new-chat", "create-new-bot", "create-new-group", "create-new-space",
      "create-new-chat-folder", "create-new-folder"]);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="create-new-chat"]')!.click());
    expect(onNewChat).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
  }
});
