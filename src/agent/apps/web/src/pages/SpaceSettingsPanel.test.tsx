// @vitest-environment jsdom

import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => {
  const t = (parts: TemplateStringsArray, ...values: unknown[]) =>
    parts.reduce((text, part, index) => `${text}${index > 0 ? values[index - 1] : ""}${part}`, "");
  return {
    useLingui: () => ({ t }),
    Trans: ({ children }: { children: ReactNode }) => children,
    Plural: ({ value, one, other }: { value: number; one: string; other: string }) =>
      (value === 1 ? one : other).replace("#", String(value)),
  };
});
vi.mock("@mycellios/ui-web", () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Button: (props: ComponentProps<"button">) => <button type="button" {...props} />,
    Input: (props: ComponentProps<"input">) => <input {...props} />,
    Field: Box,
    FieldLabel: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    Dialog: Box,
    DialogContent: Box,
    DialogDescription: Box,
    DialogFooter: Box,
    DialogHeader: Box,
    DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
    AlertDialog: Box,
    AlertDialogAction: (props: ComponentProps<"button">) => <button type="button" {...props} />,
    AlertDialogCancel: (props: ComponentProps<"button">) => <button type="button" {...props} />,
    AlertDialogContent: Box,
    AlertDialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
    AlertDialogFooter: Box,
    AlertDialogHeader: Box,
    AlertDialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
    RadioGroup: Box,
    RadioGroupItem: Box,
  };
});

const spaces = vi.hoisted(() => ({ export: vi.fn() }));
vi.mock("../lib/rpc", () => {
  const client = { spaces };
  return {
    rpc: client,
    rpcForSpace: () => client,
    createSpaceRpc: () => client,
    selectedSpaceId: () => null,
  };
});

import { spaceArchiveFileName } from "./SpaceExportSection";
import { SpaceSettingsPanel } from "./SpaceSettingsPanel";

let container: HTMLDivElement;
let root: Root;

type Props = ComponentProps<typeof SpaceSettingsPanel>;

async function render(props: Partial<Props>) {
  await act(async () => {
    root.render(
      <SpaceSettingsPanel
        space={{ id: "space-a", name: "Support", canRename: true, canDelete: true, botCount: 0 }}
        onRename={async () => undefined}
        onDelete={async () => undefined}
        {...props}
      />,
    );
  });
}

function button(label: string) {
  return [...container.querySelectorAll("button")].find(
    (item) => item.textContent === label || item.getAttribute("aria-label") === label,
  );
}

async function click(label: string) {
  const target = button(label);
  if (!target) throw new Error(`Missing ${label}`);
  await act(async () => {
    target.click();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function type(value: string) {
  const input = container.querySelector("input");
  if (!input) throw new Error("Missing name field");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit() {
  const form = container.querySelector("form");
  if (!form) throw new Error("Missing form");
  await act(async () => {
    form.requestSubmit();
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("SpaceSettingsPanel", () => {
  it("renames the space in place", async () => {
    const onRename = vi.fn(async () => undefined);
    await render({ onRename });
    await click("Rename project");
    expect(container.querySelector("input")?.value).toBe("Support");
    await type("  Help desk  ");
    await submit();
    expect(onRename).toHaveBeenCalledWith("Help desk");
    expect(container.querySelector("input")).toBeNull();
  });

  it("falls back to the generic error when the failure message is blank", async () => {
    await render({
      onRename: async () => {
        throw new Error("   ");
      },
    });
    await click("Rename project");
    await type("Help desk");
    await submit();
    expect(container.textContent).toContain("Could not rename project");
  });

  it("shows neither rename nor delete to a space it cannot change", async () => {
    await render({
      space: { id: "space-a", name: "Personal", canRename: false, canDelete: false },
    });
    expect(container.textContent).toContain("Personal");
    expect(button("Rename project")).toBeUndefined();
    expect(button("Delete project")).toBeUndefined();
    expect(button("Export project")).toBeUndefined();
  });

  it("keeps account data export separate from project rename and deletion", async () => {
    await render({ space: { id: "account", name: "Personal", isDefault: true, canRename: true, canDelete: false } });
    expect(container.textContent).toContain("Account");
    expect(button("Rename project")).toBeUndefined();
    expect(button("Delete project")).toBeUndefined();
    expect(button("Export account Micos")).toBeDefined();
  });

  it("lets the owner download the space export and says when it is incomplete", async () => {
    spaces.export.mockResolvedValueOnce({
      exportedAt: "2026-11-28T10:00:00.000Z",
      complete: false,
    });
    const createObjectURL = vi.fn(() => "blob:export");
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    const anchorClick = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => undefined);
    await render({});
    await click("Export project");
    expect(spaces.export).toHaveBeenCalledWith({ spaceId: "space-a" });
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(anchorClick).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("some older");
    anchorClick.mockRestore();
  });

  it("shows the server's refusal instead of downloading", async () => {
    spaces.export.mockRejectedValueOnce(new Error("Only the Space's owner can export it."));
    await render({});
    await click("Export project");
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Only the owner can export this data.",
    );
  });

  it("names the file after the space and the day", () => {
    expect(spaceArchiveFileName("Équipe / Ventas 2026", "2026-11-28T10:00:00.000Z")).toBe(
      "mycellios-project-equipe-ventas-2026-2026-11-28.json",
    );
    expect(spaceArchiveFileName("???", "2026-11-28T10:00:00.000Z")).toBe(
      "mycellios-project-project-2026-11-28.json",
    );
  });

  it("names the bots that go with the space before deleting it", async () => {
    const onDelete = vi.fn(async () => undefined);
    await render({
      space: {
        id: "space-a",
        name: "Support",
        canRename: true,
        canDelete: true,
        botCount: 2,
      },
      onDelete,
    });
    await click("Delete project");
    expect(container.querySelector("h2")?.textContent).toBe("Delete Support and its 2 bots?");
    await click("Delete");
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("asks plainly when the space has no bots", async () => {
    await render({});
    await click("Delete project");
    expect(container.querySelector("h2")?.textContent).toBe("Delete Support?");
  });
});
