// @vitest-environment jsdom
import { i18n } from "@lingui/core";
import { desktopDiagnosticMessage } from "@mycellios/contracts";
import { DESKTOP_HOME_OFFLINE_ERROR } from "@mycellios/core";
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) =>
      parts.reduce((s, p, i) => s + (i ? values[i - 1] : "") + p, ""),
  }),
}));
import { ComposerError } from "./composer-error";
let root: Root | undefined, container: HTMLDivElement | undefined;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
async function mount(copy?: ReturnType<typeof vi.fn>, onReviewRunMessage?: () => void, message?: string) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  document.elementFromPoint ??= () => null;
  vi.stubGlobal("navigator", { clipboard: copy ? { writeText: copy } : undefined });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const retry = vi.fn();
  await act(async () =>
    root!.render(
      <ComposerError
        sendError={null}
        runError={message ?? desktopDiagnosticMessage({
          code: "desktop_disconnected",
          phase: "run",
          stage: "poll",
          operationId: "12345678-1234-4321-8765-123456789abc",
        })}
        runErrorId="cm00000000000000000000002"
        onRunErrorPresented={vi.fn()}
        onOpenModels={vi.fn()}
        onOpenConnections={vi.fn()}
        onDismissError={vi.fn()}
        onRetryError={retry}
        onReviewRunMessage={onReviewRunMessage}
        textareaRef={createRef()}
      />,
    ),
  );
  return retry;
}
it("shows an unsettled charge without offering a paid replay", async () => {
  await mount(undefined, undefined, "The provider result or charge is still being checked. Do not submit a new paid request.");
  expect(container!.textContent).toContain("Charge under review");
  expect(container!.querySelector('[data-testid="composer-error-retry"]')).toBeNull();
});

it("copies the code and execution ID without retrying uncertain work", async () => {
  const copy = vi.fn().mockResolvedValue(undefined),
    retry = await mount(copy);
  const button = Array.from(container!.querySelectorAll("button")).find(
    (b) => b.textContent === "Copy diagnostics",
  )!;
  expect(container!.querySelector('[data-testid="composer-error-retry"]')).toBeNull();
  await act(async () => button.click());
  expect(JSON.parse(copy.mock.calls[0]![0])).toMatchObject({
    runId: "cm00000000000000000000002",
    code: "desktop_disconnected",
    outcome: "unconfirmed",
  });
  expect(container!.textContent).toContain("Copied");
  expect(retry).not.toHaveBeenCalled();
});
it("handles unavailable clipboard and leaves the execution ID selectable", async () => {
  const retry = await mount();
  const button = Array.from(container!.querySelectorAll("button")).find(
    (b) => b.textContent === "Copy diagnostics",
  )!;
  await act(async () => button.click());
  expect(container!.textContent).toContain(
    "Could not copy details. Select the execution ID instead.",
  );
  expect(container!.querySelector(".select-all")?.textContent).toBe("cm00000000000000000000002");
  expect(retry).not.toHaveBeenCalled();
});
it("links to the original message for an unconfirmed PC result", async () => {
  const review = vi.fn();
  const retry = await mount(undefined, review);
  expect(container!.querySelector('[role="alert"]')?.textContent).toContain(
    "Mycellios could not confirm what your PC completed.",
  );
  const button = container!.querySelector<HTMLButtonElement>('[data-testid="composer-error-action"]');
  expect(button?.textContent).toBe("View original message");
  expect(container!.querySelector('[data-testid="composer-error-retry"]')).toBeNull();
  await act(async () => button!.click());
  expect(review).toHaveBeenCalledOnce();
  expect(retry).not.toHaveBeenCalled();
});
it("opens the Mico's own PC choice when its PC is offline, not the account's computer settings", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const openMicoPc = vi.fn();
  const openComputer = vi.fn();
  await act(async () =>
    root!.render(
      <ComposerError
        sendError={null}
        runError={DESKTOP_HOME_OFFLINE_ERROR}
        runErrorId="cm00000000000000000000003"
        onRunErrorPresented={vi.fn()}
        onOpenModels={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenComputerSettings={openComputer}
        onOpenMicoPc={openMicoPc}
        onDismissError={vi.fn()}
        textareaRef={createRef()}
      />,
    ),
  );
  const button = container!.querySelector<HTMLButtonElement>('[data-testid="composer-error-action"]');
  expect(button?.textContent).toBe("Choose its PC");
  await act(async () => button!.click());
  expect(openMicoPc).toHaveBeenCalledOnce();
  expect(openComputer).not.toHaveBeenCalled();
});

it.each([
  ['402: {"type":"invalid_request_error","message":"Your OpenCode Go limit is used up. The workspace balance is empty."}', true],
  ["503: Service Unavailable", true],
  [DESKTOP_HOME_OFFLINE_ERROR, false],
])("offers the backup list only for a provider failure: %s", async (runError, offered) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const openModels = vi.fn();
  await act(async () =>
    root!.render(
      <ComposerError
        sendError={null}
        runError={runError}
        runErrorId="cm00000000000000000000004"
        onRunErrorPresented={vi.fn()}
        onOpenModels={openModels}
        onOpenConnections={vi.fn()}
        onDismissError={vi.fn()}
        textareaRef={createRef()}
      />,
    ),
  );
  const button = container!.querySelector<HTMLButtonElement>('[data-testid="composer-error-set-backups"]');
  expect(Boolean(button)).toBe(offered);
  if (button) {
    await act(async () => button.click());
    expect(openModels).toHaveBeenCalledOnce();
  }
});

it("hides credit purchase advice in the iOS chat and its expanded diagnostics", async () => {
  vi.stubGlobal("__mycelliosStore", true);
  await mount(undefined, undefined, '402: {"message":"Not enough model credits. Add credits in Billing or connect your own API key."}');
  expect(container?.querySelector("details")?.textContent).toContain("Not enough model credits");
  expect(container?.textContent).not.toMatch(/add credits|in billing/i);
});
