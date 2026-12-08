// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { desktopDiagnosticMessage } from "@mycellios/contracts";
import { DESKTOP_OFFLINE_ERROR } from "@mycellios/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((s, p, i) => s + (i ? values[i - 1] : "") + p, ""),
  }),
}));

import { ConversationFailureCard } from "./NewConversationIntro";

let root: Root | undefined, container: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});
function mount(error: string, onOpenComputerSettings?: () => void) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      <ConversationFailureCard error={error} onOpenComputerSettings={onOpenComputerSettings} />,
    ),
  );
  return container;
}
it("shows a plain sentence for a desktop interruption and folds the diagnostic away", () => {
  const message = desktopDiagnosticMessage({
    code: "desktop_disconnected",
    phase: "run",
    stage: "native_stream",
    operationId: "20cd1dc9-8f20-48c4-9704-a40b296c3667",
  });
  const card = mount(message);
  // Only the visible paragraphs count: the diagnostic stays folded under Details.
  const visible = Array.from(card.querySelectorAll("p"))
    .map((p) => p.textContent)
    .join(" ");
  expect(visible).toContain(
    "Desktop could not confirm the result. Review what it already did before continuing.",
  );
  expect(visible).not.toContain("check existing results before retrying");
  expect(visible).not.toContain("native_stream");
  expect(card.querySelector("details pre")?.textContent).toBe(message);
  expect(card.querySelector('[role="status"]')).not.toBeNull();
});
it("keeps a short readable failure visible without a details fold", () => {
  const card = mount("The routine file was not found.");
  expect(card.textContent).toContain("The routine file was not found.");
  expect(card.querySelector("details")).toBeNull();
});
it("offers one action to open the computer settings when the failure needs a workspace or PC", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const openSettings = vi.fn();
  act(() =>
    root!.render(
      <ConversationFailureCard
        error={DESKTOP_OFFLINE_ERROR}
        onOpenComputerSettings={openSettings}
      />,
    ),
  );
  const button = container.querySelector<HTMLButtonElement>(
    '[data-testid="conversation-failure-settings"]',
  )!;
  expect(button.textContent).toBe("Open computer settings");
  act(() => button.click());
  expect(openSettings).toHaveBeenCalledOnce();
});
it("never offers the settings action for a model failure", () => {
  const openSettings = vi.fn();
  const card = mount("WORK_INCOMPLETE: Automatic continuation budget reached.", openSettings);
  expect(card.querySelector('[data-testid="conversation-failure-settings"]')).toBeNull();
  expect(openSettings).not.toHaveBeenCalled();
});
