/** Per-thread composer draft persistence (survives tab reloads and discards). */
import type { AgentSkillCatalogEntry } from "@mycellios/contracts";
import { COMPOSER_MENTION_KINDS, type ComposerMention } from "@mycellios/core";
import { newClientId } from "./client-id";
import { hasUnsavedEditorWork, setUnsavedEditorWork } from "./unsaved-editor-work";

export const COMPOSER_DRAFT_STORAGE_PREFIX = "mycellios.composerDraft.";

// Mentions change routing and can run a routine. Save them atomically with
// the text, without storing files, provider details or credentials.
type ComposerContent = {
  text: string;
  scope: string;
  mentions: ComposerMention[];
  routineNonce?: string;
  messageNonce?: string;
  skill?: Pick<AgentSkillCatalogEntry, "id" | "name"> | null;
};
type DraftInput = string | ComposerContent;
const draftMarker = "\u0000mycellios:mentions:1:";

function encodeDraft(input: DraftInput): string {
  if (
    typeof input === "string" ||
    (!input.mentions.length && !input.skill && !input.messageNonce)
  ) {
    const text = typeof input === "string" ? input : input.text;
    // Even a paste of an encoded record is just text.
    return text.startsWith(draftMarker) ? draftMarker + JSON.stringify(text) : text;
  }
  return (
    draftMarker +
    JSON.stringify({
      text: input.text,
      scope: input.scope,
      messageNonce: input.messageNonce,
      routineNonce: input.mentions.some((mention) => mention.kind === "routine")
        ? input.routineNonce
        : undefined,
      skill: input.skill ? { id: input.skill.id, name: input.skill.name } : undefined,
      mentions: input.mentions.map(({ kind, id, name }) => ({ kind, id, name })),
    })
  );
}

function validNonce(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "string" &&
      /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(value))
  );
}

function decodeDraft(raw: string): DraftInput {
  if (!raw.startsWith(draftMarker)) return raw;
  try {
    const saved = JSON.parse(raw.slice(draftMarker.length));
    if (typeof saved === "string") return saved;
    if (
      typeof saved?.text === "string" &&
      typeof saved.scope === "string" &&
      validNonce(saved.routineNonce) &&
      validNonce(saved.messageNonce) &&
      Array.isArray(saved.mentions) &&
      (saved.mentions.length || saved.skill || saved.messageNonce) &&
      (saved.skill === undefined ||
        (typeof saved.skill?.id === "string" && typeof saved.skill.name === "string")) &&
      saved.mentions.every(
        (item: ComposerMention) =>
          COMPOSER_MENTION_KINDS.includes(item?.kind) &&
          typeof item.id === "string" &&
          item.id.length > 0 &&
          typeof item.name === "string",
      )
    ) {
      return saved;
    }
  } catch {
    // Never recover a partial message with a missing or malformed destination.
  }
  return "";
}

type ComposerDraftSubmission = { text: string; stored: string; completedRoutines?: string[] };
const pendingSubmissions = new Map<string, ComposerDraftSubmission>();
const failedDraftWrites = new Map<string, string>();
const acceptedListeners = new Map<string, Set<(text: string) => void>>();
const queuedDraftWrites = new Map<string, string>();
let draftWriteTimer: ReturnType<typeof setTimeout> | undefined;
let lifecycleInstalled = false;

/** Keep keystrokes in memory immediately; batch synchronous storage off the input event. */
export function scheduleComposerDraft(threadKey: string, draft: DraftInput): void {
  if (!threadKey) return;
  pendingSubmissions.delete(threadKey);
  queuedDraftWrites.set(threadKey, encodeDraft(draft));
  if (!lifecycleInstalled && typeof window !== "undefined") {
    lifecycleInstalled = true;
    window.addEventListener("pagehide", flushComposerDrafts);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushComposerDrafts();
    });
  }
  // A fixed window also persists during continuous typing, not just after a pause.
  draftWriteTimer ??= setTimeout(() => { draftWriteTimer = undefined; flushComposerDrafts(); }, 150);
}

// The catalogue can rename a chip while the draft is closed. Only its kind
// and ID address a routine or group. Never reuse a receipt after retargeting.
function sameDraft(saved: ComposerContent, draft: ComposerContent): boolean {
  return (
    saved.scope === draft.scope &&
    saved.text === draft.text &&
    saved.skill?.id === draft.skill?.id &&
    saved.skill?.name === draft.skill?.name &&
    saved.mentions.length === draft.mentions.length &&
    saved.mentions.every(
      ({ kind, id }, index) =>
        draft.mentions[index]?.kind === kind && draft.mentions[index]?.id === id,
    )
  );
}

export function savedMessageNonce(threadKey: string, draft: ComposerContent): string | undefined {
  const previous = readComposerContent(threadKey, draft.scope);
  return sameDraft(previous, draft) ? previous.messageNonce : undefined;
}

export function beginComposerDraftSubmission(
  threadKey: string,
  draft: DraftInput,
): ComposerDraftSubmission {
  if (typeof draft !== "string" && draft.mentions.some((mention) => mention.kind === "routine")) {
    // The task can already exist when an HTTP reply is lost. This key identifies
    // only the routine batch, independently of the message and its local files.
    const previous = readComposerContent(threadKey, draft.scope);
    draft = {
      ...draft,
      routineNonce:
        sameDraft(previous, draft) && previous.routineNonce ? previous.routineNonce : newClientId(),
    };
  }
  writeComposerDraft(threadKey, draft);
  const submission = {
    text: typeof draft === "string" ? draft : draft.text,
    stored: encodeDraft(draft),
  };
  pendingSubmissions.set(threadKey, submission);
  return submission;
}

/** Capture the first submitted prompt before the person can start the next draft.
 * Its serialized text alone cannot restore the chosen mentions or skill for a retry. */
export function submittedComposerContent(
  threadKey: string,
  scope: string,
  text: string,
): DraftInput {
  const submitted = pendingSubmissions.get(threadKey);
  if (!submitted) return text;
  const saved = decodeDraft(submitted.stored);
  return typeof saved === "object" && saved.scope === scope ? saved : text;
}

/** Capture the routine receipt before the person can switch to a different draft. */
export function submittedRoutines(threadKey: string, scope: string) {
  const submission = pendingSubmissions.get(threadKey);
  if (!submission) return;
  const draft = decodeDraft(submission.stored);
  if (typeof draft === "string" || draft.scope !== scope || !draft.routineNonce) return;
  return {
    nonce: draft.routineNonce,
    confirm(ids: string[]) {
      if (!ids.length || pendingSubmissions.get(threadKey) !== submission) return;
      submission.completedRoutines = ids;
      if (readStoredDraft(threadKey) !== submission.stored) return;
      const remaining = {
        ...draft,
        mentions: draft.mentions.filter(
          (item) => item.kind !== "routine" || !ids.includes(item.id),
        ),
      };
      // The message still awaits its own receipt. Retire only acknowledged chips,
      // including in a composer remounted while the routines were starting.
      writeComposerDraft(threadKey, remaining);
      submission.stored = encodeDraft(remaining);
      pendingSubmissions.set(threadKey, submission);
      for (const listener of replacedListeners.get(threadKey) ?? []) listener(draft.text, ids);
    },
  };
}

export function settleComposerDraftSubmission(
  threadKey: string,
  submission: ComposerDraftSubmission,
  accepted: boolean,
): void {
  if (pendingSubmissions.get(threadKey) !== submission) return;
  pendingSubmissions.delete(threadKey);
  if (!accepted || readStoredDraft(threadKey) !== submission.stored) return;
  writeComposerDraft(threadKey, "");
  for (const listener of acceptedListeners.get(threadKey) ?? []) listener(submission.text);
}

let unsavedWork = false;

/**
 * The shell reports work a reload would lose: a send (typed or spoken) until the server answers,
 * or picked attachments, which live only in memory.
 */
export function setComposerUnsavedWork(pending: boolean, key?: string): void {
  if (key !== undefined) setUnsavedEditorWork(key, pending);
  else unsavedWork = pending;
}

/** A send waiting for its answer, or attachments that only exist in memory. */
export function composerHoldsUnsavedWork(): boolean {
  return pendingSubmissions.size > 0 || unsavedWork || queuedDraftWrites.size > 0 || failedDraftWrites.size > 0 || hasUnsavedEditorWork();
}

/** Unsaved composer work, or saved text in any composer that has not been sent. */
export function hasUnsentComposerDraft(storage: Storage | null = null): boolean {
  if (composerHoldsUnsavedWork()) return true;
  try {
    const drafts = storage ?? localStorage;
    for (let index = 0; index < drafts.length; index++) {
      const key = drafts.key(index);
      if (key?.startsWith(COMPOSER_DRAFT_STORAGE_PREFIX) && drafts.getItem(key)) return true;
    }
  } catch {
    // Without storage the draft lives only in memory, so treat it as unsent.
    return true;
  }
  return false;
}

export function subscribeComposerDraftAccepted(
  threadKey: string,
  listener: (text: string) => void,
): () => void {
  let listeners = acceptedListeners.get(threadKey);
  if (!listeners) {
    listeners = new Set();
    acceptedListeners.set(threadKey, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) acceptedListeners.delete(threadKey);
  };
}

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function getLocalStorage(): DraftStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function composerDraftStorageKey(threadKey: string): string {
  return `${COMPOSER_DRAFT_STORAGE_PREFIX}${threadKey}`;
}

/** Plain-text views must never submit a draft with recipients they cannot display. */
export function readComposerDraft(
  threadKey: string,
  storage: DraftStorage | null = getLocalStorage(),
): string {
  const draft = decodeDraft(readStoredDraft(threadKey, storage));
  return typeof draft === "string" ? draft : "";
}

export function requiresFullComposer(threadKey: string): boolean {
  return typeof decodeDraft(readStoredDraft(threadKey)) !== "string";
}

export function readComposerContent(threadKey: string, scope: string): ComposerContent {
  const saved = decodeDraft(readStoredDraft(threadKey));
  if (typeof saved === "object" && saved.scope === scope) return saved;
  return { text: typeof saved === "string" ? saved : "", scope, mentions: [] };
}

function readStoredDraft(
  threadKey: string,
  storage: DraftStorage | null = getLocalStorage(),
): string {
  if (queuedDraftWrites.has(threadKey)) return queuedDraftWrites.get(threadKey)!;
  if (failedDraftWrites.has(threadKey)) return failedDraftWrites.get(threadKey)!;
  if (!storage || !threadKey) return "";
  try {
    return storage.getItem(composerDraftStorageKey(threadKey)) ?? "";
  } catch {
    return "";
  }
}

export function writeComposerDraft(
  threadKey: string,
  input: DraftInput,
  storage: DraftStorage | null = getLocalStorage(),
): void {
  const draft = encodeDraft(input);
  pendingSubmissions.delete(threadKey);
  queuedDraftWrites.delete(threadKey);
  if (!threadKey) return;
  if (!storage) { failedDraftWrites.set(threadKey, draft); return; }
  try {
    if (draft.length === 0) storage.removeItem(composerDraftStorageKey(threadKey));
    else storage.setItem(composerDraftStorageKey(threadKey), draft);
    failedDraftWrites.delete(threadKey);
  } catch {
    // Quota or private-mode failures: the draft still lives in memory.
    failedDraftWrites.set(threadKey, draft);
  }
}

/** Retry only failed persistence; never settle or resend an in-flight submission. */
export function flushComposerDrafts(): boolean {
  if (draftWriteTimer !== undefined) { clearTimeout(draftWriteTimer); draftWriteTimer = undefined; }
  for (const [key, value] of queuedDraftWrites) {
    queuedDraftWrites.delete(key);
    failedDraftWrites.set(key, value);
  }
  const storage = getLocalStorage();
  if (!storage) return false;
  for (const [key, value] of failedDraftWrites) {
    try {
      if (value) storage.setItem(composerDraftStorageKey(key), value);
      else storage.removeItem(composerDraftStorageKey(key));
      failedDraftWrites.delete(key);
    } catch { return false; }
  }
  return true;
}

type DraftReplacement = (text: string, completedRoutines?: string[]) => void;
const replacedListeners = new Map<string, Set<DraftReplacement>>();

/**
 * Adds outside text (a phone share) after the saved draft, never replacing typed text,
 * and tells a composer already showing that draft. It never submits anything.
 */
export function appendComposerDraft(threadKey: string, text: string, scope = ""): string {
  const addition = text.trim();
  const stored = readComposerContent(threadKey, scope);
  const current = stored.text;
  if (!threadKey || !addition) return current;
  const next = current.trim() ? `${current.replace(/\s+$/, "")}\n\n${addition}` : addition;
  writeComposerDraft(threadKey, {
    ...stored,
    text: next,
    routineNonce: undefined,
    messageNonce: undefined,
  });
  for (const listener of replacedListeners.get(threadKey) ?? []) listener(next);
  return next;
}

export function subscribeComposerDraftReplaced(
  threadKey: string,
  listener: DraftReplacement,
): () => void {
  let listeners = replacedListeners.get(threadKey);
  if (!listeners) {
    listeners = new Set();
    replacedListeners.set(threadKey, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) replacedListeners.delete(threadKey);
  };
}
