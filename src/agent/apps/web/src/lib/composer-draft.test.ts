import { describe, expect, it } from "vitest";

import {
  appendComposerDraft,
  beginComposerDraftSubmission,
  composerDraftStorageKey,
  readComposerContent,
  readComposerDraft,
  settleComposerDraftSubmission,
  writeComposerDraft,
} from "./composer-draft.js";

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

describe("composer drafts", () => {
  it("scopes stored drafts per thread", () => {
    expect(composerDraftStorageKey("bot:1")).toBe("mycellios.composerDraft.bot:1");
    expect(composerDraftStorageKey("group:2")).toBe("mycellios.composerDraft.group:2");
  });

  it("round-trips a draft and clears the key when empty", () => {
    const storage = memoryStorage();
    expect(readComposerDraft("bot:1", storage)).toBe("");
    writeComposerDraft("bot:1", "hello @ada", storage);
    expect(readComposerDraft("bot:1", storage)).toBe("hello @ada");
    expect(readComposerDraft("group:2", storage)).toBe("");
    writeComposerDraft("bot:1", "", storage);
    expect(readComposerDraft("bot:1", storage)).toBe("");
  });

  it("keeps routing and text together, private to the original account and Space", () => {
    const key = "bot:private";
    const group = { kind: "group" as const, id: "team", name: "Design" };
    const draft = { text: "Please review", scope: "one", mentions: [group] };
    writeComposerDraft(key, draft, null);
    expect(readComposerDraft(key, null)).toBe("");
    expect(readComposerContent(key, "one")).toEqual(draft);
    expect(readComposerContent(key, "two")).toEqual({ text: "", mentions: [], scope: "two" });
    appendComposerDraft(key, "Notes", "one");
    expect(readComposerContent(key, "one")).toEqual({ ...draft, text: "Please review\n\nNotes" });
    const first = beginComposerDraftSubmission(key, draft);
    const redirected = { ...draft, mentions: [{ ...group, id: "next" }] };
    writeComposerDraft(key, redirected);
    settleComposerDraftSubmission(key, first, true);
    expect(readComposerContent(key, "one")).toEqual(redirected);
    expect(appendComposerDraft(key, "Other", "two")).toBe("Other");
    expect(readComposerContent(key, "two").mentions).toEqual([]);
    writeComposerDraft(key, "", memoryStorage());
  });

  it("does not turn pasted serialized text into recipients or routine actions", () => {
    const storage = memoryStorage();
    writeComposerDraft(
      "from",
      {
        text: "review",
        scope: "one",
        mentions: [{ kind: "routine", id: "id", name: "Report" }],
      },
      storage,
    );
    const pasted = storage.getItem(composerDraftStorageKey("from"))!;
    writeComposerDraft("to", pasted, storage);
    expect(readComposerDraft("to", storage)).toBe(pasted);
  });

  it("tolerates missing storage", () => {
    expect(readComposerDraft("bot:1", null)).toBe("");
    expect(() => writeComposerDraft("bot:1", "hi", null)).not.toThrow();
  });
});
