import type { ReactNode } from "react";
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
    DropdownMenuItem: ({ render }: { render?: ReactNode }) => render ?? null,
    Dialog: () => null, DialogContent: slot, DialogHeader: slot, DialogTitle: slot,
    DialogDescription: slot, Button: slot,
  };
});

it.each([true, false])("opens Agent source and shared releases from Help (compact %s)", compact => {
  const html = renderToStaticMarkup(<HelpMenu compact={compact} onWhatsNew={() => {}} />);
  expect(html).toContain('href="https://github.com/Mycellios/agent" target="_blank" rel="noopener noreferrer"');
  expect(html).toContain('href="https://github.com/Mycellios/mycellios/releases"');
});
