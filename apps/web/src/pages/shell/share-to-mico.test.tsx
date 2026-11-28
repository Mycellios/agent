// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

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

import {
  appendComposerDraft,
  readComposerDraft,
  subscribeComposerDraftReplaced,
  writeComposerDraft,
} from "../../lib/composer-draft";
import { ShareToMicoDialog } from "./share-to-mico";

let container: HTMLDivElement;
let root: Root;
const bots = [
  { id: "ana", name: "Ana", color: "moss", status: "idle" },
  { id: "leo", name: "Leo", color: "sky", status: "idle" },
] as never[];
const content = {
  title: "Trip notes",
  text: "Plan the weekend",
  url: "https://example.org/trip",
  files: [new File(["a"], "map.png", { type: "image/png" })],
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  localStorage.clear();
});

it("lists the Space's Micos with the last used one first and never sends", async () => {
  const onChoose = vi.fn();
  const onCancel = vi.fn();
  await act(async () => root.render(
    <ShareToMicoDialog bots={bots} initialBotId="leo" content={content} onCancel={onCancel} onChoose={onChoose} />,
  ));
  const dialog = document.querySelector("[data-testid=share-to-mico]")!;
  expect(dialog.textContent).toContain("Share to…");
  expect(dialog.textContent).toContain("Nothing is sent until you choose Send.");
  expect(dialog.textContent).toContain("Plan the weekend");
  expect(dialog.textContent).toContain("1 file");
  const rows = [...dialog.querySelectorAll("ul button")];
  expect(rows.map((row) => row.textContent)).toEqual(["LeoLast used", "Ana"]);
  await act(async () => (rows[1] as HTMLButtonElement).click());
  expect(onChoose).toHaveBeenCalledWith("ana");
  const cancel = [...dialog.querySelectorAll("button")].find((button) => button.textContent === "Cancel")!;
  await act(async () => cancel.click());
  expect(onCancel).toHaveBeenCalled();
});

it("explains when the Space has no Mico", async () => {
  await act(async () => root.render(
    <ShareToMicoDialog bots={[]} content={content} onCancel={() => undefined} onChoose={() => undefined} />,
  ));
  expect(document.body.textContent).toContain("Create a Mico in this Space first");
});

it("appends shared text after the typed draft and tells the open composer", () => {
  writeComposerDraft("bot:ana", "My own words");
  const listener = vi.fn();
  const stop = subscribeComposerDraftReplaced("bot:ana", listener);
  expect(appendComposerDraft("bot:ana", "Plan the weekend")).toBe("My own words\n\nPlan the weekend");
  expect(readComposerDraft("bot:ana")).toBe("My own words\n\nPlan the weekend");
  expect(listener).toHaveBeenCalledWith("My own words\n\nPlan the weekend");
  stop();
  expect(appendComposerDraft("bot:leo", "  ")).toBe("");
  expect(readComposerDraft("bot:leo")).toBe("");
});
