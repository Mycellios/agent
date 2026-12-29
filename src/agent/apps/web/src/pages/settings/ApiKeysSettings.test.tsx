// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), revoke: vi.fn(), pauseRoutines: vi.fn() }));
const mico = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), revoke: vi.fn(), pauseRoutines: vi.fn() }));
// The real hook returns a stable client for the current scope.
const client = vi.hoisted(() => ({ micoApiKeys: mico }));
vi.mock("../../lib/rpc", () => ({
  createSpaceRpc: (spaceId: string | null) => {
    expect(spaceId).toBeNull();
    return { mycelliosApiKeys: rpc };
  },
}));
vi.mock("../../lib/space-rpc", () => ({ useSpaceRpc: () => client }));
vi.mock("../../components/LoadingSkeleton", () => ({ LoadingSkeleton: () => <div role="status">Loading</div> }));
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({
  t: (s: TemplateStringsArray, ...v: unknown[]) => s.reduce((out, part, i) => out + part + (v[i] ?? ""), ""),
  i18n: { locale: "en" },
}) }));
vi.mock("@mycellios/ui-web", () => ({
  Button: ({ variant, size, ...props }: any) => <button {...props} />,
  Input: (props: any) => <input {...props} />,
  Checkbox: ({ checked, onCheckedChange, ...props }: any) => (
    <input
      type="checkbox"
      checked={checked}
      onChange={(event) => onCheckedChange?.(event.target.checked)}
      {...props}
    />
  ),
  Switch: ({ checked, onCheckedChange, ...props }: any) => (
    <input
      type="checkbox"
      role="switch"
      aria-checked={checked}
      checked={checked}
      onChange={(event) => onCheckedChange?.(event.target.checked)}
      {...props}
    />
  ),
  NativeSelect: ({ size, ...props }: any) => <select {...props} />,
  NativeSelectOption: (props: any) => <option {...props} />,
  Badge: ({ variant, ...props }: any) => <span {...props} />,
  AlertDialog: ({ open, children }: any) => open ? <div role="alertdialog">{children}</div> : null,
  AlertDialogContent: ({ children }: any) => <div>{children}</div>,
  AlertDialogHeader: ({ children }: any) => <div>{children}</div>,
  AlertDialogFooter: ({ children }: any) => <div>{children}</div>,
  AlertDialogTitle: ({ children }: any) => <h2>{children}</h2>,
  AlertDialogDescription: ({ children }: any) => <p>{children}</p>,
  AlertDialogCancel: ({ variant, size, ...props }: any) => <button {...props} />,
  AlertDialogAction: ({ variant, size, ...props }: any) => <button data-confirm {...props} />,
}));

import { ApiKeysSettingsPanel } from "./ApiKeysSettings";

const key = (id: string, name: string, usedByAgent = false) => ({
  id, name, prefix: `myc_live_${id}`, createdAt: "2026-11-01T10:00:00.000Z", lastUsedAt: null, revokedAt: null, usedByAgent,
});
let unmount: (() => Promise<void>) | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  mico.list.mockResolvedValue({ available: [], keys: [] });
});
afterEach(async () => { await unmount?.(); unmount = undefined; vi.unstubAllGlobals(); });
async function render(node: ReactNode) {
  const div = document.createElement("div"); document.body.append(div);
  const root = createRoot(div);
  unmount = async () => { await act(async () => root.unmount()); div.remove(); };
  await act(async () => root.render(node));
  return div;
}
const buttons = (div: HTMLElement, text: string) => [...div.querySelectorAll("button")].filter((b) => b.textContent?.includes(text));

it("protects Agent's own key and revokes another only after confirmation", async () => {
  rpc.list.mockResolvedValue({ accountWideAvailable: true, apiBaseUrl: "https://www.mycellios.com/v1", keys: [key("agent", "Mycellios Agent", true), key("app", "My app")] });
  rpc.revoke.mockResolvedValue({ revoked: true });
  const div = await render(<ApiKeysSettingsPanel accountId="owner" />);
  expect(rpc.list).toHaveBeenCalledWith({ expectedUserId: "owner" }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  expect(div.textContent).toContain("https://www.mycellios.com/v1");
  expect(div.textContent).toMatch(/Your keys.*My app.*Create a key/s);
  expect(div.textContent).toContain("Used by Mycellios Agent");
  const revoke = buttons(div, "Revoke");
  expect(revoke).toHaveLength(1);
  expect(revoke[0]!.getAttribute("aria-label")).toBe("Revoke My app");
  await act(async () => revoke[0]!.click());
  expect(rpc.revoke).not.toHaveBeenCalled();
  await act(async () => div.querySelector<HTMLButtonElement>("[data-confirm]")!.click());
  expect(rpc.revoke).toHaveBeenCalledExactlyOnceWith({ expectedUserId: "owner", keyId: "app" });
  expect(div.textContent).not.toContain("My app");
  expect(div.textContent).toContain("Mycellios Agent");
});

it("shows a new secret once and forgets it when dismissed", async () => {
  rpc.list.mockResolvedValue({ accountWideAvailable: true, apiBaseUrl: "https://www.mycellios.com/v1", keys: [] });
  rpc.create.mockResolvedValue({ key: key("cli", "CLI"), secret: "myc_live_cli_secret-value-for-test" });
  const onFormStateChange = vi.fn();
  const div = await render(<ApiKeysSettingsPanel accountId="owner" onFormStateChange={onFormStateChange} />);
  const input = div.querySelector<HTMLInputElement>('input[aria-label="Key name"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "CLI");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(onFormStateChange).toHaveBeenLastCalledWith({ busy: false, dirty: true, oneTimeKey: false });
  await act(async () => div.querySelector("form")!.requestSubmit());
  expect(onFormStateChange).toHaveBeenLastCalledWith({ busy: false, dirty: false, oneTimeKey: true });
  expect(rpc.create).toHaveBeenCalledWith({ expectedUserId: "owner", name: "CLI" });
  expect(document.activeElement).toBe(div.querySelector("input[readonly]"));
  expect(div.querySelector<HTMLInputElement>('input[readonly]')!.value).toBe("myc_live_cli_secret-value-for-test");
  await act(async () => buttons(div, "Done")[0]!.click());
  expect(div.innerHTML).not.toContain("secret-value-for-test");
  expect(onFormStateChange).toHaveBeenLastCalledWith({ busy: false, dirty: false, oneTimeKey: false });
});

it("explains a signed-out account without calling the API", async () => {
  const div = await render(<ApiKeysSettingsPanel />);
  expect(rpc.list).not.toHaveBeenCalled();
  expect(div.querySelector('[role="alert"]')!.textContent).toContain("sign in with your Mycellios account");
  expect(div.querySelector("form")).toBeNull();
});

it("keeps Space key creation available when the account service is unavailable", async () => {
  rpc.list.mockRejectedValue({ code: "PRECONDITION_FAILED" });
  mico.list.mockResolvedValue({ available: ["micos.message"], keys: [] });
  const div = await render(<ApiKeysSettingsPanel accountId="owner" bots={[{ id: "bot1", name: "Ops Mico" }]} />);
  expect(div.querySelector("form")?.textContent).toContain("Message a Mico");
  expect(div.querySelector("form")?.textContent).not.toContain("Use models");
  expect(buttons(div, "Retry")).toHaveLength(1);
});

const micoKey = (over: object = {}) => ({
  id: "k1", kind: "key", botId: "bot1", name: "ops", hint: "myck_abcdefgh", permissions: ["micos.routines"],
  maxRoutines: 5, namePrefix: "ops-", minIntervalMinutes: 60, allowWatch: false, routines: 2,
  createdAt: "2026-12-01T10:00:00.000Z", lastUsedAt: null, expiresAt: "2027-12-01T10:00:00.000Z", ...over,
});
const type = async (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const tick = async (box: HTMLInputElement) => act(async () => box.click());

it("lists account keys and Mico keys together with their permissions", async () => {
  rpc.list.mockResolvedValue({ accountWideAvailable: true, apiBaseUrl: "https://www.mycellios.com/v1", keys: [key("app", "My app")] });
  mico.list.mockResolvedValue({
    available: ["micos.message", "micos.routines"],
    keys: [
      micoKey(),
      micoKey({ id: "old", kind: "legacy-script", name: "Script token", permissions: ["micos.message"], routines: 0, expiresAt: null }),
    ],
  });
  const div = await render(<ApiKeysSettingsPanel accountId="owner" bots={[{ id: "bot1", name: "Ops Mico" }]} />);
  expect(div.textContent).toContain("My app");
  expect(div.textContent).toContain("Use models");
  expect(div.textContent).toContain("Manage routines");
  expect(div.textContent).toContain("Message a Mico");
  expect(div.textContent).toContain("Ops Mico");
  expect(div.textContent).toContain("Does not expire");
  expect(div.textContent).toContain("Routines created: 2");
});

it("creates a routines key for one Mico with the chosen limits and shows its secret once", async () => {
  rpc.list.mockResolvedValue({ accountWideAvailable: true, apiBaseUrl: "https://www.mycellios.com/v1", keys: [] });
  mico.list.mockResolvedValue({ available: ["micos.message", "micos.routines"], keys: [] });
  mico.create.mockResolvedValue({ key: micoKey({ routines: 0 }), secret: "myck_secret-value-for-test-0123456789" });
  const div = await render(<ApiKeysSettingsPanel accountId="owner" bots={[{ id: "bot1", name: "Ops Mico" }]} />);
  await type(div.querySelector<HTMLInputElement>('input[aria-label="Key name"]')!, "ops");
  const boxes = [...div.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:not([role="switch"])')];
  expect(boxes).toHaveLength(4);
  await tick(boxes[2]!); // Manage routines: replaces the models choice
  expect(boxes[0]!.checked).toBe(false);
  expect(boxes[2]!.checked).toBe(true);
  await type(div.querySelector<HTMLInputElement>('input[aria-label="Required name prefix"]')!, "ops-");
  await act(async () => div.querySelector("form")!.requestSubmit());
  expect(rpc.create).not.toHaveBeenCalled();
  expect(mico.create).toHaveBeenCalledExactlyOnceWith({
    botId: "bot1", name: "ops", permissions: ["micos.routines"], expiresInDays: 90,
    routines: { maxRoutines: 5, namePrefix: "ops-", minIntervalMinutes: 60, allowWatch: false },
  });
  expect(div.querySelector<HTMLInputElement>("input[readonly]")!.value).toBe("myck_secret-value-for-test-0123456789");
});

it("requires explicit opt-in for one account key covering current and future Micos", async () => {
  rpc.list.mockResolvedValue({ accountWideAvailable: true, apiBaseUrl: "https://www.mycellios.com/v1", keys: [] });
  mico.list.mockResolvedValue({ available: ["micos.message", "micos.routines"], keys: [] });
  const div = await render(<ApiKeysSettingsPanel accountId="owner" bots={[{ id: "bot1", name: "Ops Mico" }]} />);
  const boxes = () => [...div.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:not([role="switch"])')];
  await tick(boxes()[1]!);
  await tick(boxes()[2]!);
  expect(boxes().map((box) => box.checked)).toEqual([false, true, true, false]);
  await tick(boxes()[0]!);
  expect(boxes().map((box) => box.checked)).toEqual([true, false, false, false]);
  rpc.create.mockResolvedValue({ key: { ...key("all", "Unified"), accountWide: true }, secret: "one-secret", micos: [{ id: "granted-id", name: "Granted Mico" }] });
  await tick(boxes()[3]!);
  expect(boxes().map((box) => box.checked)).toEqual([false, false, false, true]);
  expect(div.querySelector('select[aria-label="Mico"]')).toBeNull();
  await type(div.querySelector<HTMLInputElement>('input[aria-label="Key name"]')!, "Unified");
  await act(async () => div.querySelector("form")!.requestSubmit());
  expect(rpc.create).toHaveBeenCalledExactlyOnceWith({ expectedUserId: "owner", name: "Unified", accountWide: true });
  expect(mico.create).not.toHaveBeenCalled();
  expect(div.querySelector<HTMLInputElement>('input[readonly]')!.value).toBe("one-secret");
  expect(div.textContent).toContain("Granted Mico");
  expect(div.textContent).toContain("https://www.mycellios.com/agent/api/v1/micos/granted-id");
  expect(div.textContent).not.toContain("/micos/bot1");
  await act(async () => buttons(div, "Done")[0]!.click());
  expect(div.textContent).not.toContain("granted-id");
});

it("revokes an older routine token through the same list and pauses a key's routines", async () => {
  rpc.list.mockResolvedValue({ accountWideAvailable: true, apiBaseUrl: "https://www.mycellios.com/v1", keys: [] });
  mico.list.mockResolvedValue({
    available: ["micos.routines"],
    keys: [micoKey({ id: "old", kind: "legacy-routine", name: "legacy" })],
  });
  mico.pauseRoutines.mockResolvedValue({ ok: true, paused: 2 });
  mico.revoke.mockResolvedValue({ ok: true, paused: 2 });
  const div = await render(<ApiKeysSettingsPanel accountId="owner" bots={[{ id: "bot1", name: "Ops Mico" }]} />);
  await act(async () => buttons(div, "Pause routines")[0]!.click());
  expect(mico.pauseRoutines).toHaveBeenCalledExactlyOnceWith({ kind: "legacy-routine", botId: "bot1", keyId: "old" });
  expect(div.textContent).toContain("Paused 2 routines created by legacy.");
  await act(async () => buttons(div, "Revoke")[0]!.click());
  await act(async () => div.querySelector<HTMLButtonElement>("[data-confirm]")!.click());
  expect(mico.revoke).toHaveBeenCalledExactlyOnceWith({ kind: "legacy-routine", botId: "bot1", keyId: "old" });
  expect(div.textContent).not.toContain("legacy");
});

it("pauses a shared key's routines without revoking the key", async () => {
  rpc.list.mockResolvedValue({ keys: [{ ...key("shared", "Shared"), allMicos: true, routines: 2 }] });
  rpc.pauseRoutines.mockResolvedValue({ paused: 2 });
  const div = await render(<ApiKeysSettingsPanel accountId="owner" />);
  expect(div.textContent).toContain("Routines created: 2");
  await act(async () => buttons(div, "Pause routines")[0]!.click());
  expect(rpc.pauseRoutines).toHaveBeenCalledExactlyOnceWith({ expectedUserId: "owner", keyId: "shared" });
  expect(rpc.revoke).not.toHaveBeenCalled();
  expect(mico.pauseRoutines).not.toHaveBeenCalled();
  expect(div.textContent).toContain("Paused 2 routines created by Shared");
});

it("explains missing prerequisites when combined access is unavailable", async () => {
  rpc.list.mockResolvedValue({ accountWideAvailable: true, keys: [] });
  rpc.create.mockRejectedValueOnce({ code: "PRECONDITION_FAILED" });
  mico.list.mockResolvedValue({ available: ["micos.message", "micos.routines"], keys: [] });
  const div = await render(<ApiKeysSettingsPanel accountId="owner" bots={[{ id: "a", name: "A" }]} />);
  await tick(div.querySelector<HTMLInputElement>('input[id$="-allMicos"]')!);
  await type(div.querySelector<HTMLInputElement>('input[aria-label="Key name"]')!, "Combined");
  await act(async () => div.querySelector("form")!.requestSubmit());
  expect(div.textContent).toContain("requires both");
});

it("identifies the Mico that has reached its limit", async () => {
  rpc.list.mockResolvedValue({ accountWideAvailable: true, keys: [] });
  rpc.create.mockRejectedValueOnce({ code: "CONFLICT", data: { micoId: "full-id", micoName: "Ops" } });
  mico.list.mockResolvedValue({ available: ["micos.message", "micos.routines"], keys: [] });
  const div = await render(<ApiKeysSettingsPanel accountId="owner" bots={[{ id: "a", name: "A" }]} />);
  await tick(div.querySelector<HTMLInputElement>('input[id$="-allMicos"]')!);
  await type(div.querySelector<HTMLInputElement>('input[aria-label="Key name"]')!, "Combined");
  await act(async () => div.querySelector("form")!.requestSubmit());
  expect(div.textContent).toContain("Ops (full-id) already has 10 keys");
});

it("creates an account key without a visible Mico or a completed Space read", async () => {
  rpc.list.mockResolvedValue({ accountWideAvailable: true, keys: [] });
  mico.list.mockReturnValueOnce(new Promise(() => {}));
  rpc.create.mockResolvedValue({ key: { ...key("wide", "Wide"), accountWide: true }, secret: "once", micos: [] });
  const div = await render(<ApiKeysSettingsPanel accountId="owner" />);
  expect(div.textContent).toContain("current and future Micos across all your Spaces");
  await tick(div.querySelector<HTMLInputElement>('input[id$="-allMicos"]')!);
  await type(div.querySelector<HTMLInputElement>('input[aria-label="Key name"]')!, "Wide");
  await act(async () => div.querySelector("form")!.requestSubmit());
  expect(rpc.create).toHaveBeenCalledExactlyOnceWith({ expectedUserId: "owner", name: "Wide", accountWide: true });
  expect(mico.create).not.toHaveBeenCalled();
});

it.each(["account", "mico"])("does not claim there are no keys after a failed %s read", async (source) => {
  rpc.list.mockResolvedValue({ keys: [] });
  (source === "account" ? rpc : mico).list.mockRejectedValueOnce(new Error("offline"));
  const div = await render(<ApiKeysSettingsPanel accountId="owner" />);
  expect(div.querySelector('[role="alert"]')?.textContent).toContain("Could not load");
  expect(div.textContent).not.toContain("You have no API keys yet.");
  await act(async () => buttons(div, "Retry")[0]!.click());
  expect(div.textContent).toContain("You have no API keys yet.");
});
