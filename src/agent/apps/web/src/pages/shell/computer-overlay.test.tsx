// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { Bot, ComputerStatus, NativeScreenRequest, NativeScreenResult } from "@mycellios/contracts";
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@mycellios/ui-web", () => ({
  BotAvatar: () => null,
  Button: ({
    variant: _variant,
    size: _size,
    ...props
  }: ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button type="button" {...props} />
  ),
  DropdownMenuItem: (props: ComponentProps<"button">) => <button type="button" {...props} />,
}));
// The menu is mocked open, so its items can be found and clicked directly.
vi.mock("../../components/ComputerMaintenanceActions", () => ({
  ComputerMaintenanceActions: ({ leadingItems }: { leadingItems?: ReactNode }) => (
    <div data-testid="computer-more-menu">{leadingItems}</div>
  ),
}));
vi.mock("../../components/teach/TeachCaptureOverlay", () => ({ TeachCaptureOverlay: () => null }));
vi.mock("../../components/teach/TeachComputerOverlay", () => ({
  TeachComputerOverlayControl: () => <div data-testid="teach-computer-control" />,
}));
vi.mock("../../components/teach/TeachRecordingChrome", () => ({
  TeachRecordingChrome: () => null,
  TeachStopButton: () => null,
}));

import { ComputerOverlay } from "./computer-overlay";

let container: HTMLDivElement;
let root: Root;

const bot = { id: "bot-1", name: "Ada", color: "ink", status: "idle" } as Bot;

function computer(state: ComputerStatus["state"]): ComputerStatus {
  return {
    botId: "bot-1",
    mode: "team",
    kind: "boat",
    state,
    controlHolder: "none",
    controlBotId: null,
    takeoverRequested: false,
    screenAvailable: false,
    screenWidth: 1280,
    screenHeight: 800,
    homeRevision: null,
    busyBotName: null,
    canUpdate: false,
    terminalAvailable: false,
  };
}

async function render(
  state: ComputerStatus["state"],
  onStart = vi.fn(),
  overrides: Partial<ComponentProps<typeof ComputerOverlay>> = {},
) {
  await act(async () => {
    root.render(
      <ComputerOverlay
        bot={bot}
        computer={computer(state)}
        computerViewport={null}
        recordingSkill={null}
        teachBusy={false}
        hasControl={false}
        composerRunning={false}
        sending={false}
        booting={false}
        sendError={null}
        embeddedScreenUrl={null}
        screenFrameRef={() => undefined}
        computerScreenError={null}
        computerBooting={null}
        onStopTeaching={() => undefined}
        onStopRun={() => undefined}
        onRelease={async () => undefined}
        onTakeControl={() => undefined}
        onStart={onStart}
        onRefreshTeaching={async () => undefined}
        onRefreshComputer={async () => undefined}
        onClose={() => undefined}
        {...overrides}
      />,
    );
  });
  return onStart;
}

function startButton() {
  return [...container.querySelectorAll("button")].find((button) => button.textContent === "Start");
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

it("views a paired PC, grants control separately and closes the native viewer", async () => {
  const states: Record<NativeScreenRequest["action"], NativeScreenResult> = {
    status: { state: "available" }, open: { state: "viewing" },
    frame: { state: "viewing", jpeg: "dGVzdA==" }, control: { state: "controlling" },
    release: { state: "viewing" }, input: { state: "controlling" }, close: { state: "closed" },
  };
  const nativeScreen = vi.fn(async (request: NativeScreenRequest) => states[request.action]);
  await render("running", vi.fn(), { computer: { ...computer("running"), kind: "desktop" }, nativeScreen });
  const button = (label: string) => [...container.querySelectorAll("button")].find(element => element.textContent === label);
  expect(button("Take control")).toBeUndefined();
  await act(async () => button("View screen")!.click());
  expect(container.querySelector("img")?.src).toBe("data:image/jpeg;base64,dGVzdA==");
  expect(container.textContent).toContain("View only");
  await act(async () => button("Take control")!.click());
  expect(container.textContent).toContain("You have control");
  await act(async () => button("Release control")!.click());
  expect(container.textContent).toContain("View only");
  await act(async () => button("Stop sharing")!.click());
  expect(container.querySelector("img")).toBeNull();
  expect(nativeScreen.mock.calls.map(([request]) => request.action)).toEqual(["status", "open", "frame", "control", "release", "close"]);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("offers Start for a stopped computer instead of a bare label", async () => {
  const onStart = await render("stopped");
  expect(container.textContent).toContain("Computer is stopped");
  await act(async () => startButton()?.click());
  expect(onStart).toHaveBeenCalledOnce();
});

it("offers Start for an asleep computer", async () => {
  await render("suspended");
  expect(container.textContent).toContain("Computer is asleep");
  expect(startButton()).toBeDefined();
});

it("says it is connecting while a running computer's screen is not ready yet", async () => {
  await render("running");
  expect(container.querySelector("[data-testid=computer-connecting]")?.textContent).toBe(
    "Connecting…",
  );
});

it("still offers screen control for a running remote computer", async () => {
  const onTakeControl = vi.fn();
  await render("running", vi.fn(), { onTakeControl });
  await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent === "Take control")?.click());
  expect(onTakeControl).toHaveBeenCalledOnce();
});

it("shows local execution without offering screen control, and keeps Stop and Back to chat", async () => {
  const onStopRun = vi.fn();
  const onClose = vi.fn();
  await render("running", vi.fn(), {
    computer: { ...computer("running"), kind: "desktop", mode: "isolated" },
    composerRunning: true,
    embeddedScreenUrl: "https://screen.example.test/",
    onStopRun,
    onClose,
  });
  expect(container.textContent).toContain("Local computer");
  expect(container.textContent).not.toContain("Take control");
  expect(container.querySelector("iframe")).toBeNull();
  expect(container.querySelector("[data-testid=teach-computer-control]")).toBeNull();
  await act(async () => container.querySelector<HTMLButtonElement>("[data-testid=computer-overlay-stop]")?.click());
  await act(async () => [...container.querySelectorAll("button")].find(button => button.textContent === "Back to chat")?.click());
  expect(onStopRun).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
});

it("answers a waiting request with one primary action and keeps the rest in the menu", async () => {
  const onRelease = vi.fn(async () => undefined);
  const onStopRun = vi.fn();
  await act(async () =>
    root.render(
      <ComputerOverlay
        bot={bot}
        computer={{
          ...computer("running"),
          controlHolder: "user",
          controlBotId: "bot-1",
          takeoverRequested: true,
        }}
        computerViewport={null}
        recordingSkill={null}
        teachBusy={false}
        hasControl
        composerRunning
        sending={false}
        booting={false}
        sendError={null}
        embeddedScreenUrl={null}
        screenFrameRef={() => undefined}
        computerScreenError={null}
        computerBooting={null}
        onStopTeaching={() => undefined}
        onStopRun={onStopRun}
        onRelease={onRelease}
        onTakeControl={() => undefined}
        onStart={() => undefined}
        onRefreshTeaching={async () => undefined}
        onRefreshComputer={async () => undefined}
        onClose={() => undefined}
      />,
    ),
  );
  const actions = container.querySelector("[data-testid=computer-chrome-actions]");
  const menu = container.querySelector("[data-testid=computer-more-menu]");
  const visible = [...(actions?.querySelectorAll("button") ?? [])]
    .filter((button) => !menu?.contains(button))
    .map((button) => button.textContent || button.getAttribute("aria-label"));
  expect(visible).toEqual(["I’m done", "Close computer"]);
  await act(async () => (menu?.querySelector("[data-testid=computer-skip]") as HTMLButtonElement).click());
  expect(onRelease).toHaveBeenCalledWith("skipped");
  await act(async () =>
    (menu?.querySelector("[data-testid=computer-overlay-stop]") as HTMLButtonElement).click(),
  );
  expect(onStopRun).toHaveBeenCalledOnce();
});

it("offers Show desktop only while a held handoff shows the waiting tab", async () => {
  const onShowDesktop = vi.fn();
  const props = (tabView: boolean, hasControl: boolean) => (
    <ComputerOverlay
      bot={bot}
      computer={{ ...computer("running"), controlHolder: "user", controlBotId: "bot-1" }}
      computerViewport={null}
      recordingSkill={null}
      teachBusy={false}
      hasControl={hasControl}
      composerRunning={false}
      sending={false}
      booting={false}
      sendError={null}
      embeddedScreenUrl={null}
      screenFrameRef={() => undefined}
      computerScreenError={null}
      computerBooting={null}
      onStopTeaching={() => undefined}
      onStopRun={() => undefined}
      onRelease={async () => undefined}
      tabView={tabView}
      onShowDesktop={onShowDesktop}
      onTakeControl={() => undefined}
      onStart={() => undefined}
      onRefreshTeaching={async () => undefined}
      onRefreshComputer={async () => undefined}
      onClose={() => undefined}
    />
  );
  const showDesktop = () => container.querySelector("[data-testid=computer-show-desktop]");
  await act(async () => root.render(props(true, true)));
  expect(showDesktop()?.textContent).toBe("Show desktop");
  await act(async () => (showDesktop() as HTMLButtonElement).click());
  expect(onShowDesktop).toHaveBeenCalledOnce();
  await act(async () => root.render(props(false, true)));
  expect(showDesktop()).toBeNull();
  await act(async () => root.render(props(true, false)));
  expect(showDesktop()).toBeNull();
});
