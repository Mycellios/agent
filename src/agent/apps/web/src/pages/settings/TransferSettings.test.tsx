// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({
  bots: { list: vi.fn() },
  botSecrets: { list: vi.fn() },
  transfer: { export: vi.fn(), preview: vi.fn(), import: vi.fn() },
}));
vi.mock("../../lib/space-rpc", () => ({ useSpaceRpc: () => client }));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (s: TemplateStringsArray, ...v: unknown[]) =>
      s.reduce((out, part, i) => out + part + (v[i] ?? ""), ""),
    i18n: { locale: "en" },
  }),
}));
vi.mock("@mycellios/ui-web", () => ({
  Button: ({ variant, size, ...props }: any) => <button {...props} />,
  Input: (props: any) => <input {...props} />,
  Checkbox: ({ checked, onCheckedChange, ...props }: any) => (
    <input
      type="checkbox"
      checked={checked}
      onChange={(event) => onCheckedChange(event.target.checked)}
      {...props}
    />
  ),
  NativeSelect: ({ size, ...props }: any) => <select {...props} />,
  NativeSelectOption: (props: any) => <option {...props} />,
  AlertDialog: ({ open, children }: any) =>
    open ? <div role="alertdialog">{children}</div> : null,
  AlertDialogContent: ({ children }: any) => <div>{children}</div>,
  AlertDialogHeader: ({ children }: any) => <div>{children}</div>,
  AlertDialogFooter: ({ children }: any) => <div>{children}</div>,
  AlertDialogTitle: ({ children }: any) => <h2>{children}</h2>,
  AlertDialogDescription: ({ children }: any) => <p>{children}</p>,
  AlertDialogCancel: ({ variant, size, ...props }: any) => <button {...props} />,
  AlertDialogAction: ({ variant, size, ...props }: any) => <button data-confirm {...props} />,
}));

import { TransferSettingsPanel } from "./TransferSettings";

const summary = {
  micos: [{ ref: "b1", name: "Researcher" }],
  conversations: 2,
  messages: 5,
  memoryNotes: 3,
  skills: 1,
  artifacts: 0,
  secrets: 0,
};
let unmount: (() => Promise<void>) | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  client.bots.list.mockResolvedValue([{ id: "b1", name: "Researcher" }]);
  client.botSecrets.list.mockResolvedValue([
    { name: "api_token", origin: "https://api.example.test" },
  ]);
});
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  vi.unstubAllGlobals();
});
async function render(node: ReactNode) {
  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  unmount = async () => {
    await act(async () => root.unmount());
    div.remove();
  };
  await act(async () => root.render(node));
  return div;
}
async function type(input: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    const proto =
      input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
    input.dispatchEvent(
      new Event(input instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }),
    );
  });
}
const button = (div: HTMLElement, text: string) =>
  [...div.querySelectorAll("button")].find((b) => b.textContent?.includes(text))!;

it("exports one Mico with only the credentials the owner picked", async () => {
  URL.createObjectURL = vi.fn(() => "blob:transfer");
  URL.revokeObjectURL = vi.fn();
  client.transfer.export.mockResolvedValue({
    fileName: "researcher.mycellios-transfer",
    envelope: "{}",
    summary: { ...summary, secrets: 1 },
  });
  const div = await render(<TransferSettingsPanel />);
  await type(div.querySelector<HTMLSelectElement>('select[aria-label="What to export"]')!, "mico");
  const secret = div.querySelector<HTMLInputElement>('input[aria-label="Include api_token"]')!;
  expect(secret.checked).toBe(false);
  await act(async () => secret.click());
  await type(
    div.querySelector<HTMLInputElement>('input[aria-label="Passphrase"]')!,
    "twelve chars!!",
  );
  expect(button(div, "Export file").disabled).toBe(true);
  await type(
    div.querySelector<HTMLInputElement>('input[aria-label="Repeat passphrase"]')!,
    "twelve chars!!",
  );
  await act(async () => button(div, "Export file").click());
  expect(client.transfer.export).toHaveBeenCalledExactlyOnceWith({
    scope: "mico",
    botId: "b1",
    passphrase: "twelve chars!!",
    includeConversations: true,
    includeSecrets: [{ botId: "b1", name: "api_token" }],
  });
  expect(div.textContent).toContain("1 credentials");
});

it("never sends credentials for a Space export", async () => {
  URL.createObjectURL = vi.fn(() => "blob:transfer");
  URL.revokeObjectURL = vi.fn();
  client.transfer.export.mockResolvedValue({
    fileName: "space.mycellios-transfer",
    envelope: "{}",
    summary,
  });
  const div = await render(<TransferSettingsPanel />);
  expect(div.querySelector('input[aria-label="Include api_token"]')).toBeNull();
  await type(
    div.querySelector<HTMLInputElement>('input[aria-label="Passphrase"]')!,
    "a long passphrase",
  );
  await type(
    div.querySelector<HTMLInputElement>('input[aria-label="Repeat passphrase"]')!,
    "a long passphrase",
  );
  await act(async () => button(div, "Export file").click());
  expect(client.transfer.export.mock.calls[0]![0]).toMatchObject({
    scope: "space",
    includeSecrets: [],
  });
});

it("imports only after review and an explicit confirmation of the reviewed file", async () => {
  client.transfer.preview.mockResolvedValue({
    bundleId: "x",
    scope: "space",
    confirmation: "c".repeat(64),
    source: {
      server: "https://cloud.example.test",
      spaceName: "Home",
      exportedAt: "2026-11-28T00:00:00.000Z",
    },
    summary,
    alreadyImported: [],
    renamedSkills: [{ from: "cite", to: "cite-2" }],
    modelsToChoose: [],
  });
  client.transfer.import.mockResolvedValue({
    imported: [{ ref: "b1", botId: "n1", name: "Researcher", replayed: false }],
    skills: { created: 1, reused: 0 },
    spaceMemory: 0,
    secretsSkipped: [],
  });
  const div = await render(<TransferSettingsPanel />);
  const file = new File(['{"format":"mycellios.transfer"}'], "home.mycellios-transfer");
  const input = div.querySelector<HTMLInputElement>('input[aria-label="Transfer file"]')!;
  Object.defineProperty(input, "files", { value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await type(
    div.querySelector<HTMLInputElement>('input[aria-label="File passphrase"]')!,
    "a long passphrase",
  );
  await act(async () => button(div, "Review file").click());
  expect(client.transfer.preview).toHaveBeenCalledWith({
    envelope: '{"format":"mycellios.transfer"}',
    passphrase: "a long passphrase",
  });
  expect(div.textContent).toContain("cite → cite-2");
  expect(client.transfer.import).not.toHaveBeenCalled();
  await act(async () => button(div, "Import into this Space").click());
  expect(client.transfer.import).not.toHaveBeenCalled();
  await act(async () => div.querySelector<HTMLButtonElement>("[data-confirm]")!.click());
  expect(client.transfer.import).toHaveBeenCalledExactlyOnceWith({
    envelope: '{"format":"mycellios.transfer"}',
    passphrase: "a long passphrase",
    confirmation: "c".repeat(64),
  });
  expect(div.textContent).toContain("Imported 1 Micos.");
});

it("explains a wrong passphrase", async () => {
  client.transfer.preview.mockRejectedValue(
    Object.assign(new Error("x"), { data: { reason: "wrong_passphrase" } }),
  );
  const div = await render(<TransferSettingsPanel />);
  const input = div.querySelector<HTMLInputElement>('input[aria-label="Transfer file"]')!;
  Object.defineProperty(input, "files", { value: [new File(["{}"], "f.mycellios-transfer")] });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await type(
    div.querySelector<HTMLInputElement>('input[aria-label="File passphrase"]')!,
    "a long passphrase",
  );
  await act(async () => button(div, "Review file").click());
  expect(div.querySelector('[role="alert"]')?.textContent).toContain("passphrase does not open");
});
