// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Meeting, addressed } from "./meeting";
const model = vi.fn(),
  task = vi.fn(),
  meeting = vi.fn();
vi.mock("../../lib/rpc", () => ({
  rpcForSpace: () => ({ threads: { meeting: model }, taskInbox: { start: task } }),
}));
vi.mock("../../lib/desktop", () => ({
  desktopBridge: () => ({ meeting, localVoice: { status: async () => ({ ready: true }) } }),
}));
it("matches complete wake names, ignoring accents and punctuation", () => {
  expect(addressed("¡Hola, MÍCO! ¿Qué tal?", "Mico")).toBe(true);
  expect(addressed("dinámico", "mico")).toBe(false);
  expect(addressed("hola", " ")).toBe(false);
});
it("requires consent, cancels delayed speech and starts only a reviewed task", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  Element.prototype.scrollIntoView ??= () => {};
  const root = createRoot(document.createElement("div"));
  const click = async (el: Element | null) =>
    act(async () => {
      (el as HTMLElement).click();
    });
  const button = (name: string) =>
    [...document.querySelectorAll("button")].find((el) => el.textContent?.includes(name))!;
  let resolve!: (answer: { answer: string }) => void;
  model.mockImplementation(({ mode }) =>
    mode === "reply"
      ? new Promise((r) => {
          resolve = r;
        })
      : Promise.resolve({ answer: "Summary" }),
  );
  meeting.mockImplementation(async ({ command }) =>
    command === "poll" ? "Mico, review plan" : command === "start" ? "AI" : "",
  );
  try {
    await act(async () =>
      root.render(<Meeting userId="owner" spaceId="space" botId="bot" name="Mico" es={false} close={() => {}} />),
    );
    const input = document.querySelector("input[type=url]")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "https://meet.google.com/abc-defg-hij",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(button("Open Meet").disabled).toBe(true);
    await click(document.querySelector('[role="switch"]'));
    await click(button("Open Meet"));
    expect(meeting).toHaveBeenCalledWith(expect.objectContaining({ command: "open", consent: true }));
    await click(button("Admitted"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(750);
    });
    expect(model.mock.calls.at(-1)?.[0].mode).toBe("reply");
    await click(button("Pause"));
    await act(async () => resolve({ answer: "stale" }));
    expect(meeting.mock.calls.some(([r]) => r.command === "speak")).toBe(false);
    await click(button("Review as task"));
    expect(task).not.toHaveBeenCalled();
    await click(button("Start task"));
    expect(task).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ botId: "bot", text: "Mico, review plan" }),
    );
    await click(button("Leave and summarize"));
    expect(document.body.textContent).toContain("Summary");
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
