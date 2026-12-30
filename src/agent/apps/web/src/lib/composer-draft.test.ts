import { describe, expect, it } from "vitest";

import {
  appendComposerDraft,
  beginComposerDraftSubmission,
  composerDraftStorageKey,
  readComposerContent,
  readComposerDraft,
  savedMessageNonce,
  settleComposerDraftSubmission,
  submittedRoutines,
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

  it("retains only unconfirmed routines and scopes their retry to the original draft", () => {
    const key = "bot:multiple";
    const group = { kind: "group" as const, id: "team", name: "Design" };
    const first = { kind: "routine" as const, id: "one", name: "Daily" };
    const second = { kind: "routine" as const, id: "two", name: "Weekly" };
    const draft = { text: "Report", scope: "owner/space", mentions: [first, group, second] };
    const submission = beginComposerDraftSubmission(key, draft);
    const batch = submittedRoutines(key, draft.scope)!;
    expect(batch.nonce).toBeTruthy();
    expect(submittedRoutines(key, "another/space")).toBeUndefined();
    batch.confirm([first.id]);
    settleComposerDraftSubmission(key, submission, false);
    const remaining = { ...draft, mentions: [group, second] };
    expect(readComposerContent(key, draft.scope)).toEqual({
      ...remaining,
      routineNonce: batch.nonce,
    });
    const retry = beginComposerDraftSubmission(key, remaining);
    const again = submittedRoutines(key, draft.scope)!;
    expect(again.nonce).toBe(batch.nonce);
    again.confirm([second.id]);
    settleComposerDraftSubmission(key, retry, false);
    expect(readComposerContent(key, draft.scope)).toEqual({ ...draft, mentions: [group] });
    writeComposerDraft(key, "", memoryStorage());
  });

  it("never lets a late routine receipt rewrite the next draft", () => {
    const key = "bot:concurrent";
    const routine = { kind: "routine" as const, id: "one", name: "Daily" };
    const draft = { text: "A", scope: "owner/space", mentions: [routine] };
    const old = beginComposerDraftSubmission(key, draft);
    const batch = submittedRoutines(key, draft.scope)!;
    const next = { ...draft, text: "B" };
    writeComposerDraft(key, next);
    batch.confirm([routine.id]);
    settleComposerDraftSubmission(key, old, true);
    expect(readComposerContent(key, draft.scope)).toEqual(next);
    const sent = beginComposerDraftSubmission(key, next);
    expect(submittedRoutines(key, next.scope)?.nonce).not.toBe(batch.nonce);
    settleComposerDraftSubmission(key, sent, true);
    expect(readComposerDraft(key)).toBe("");
    writeComposerDraft(key, "", memoryStorage());
  });

  it("keeps the message receipt after the last routine, scoped to the exact pending delivery", () => {
    const key = "group:reload";
    const messageNonce = "6e473351-a028-4c4e-989e-e41543a92f37";
    const draft = { text: "Review this", scope: "owner/space", mentions: [] };
    const submission = beginComposerDraftSubmission(key, {
      ...draft,
      messageNonce,
      mentions: [{ kind: "routine", id: "digest", name: "Daily" }],
    });
    submittedRoutines(key, draft.scope)!.confirm(["digest"]);
    settleComposerDraftSubmission(key, submission, false);
    expect(savedMessageNonce(key, draft)).toBe(messageNonce);
    expect(savedMessageNonce(key, { ...draft, scope: "other/space" })).toBeUndefined();
    expect(savedMessageNonce(key, { ...draft, text: "A different request" })).toBeUndefined();
    expect(
      savedMessageNonce(key, {
        ...draft,
        mentions: [{ kind: "group", id: "team", name: "Design" }],
      }),
    ).toBeUndefined();
    expect(savedMessageNonce("group:else", draft)).toBeUndefined();
    const next = appendComposerDraft(key, "Notes", draft.scope);
    expect(savedMessageNonce(key, { ...draft, text: next })).toBeUndefined();
    writeComposerDraft(key, "", memoryStorage());
  });

  it("keeps a routine request when a saved label changes, never when its target changes", () => {
    const key = "bot:renamed";
    const routine = { kind: "routine" as const, id: "one", name: "Daily" };
    const draft = { text: "Review this", scope: "owner/space", mentions: [routine] };
    const initial = beginComposerDraftSubmission(key, draft);
    const nonce = submittedRoutines(key, draft.scope)!.nonce;
    settleComposerDraftSubmission(key, initial, false);
    const renamed = { ...routine, name: "Morning" };
    const retry = beginComposerDraftSubmission(key, { ...draft, mentions: [renamed] });
    expect(submittedRoutines(key, draft.scope)!.nonce).toBe(nonce);
    settleComposerDraftSubmission(key, retry, false);
    const other = beginComposerDraftSubmission(key, {
      ...draft,
      mentions: [{ ...renamed, id: "two" }],
    });
    expect(submittedRoutines(key, draft.scope)!.nonce).not.toBe(nonce);
    settleComposerDraftSubmission(key, other, true);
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
