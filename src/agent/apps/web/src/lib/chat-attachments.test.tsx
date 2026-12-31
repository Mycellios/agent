// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatAttachmentProvider, useChatAttachments } from "./chat-attachments";
import { composerHoldsUnsavedWork } from "./composer-draft";

let root: Root;
let drafts: ReturnType<typeof useChatAttachments>;
const revoke = vi.fn();
const owner = "user:space";
const main = "bot:one";
const other = "bot:two";
const task = "bot:one:task:private";
const fresh = "bot:one:new-conversation";
const file = new File(["Photo"], "image.png", { type: "image/png" });

function Screen() {
  drafts = useChatAttachments();
  return null;
}
function render(scope: string, screen = main) {
  act(() =>
    root.render(
      <ChatAttachmentProvider key={scope}>
        <Screen key={screen} />
      </ChatAttachmentProvider>,
    ),
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("URL", { createObjectURL: vi.fn(() => "blob:photo"), revokeObjectURL: revoke });
  revoke.mockClear();
  root = createRoot(document.createElement("div"));
  render(owner);
});
afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it("retains pending files across views and releases previews on an account or Space change", () => {
  act(() => {
    drafts.pick(main, [file], 10);
    drafts.pick(task, [new File(["Task"], "private.txt")], 10);
  });
  render(owner, "dashboard");
  expect(drafts.get(main).files[0]?.file).toBe(file);
  expect(drafts.get(task).files[0]?.file.name).toBe("private.txt");
  expect(drafts.get(other).files).toHaveLength(0);
  expect(drafts.get(fresh).files).toHaveLength(0);
  expect(composerHoldsUnsavedWork()).toBe(true);
  expect(revoke).not.toHaveBeenCalled();
  render("another:space");
  expect(drafts.get(main).files).toHaveLength(0);
  expect(drafts.get(task).files).toHaveLength(0);
  expect(composerHoldsUnsavedWork()).toBe(false);
  expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:photo");
});

it("keeps duplicate picks distinct and only clears files included in the completed send", () => {
  act(() => {
    drafts.pick(main, [file], 10);
    drafts.pick(main, [file], 10);
  });
  const [first, second] = drafts.get(main).files;
  expect(first!.id).not.toBe(second!.id);
  act(() => drafts.discard(main, [second!]));
  expect(drafts.get(main).files).toEqual([first]);
  act(() => {
    expect(drafts.beginSend(main)).toBe(true);
    expect(drafts.beginSend(main)).toBe(false);
    drafts.pick(main, [new File(["Next"], "later.txt")], 10);
    drafts.discard(main, [first!]);
    drafts.endSend(main);
  });
  expect(drafts.get(main).files.map((item) => item.file.name)).toEqual(["later.txt"]);
  expect(revoke).toHaveBeenCalledTimes(2);
  expect(drafts.get(main).sending).toBe(false);
});

it("keeps the next rejection visible when an earlier upload finishes", () => {
  act(() => {
    drafts.pick(main, [file], 10);
  });
  const earlier = drafts.get(main).files;
  act(() => {
    drafts.beginSend(main);
    drafts.pick(main, [new File([], "empty.txt")], 10);
    drafts.discard(main, earlier);
    drafts.endSend(main);
  });
  expect(drafts.get(main).notice?.skipped).toEqual([{ name: "empty.txt", reason: "empty" }]);
});

it("does not release a preview twice after a late acknowledgement from another account", () => {
  act(() => {
    drafts.pick(main, [file], 10);
  });
  const prior = drafts;
  const submitted = prior.get(main).files;
  render("next:space");
  act(() => prior.discard(main, submitted));
  expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:photo");
});

it("checks consecutive pastes against current capacity and keeps the notice in its own draft", () => {
  act(() => {
    const notes = new File(["Note"], "notes.txt");
    drafts.pick(task, Array(19).fill(notes), 10);
    expect(drafts.pick(task, [notes, notes], 10)).toEqual({ added: 1, skipped: true });
  });
  expect(drafts.get(task).files).toHaveLength(20);
  expect(drafts.get(task).notice?.skipped).toEqual([{ name: "notes.txt", reason: "count" }]);
  expect(drafts.get(main).notice).toBeNull();
});

it("keeps a retry scoped to the same message, thread and signed-in Space", () => {
  const { attempts } = drafts;
  const first = attempts.start(main, "unchanged");
  render(owner, "tasks");
  render(owner, "dashboard");
  expect(drafts.attempts.start(main, "unchanged")).toBe(first);
  expect(drafts.attempts.start(task, "unchanged")).not.toBe(first);
  const edited = drafts.attempts.start(main, "replaced");
  expect(edited).not.toBe(first);
  attempts.forget(main, first);
  expect(drafts.attempts.start(main, "replaced")).toBe(edited);
  render("another:space");
  expect(drafts.attempts.start(main, "replaced")).not.toBe(edited);
  expect(attempts.start(main, "replaced")).not.toBe(edited);
});

it("preserves an unconfirmed first message on the destination even without files", () => {
  const first = drafts.attempts.start(fresh, "message");
  act(() => drafts.move(fresh, task, []));
  drafts.attempts.forget(fresh, first);
  expect(drafts.attempts.start(task, "message")).toBe(first);
  expect(drafts.attempts.start(fresh, "message")).not.toBe(first);
});

it("moves only the submitted files to the new thread when delivery is uncertain", () => {
  act(() => {
    drafts.pick(fresh, [file], 10);
  });
  const submitted = drafts.get(fresh).files;
  act(() => {
    drafts.pick(fresh, [new File(["Next"], "next.txt")], 10);
    drafts.move(fresh, task, submitted);
  });
  expect(drafts.get(fresh).files.map((item) => item.file.name)).toEqual(["next.txt"]);
  expect(drafts.get(task).files[0]).toMatchObject({ id: submitted[0]!.id, threadKey: task });
  expect(drafts.get(main).files).toHaveLength(0);
  expect(revoke).not.toHaveBeenCalled();
});
