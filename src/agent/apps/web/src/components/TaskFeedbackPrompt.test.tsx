// @vitest-environment jsdom
import type { Run } from "@mycellios/contracts";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TaskFeedbackPrompt } from "./TaskFeedbackPrompt";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
}));

type Turn = Pick<Run, "id" | "status" | "trigger">;
let root: Root;
let host: HTMLDivElement;
const onAnswer = vi.fn();
const show = (run: Turn | null) => act(() => root.render(<TaskFeedbackPrompt run={run} onAnswer={onAnswer} />));
const turn = (status: Turn["status"], id = "run-1", trigger: Turn["trigger"] = "user"): Turn => ({ id, status, trigger });
const button = (name: string) =>
  [...host.querySelectorAll("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent) === name)!;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  onAnswer.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("asks only when a watched task of the person finishes", () => {
  show(turn("completed"));
  expect(host.textContent).toBe("");
  show(turn("running", "run-2"));
  expect(host.textContent).toBe("");
  show(turn("completed", "run-2"));
  expect(host.textContent).toContain("Did this help you?");
  show(turn("running", "run-3"));
  expect(host.textContent).toBe("");
  show(turn("failed", "run-3"));
  expect(host.textContent).toBe("");
  show(turn("running", "run-4", "routine"));
  show(turn("completed", "run-4", "routine"));
  expect(host.textContent).toBe("");
});

it.each([["Yes", true], ["Not yet", false], ["Dismiss", null]] as const)("saves %s", async (name, useful) => {
  show(turn("running"));
  show(turn("completed"));
  await act(async () => button(name).click());
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith("run-1", useful);
});

it("keeps the question and says so when saving fails", async () => {
  onAnswer.mockRejectedValue(new Error("offline"));
  show(turn("running"));
  show(turn("completed"));
  await act(async () => button("Yes").click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not save your answer");
  expect(button("Yes").disabled).toBe(false);
});
