// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ServerConnectionSettings } from "./ServerConnectionSettings";

const f = vi.hoisted(() => ({
  notificationScopes: [] as string[],
  translations: new Map<string, string>(),
}));
vi.mock("../pages/settings/NotificationsPanel", () => ({
  NotificationsPanel: ({ scope }: { scope: string }) => {
    f.notificationScopes.push(scope);
    return <div>Account notifications</div>;
  },
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (s: TemplateStringsArray) => f.translations.get(s.join("")) ?? s.join(""),
  }),
}));

const server = {
  mode: "existing" as const,
  serverUrl: "https://a.test",
  name: "Team",
  color: "#476b5c",
};
const save = vi.fn(),
  close = vi.fn(),
  manage = vi.fn();
let mount: HTMLDivElement, root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  f.notificationScopes = [];
  f.translations.clear();
  save.mockResolvedValue(undefined);
  manage.mockResolvedValue(undefined);
  mount = document.createElement("div");
  document.body.append(mount);
  root = createRoot(mount);
});
afterEach(async () => {
  await act(async () => root.unmount());
  mount.remove();
  vi.unstubAllGlobals();
});

async function render({ current = true, canEdit = true, connection = server } = {}) {
  await act(async () =>
    root.render(
      <ServerConnectionSettings
        server={connection}
        current={current}
        userId="alice"
        canEdit={canEdit}
        onSave={save}
        onManage={manage}
        onClose={close}
      />,
    ),
  );
}

// Use the real portaled dialog so Escape, labels and pressed/disabled states reach the DOM.
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const nameInput = () => dialog().querySelector<HTMLInputElement>("#server-display-name")!;
const sections = () =>
  [...dialog().querySelectorAll('nav[aria-label="Server settings"] button')].map(
    (el) => el.textContent,
  );
function button(label: string) {
  const found = [...dialog().querySelectorAll("button")].find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent) === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}
async function click(label: string) {
  await act(async () => button(label).click());
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const search = (query: string) =>
  type(dialog().querySelector<HTMLInputElement>('input[aria-label="Search settings"]')!, query);
async function submit(count = 1) {
  await act(async () => {
    const form = dialog().querySelector("form")!;
    for (let i = 0; i < count; i++)
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}
async function pressEscape() {
  await act(async () => {
    dialog().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
}

it("keeps the full server name as the dialog title and exposes one named color selection", async () => {
  const name = "A".repeat(80);
  await render({ connection: { ...server, name } });
  expect(document.getElementById(dialog().getAttribute("aria-labelledby")!)?.textContent).toBe(
    name,
  );
  expect(nameInput().labels?.[0]?.textContent).toBe("Server name");
  const group = dialog().querySelector('fieldset[aria-label="Server color"]')!;
  const choices = [...group.querySelectorAll("button")];
  expect(choices.map((choice) => choice.getAttribute("aria-label"))).toEqual([
    "Green",
    "Orange",
    "Blue",
    "Purple",
    "Red",
    "Grey",
  ]);
  expect(choices.filter((choice) => choice.getAttribute("aria-pressed") === "true")).toEqual([
    button("Green"),
  ]);
  expect(button("Blue").getAttribute("aria-pressed")).toBe("false");
  await click("Blue");
  expect(button("Green").getAttribute("aria-pressed")).toBe("false");
  expect(button("Blue").getAttribute("aria-pressed")).toBe("true");
  expect(save).not.toHaveBeenCalled();
  await click("Save");
  expect(save).toHaveBeenCalledExactlyOnceWith({ name, color: "#547fab" });
});

it("restores a custom saved color on Cancel and keeps it when renaming", async () => {
  const color = "#A2B3C4";
  await render({ connection: { ...server, color } });
  expect(button("Custom").getAttribute("aria-pressed")).toBe("true");
  await click("Blue");
  await type(nameInput(), "Unused draft");
  await click("Cancel");
  expect(nameInput().value).toBe("Team");
  expect(button("Custom").getAttribute("aria-pressed")).toBe("true");
  expect(button("Blue").getAttribute("aria-pressed")).toBe("false");
  expect(dialog().querySelector('button[type="submit"]')).toBeNull();
  expect(save).not.toHaveBeenCalled();
  await type(nameInput(), " New team ");
  await submit();
  expect(save).toHaveBeenCalledExactlyOnceWith({ name: "New team", color });
  expect(close).toHaveBeenCalledOnce();
});

it("keeps saved colors visible but makes the whole identity read-only", async () => {
  await render({ canEdit: false, connection: { ...server, color: "#476B5C" } });
  expect(nameInput().disabled).toBe(true);
  expect(button("Green").getAttribute("aria-pressed")).toBe("true");
  expect(dialog().querySelectorAll("fieldset button:disabled")).toHaveLength(6);
  await click("Blue");
  await submit();
  expect(button("Green").getAttribute("aria-pressed")).toBe("true");
  expect(save).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});

it("finds translated field labels without changing section names or searching private values", async () => {
  f.translations.set("Server name", "Nombre del servidor");
  f.translations.set("Server color", "Color del servidor");
  f.translations.set("Blue", "Azul");
  f.translations.set("Server address", "Dirección del servidor");
  f.translations.set("Notification sound", "Sonido de notificación");
  await render();
  expect(button("Azul").title).toBe("Azul");
  await type(nameInput(), "Unpublished");
  await search("servidor NOMBRE");
  expect(sections()).toEqual(["General"]);
  await search("COLOR DEL");
  expect(sections()).toEqual(["General"]);
  await search("sonido notificacion");
  expect(sections()).toEqual(["Notifications"]);
  await search("direccion servidor");
  expect(sections()).toEqual(["Connection"]);
  await click("Connection");
  expect(button("Connection").getAttribute("aria-current")).toBe("page");
  expect(dialog().textContent).toContain("Dirección del servidor");
  for (const query of ["Unpublished", "Team", "a.test", "alice", "#476b5c"]) {
    await search(query);
    expect(sections()).toEqual([]);
    expect(dialog().querySelector('[role="status"]')?.textContent).toContain("No settings found.");
  }
  await search("  ");
  expect(sections()).toEqual(["General", "Notifications", "Connection"]);
  expect(dialog().querySelector('[role="status"]')).toBeNull();
  await click("General");
  expect(nameInput().value).toBe("Unpublished");
});

it("keeps edits across sections and asks before discarding via Escape or Close", async () => {
  await render();
  await type(nameInput(), "New team");
  await click("Connection");
  await click("General");
  expect(nameInput().value).toBe("New team");
  await pressEscape();
  expect(close).not.toHaveBeenCalled();
  expect(dialog().textContent).toContain("Discard unsaved connection changes?");
  await click("Keep editing");
  expect(close).not.toHaveBeenCalled();
  await click("Close");
  await click("Discard changes");
  expect(close).toHaveBeenCalledOnce();
});

it("blocks duplicate saves, edits and Escape until the write settles, then supports retry", async () => {
  let reject!: (reason: Error) => void;
  save.mockReturnValueOnce(
    new Promise<void>((_, fail) => {
      reject = fail;
    }),
  );
  await render();
  await type(nameInput(), " New team ");
  await click("Blue");
  await submit(2);
  await pressEscape();
  expect(save).toHaveBeenCalledExactlyOnceWith({ name: "New team", color: "#547fab" });
  for (const label of ["Close", "Connection", "Blue", "Cancel", "Saving…"])
    expect(button(label).disabled).toBe(true);
  expect(nameInput().disabled).toBe(true);
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
  expect(close).not.toHaveBeenCalled();
  await act(async () => reject(Error("quota")));
  expect(close).not.toHaveBeenCalled();
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("Could not save");
  expect(nameInput().value).toBe(" New team ");
  expect(button("Blue").getAttribute("aria-pressed")).toBe("true");
  await click("Save");
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith({ name: "New team", color: "#547fab" });
  expect(close).toHaveBeenCalledOnce();
});

it("rejects blank names and clears a failed edit on Cancel", async () => {
  save.mockRejectedValueOnce(Error("quota"));
  await render();
  await type(nameInput(), "   ");
  expect(button("Save").disabled).toBe(true);
  await submit();
  expect(save).not.toHaveBeenCalled();
  await type(nameInput(), "New team");
  await click("Save");
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain("Could not save");
  await click("Cancel");
  expect(nameInput().value).toBe("Team");
  expect(dialog().querySelector('[role="alert"]')).toBeNull();
  await pressEscape();
  expect(close).toHaveBeenCalledOnce();
});

it("removes a previous discard prompt while saving and closes once on success", async () => {
  let resolve!: () => void;
  save.mockReturnValueOnce(
    new Promise<void>((done) => {
      resolve = done;
    }),
  );
  await render();
  await type(nameInput(), "New team");
  await click("Close");
  expect(dialog().textContent).toContain("Discard changes");
  await click("Save");
  await pressEscape();
  expect(dialog().textContent).not.toContain("Discard changes");
  expect(close).not.toHaveBeenCalled();
  await act(async () => resolve());
  expect(save).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

it("does not show the current account's notification settings for an inactive server", async () => {
  await render({ current: false });
  await click("Notifications");
  expect(f.notificationScopes).toEqual([]);
  expect(dialog().textContent).toContain("Connect to this server");
  await click("Connect");
  expect(manage).toHaveBeenCalledOnce();
});

it("uses only the authenticated account on the current server", async () => {
  await render();
  await click("Notifications");
  expect(f.notificationScopes).toContain("alice");
});
