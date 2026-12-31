// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { attachmentMaxBytes } from "@mycellios/contracts";
import { attachmentsForThread } from "@mycellios/core";
import { act, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import { type PickedAttachment, settlePickedAttachments } from "./pick-attachments-filter";

// Use the screen's hooks and handler without loading a native picker or navigation stack.
const testFileUrl = import.meta.url;
const source = readFileSync(new URL("../app/thread.tsx", testFileUrl), "utf8");
const handlers = ts.transpileModule(
  [
    source.slice(source.indexOf("  const activeBotId ="), source.indexOf("  const routeName =")),
    source.slice(source.indexOf("  const pickerEpoch ="), source.indexOf("  const composerRef =")),
    source.slice(
      source.indexOf("  function isCurrentTarget("),
      source.indexOf("  // The route draws"),
    ),
    source.slice(
      source.indexOf("  async function addAttachments("),
      source.indexOf("  useFileDrop("),
    ),
    "return addAttachments;",
  ].join("\n"),
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;

type Result = { attachments: PickedAttachment[]; skipped: { name: string; reason: string }[] };
const file: PickedAttachment = {
  id: "picked",
  name: "note.txt",
  mimeType: "text/plain",
  contentBase64: "YQ==",
};

it.each(["same chat", "another chat", "round trip", "new session", "unmount"] as const)(
  "delivers a pending native selection only to its original visit (%s)",
  async (scenario) => {
    let generation = 1;
    const setPendingAttachments = vi.fn();
    const setAttachmentNotice = vi.fn();
    let pick!: (picker: () => Promise<Result>) => Promise<void>;
    function Screen({ botId }: { botId: string }) {
      const scope = {
        useEffect,
        useRef,
        botId,
        groupId: undefined,
        threadKey: botId,
        sessionEpoch: generation,
        currentSessionGeneration: () => generation,
        pendingAttachments: [],
        setPendingAttachments,
        setAttachmentNotice,
        attachmentMaxBytes,
        uploadConfig: {},
        attachmentsForThread,
        settlePickedAttachments,
        newClientNonce: () => "draft-id",
        formatAttachmentSkip: ({ name }: { name: string }) => name,
        t: (text: string) => text,
      };
      pick = new Function(...Object.keys(scope), handlers)(...Object.values(scope));
      return null;
    }

    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const root = createRoot(document.createElement("div"));
    const visit = (botId: string) => act(() => root.render(<Screen botId={botId} />));
    try {
      visit("a");
      let finish!: (value: Result) => void;
      const pending = new Promise<Result>((resolve) => {
        finish = resolve;
      });
      const picker = vi.fn(() => pending);
      const adding = pick(picker);
      if (scenario === "another chat" || scenario === "round trip") visit("b");
      if (scenario === "round trip") visit("a");
      // The session can change before React has rendered the new owner.
      if (scenario === "new session") generation++;
      if (scenario === "unmount") act(() => root.render(null));
      finish({ attachments: [file], skipped: [{ name: "lost.txt", reason: "read failed" }] });
      await adding;
      expect(picker).toHaveBeenCalledOnce();
      if (scenario === "same chat") {
        expect(setPendingAttachments).toHaveBeenCalledOnce();
        expect(setPendingAttachments.mock.calls[0]![0]([])).toEqual([
          { ...file, id: "draft-id", threadKey: "a" },
        ]);
        expect(setAttachmentNotice).toHaveBeenCalledOnce();
      } else {
        expect(setPendingAttachments).not.toHaveBeenCalled();
        expect(setAttachmentNotice).not.toHaveBeenCalled();
      }
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  },
);
