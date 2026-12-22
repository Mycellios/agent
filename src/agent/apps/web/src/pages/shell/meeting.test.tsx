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
it.each(["finish", "invalid session", "invalid finish", "skipped segment", "partial tail"])("handles poll retries and %s", async (scenario) => {
  vi.clearAllMocks();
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
      root.render(
        <Meeting userId="owner" spaceId="space" botId="bot" name="Mico" es={false} close={() => {}} />,
      ),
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
    meeting.mockRejectedValueOnce(new Error("Enable microphone after admission"));
    await click(button("Admitted"));
    expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/unmute/);
    await click(button("Admitted"));
    meeting.mockRejectedValueOnce(new Error("Meeting transcription retry"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(750);
    });
    expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/retry/i);
    expect(button("Pause")).toBeDefined();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(750);
    });
    expect(document.querySelector('[role="alert"]')).toBeNull();
    if (scenario === "invalid session") {
      meeting.mockRejectedValueOnce(new Error("Invalid session"));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(750);
      });
      expect(button("Pause")).toBeUndefined();
      expect(meeting.mock.calls.at(-1)?.[0].command).toBe("leave");
      await act(async () => resolve({ answer: "stale" }));
      expect(meeting.mock.calls.some(([r]) => r.command === "speak")).toBe(false);
      return;
    }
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
    await click(button("Resume"));
    let complete!: (text: string) => void;
    let skip!: (error: Error) => void;
    meeting.mockImplementationOnce(
      () =>
        new Promise((r, reject) => {
          skip = reject;
          complete = r;
        }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(750);
    });
    if (scenario === "invalid finish")
      meeting.mockRejectedValueOnce(new Error("Invalid session"));
    else if (scenario === "partial tail")
      meeting.mockResolvedValueOnce({
        text: "first\nlast phrase",
        skipped: true,
      });
    else meeting.mockResolvedValueOnce("last phrase");
    await click(button("Leave and summarize"));
    if (scenario === "skipped segment") {
      await act(async () => skip(new Error("Meeting transcription skipped")));
    } else await act(async () => complete("in flight"));
    if (scenario === "partial tail" || scenario === "skipped segment") {
      const transcript = model.mock.calls.at(-1)?.[0].transcript;
      expect(transcript).toContain(
        scenario === "partial tail"
          ? "Meet · in flight\nMeet · first\nlast phrase"
          : "Meet · last phrase",
      );
      expect(document.body.textContent).toContain("Summary");
      const warning = document.querySelector('[role="alert"]')?.textContent;
      expect(warning).toMatch(/could not be transcribed/);
      const download = vi.fn((_file: Blob) => "blob:notes");
      vi.stubGlobal("URL", class extends URL {
        static override createObjectURL = download;
      });
      const clickLink = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
      await click(button("Save notes"));
      expect(clickLink).toHaveBeenCalledOnce();
      const file = download.mock.calls[0]![0];
      vi.useRealTimers();
      const reader = new FileReader();
      const saved = new Promise<string>((resolve, reject) => {
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsText(file);
      });
      expect(await saved).toContain(warning);
      expect(await saved).toContain("last phrase");
      expect(await saved).toContain("Summary");
      return;
    }
    if (scenario === "invalid finish") {
      expect(model.mock.calls.some(([r]) => r.mode === "summary")).toBe(false);
      expect(meeting.mock.calls.at(-1)?.[0].command).toBe("leave");
      return;
    }
    expect(model.mock.calls.at(-1)?.[0].transcript).toContain(
      "Meet · in flight\nMeet · last phrase",
    );
    expect(document.body.textContent).toContain("Summary");
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
