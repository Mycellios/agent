import type { ReactElement, ReactNode } from "react";
import { cloneElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { HelpMenu } from "./HelpMenu";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (strings: TemplateStringsArray) => strings.join("") }),
}));
vi.mock("../lib/desktop", () => ({ desktopBridge: () => undefined }));
vi.mock("../lib/diagnostic-report", () => ({ collectDiagnosticReport: vi.fn() }));
vi.mock("./DesktopUpdates", () => ({ useDesktopUpdateSettings: () => undefined }));
vi.mock("@mycellios/ui-web", () => {
  const slot = ({ children }: { children?: ReactNode }) => children;
  return {
    DropdownMenu: slot, DropdownMenuContent: slot, DropdownMenuGroup: slot,
    DropdownMenuTrigger: slot, DropdownMenuLabel: slot, DropdownMenuSeparator: () => null,
    DropdownMenuItem: ({ render, children }: { render?: ReactElement; children?: ReactNode }) =>
      render ? cloneElement(render, undefined, children) : null,
    Dialog: () => null, DialogContent: slot, DialogHeader: slot, DialogTitle: slot,
    DialogDescription: slot, Button: slot,
  };
});

it.each([true, false])("opens Agent source and shared releases from Help (compact %s)", compact => {
  const html = renderToStaticMarkup(<HelpMenu compact={compact} onWhatsNew={() => {}} />);
  expect(html).toContain('href="https://github.com/Mycellios/agent" target="_blank" rel="noopener noreferrer"');
  expect(html).toContain('href="https://github.com/Mycellios/mycellios/releases"');
  expect(html).toMatch(
    /<a href="https:\/\/t\.me\/mycellios" target="_blank" rel="noopener noreferrer">(?:(?!<\/a>).)*Mycellios on Telegram/,
  );
  expect(html).not.toContain('href="https://discord.com/"');
});
