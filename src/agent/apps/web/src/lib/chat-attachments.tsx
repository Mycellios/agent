import { inferAttachmentMimeType } from "@mycellios/core";
import type { ReactNode, SetStateAction } from "react";
import { createContext, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import type { PendingAttachment } from "../pages/shell/chat-shared";
import { type AttachmentNotice, selectAttachments } from "./attachment-selection";
import { newClientId } from "./client-id";
import { setComposerUnsavedWork } from "./composer-draft";
import {
  revokePendingAttachmentPreviews,
  usePendingAttachmentPreviewCleanup,
} from "./pending-attachments";

type Draft = {
  files: PendingAttachment[];
  notice: AttachmentNotice | null;
  sending: boolean;
};
const empty: Draft = { files: [], notice: null, sending: false };
type TaskFile = { id: string; name: string };
type TaskFiles = Map<string, TaskFile[]>;

/** An explicit retry can come from a different chat surface, even after an upload was accepted. */
function createSendAttempts() {
  const attempts = new Map<string, { signature: string; nonce: string }>();
  return {
    start(key: string, signature: string) {
      const previous = attempts.get(key);
      if (previous?.signature === signature) return previous.nonce;
      const nonce = newClientId();
      attempts.set(key, { signature, nonce });
      return nonce;
    },
    forget(key: string, nonce?: string) {
      if (!nonce || attempts.get(key)?.nonce === nonce) attempts.delete(key);
    },
    move(key: string, destination: string) {
      const attempt = attempts.get(key);
      if (!attempt || attempts.has(destination)) return;
      attempts.set(destination, attempt);
      attempts.delete(key);
    },
    clear: () => attempts.clear(),
  };
}

/** One in-memory collection per account and Space, above the task and dashboard remounts. */
function useDraftCollection() {
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>());
  const [tasks, setTasks] = useState<TaskFiles>(() => new Map());
  // Several paste/drop events or clicks can arrive before React renders the first update.
  const latest = useRef(drafts);
  const [attempts] = useState(createSendAttempts);
  const guard = useId();
  const files = useMemo(
    () => Array.from(drafts.values()).flatMap((draft) => draft.files),
    [drafts],
  );
  usePendingAttachmentPreviewCleanup(files);
  // Drop references on sign-out. An earlier send may still resolve after cleanup.
  useEffect(
    () => () => {
      latest.current = new Map();
      attempts.clear();
    },
    [attempts],
  );
  const unsaved =
    tasks.size > 0 ||
    files.length > 0 ||
    Array.from(drafts.values()).some((draft) => draft.sending);
  useEffect(() => {
    setComposerUnsavedWork(unsaved, guard);
    return () => setComposerUnsavedWork(false, guard);
  }, [guard, unsaved]);

  const actions = useMemo(() => {
    const current = (key: string) => latest.current.get(key) ?? empty;
    function update(key: string, draft: Draft) {
      const next = new Map(latest.current);
      if (draft.files.length || draft.notice || draft.sending) next.set(key, draft);
      else next.delete(key);
      latest.current = next;
      setDrafts(next);
    }
    return {
      pick(key: string, incoming: FileList | readonly File[], maxBytes: number) {
        const draft = current(key);
        const { accepted, notice } = selectAttachments(incoming, draft.files.length, maxBytes);
        const added = accepted.map((file) => ({
          id: newClientId(),
          threadKey: key,
          file,
          previewUrl: inferAttachmentMimeType(file.name, file.type).startsWith("image/")
            ? URL.createObjectURL(file)
            : undefined,
        }));
        update(key, { ...draft, files: [...draft.files, ...added], notice });
        return { added: added.length, skipped: Boolean(notice) };
      },
      discard(key: string, removed: readonly PendingAttachment[]) {
        const draft = current(key);
        const ids = new Set(removed.map((file) => file.id));
        revokePendingAttachmentPreviews(draft.files.filter((file) => ids.has(file.id)));
        const files = draft.files.filter((file) => !ids.has(file.id));
        update(key, { ...draft, files, notice: draft.sending ? draft.notice : null });
      },
      // A first message can lose its acknowledgement after the new conversation exists.
      // Move the original files with its text for review. Never send them automatically.
      move(key: string, destination: string, selected: readonly PendingAttachment[]) {
        const draft = current(key);
        const target = current(destination);
        if (target.files.length || target.sending) return;
        attempts.move(key, destination);
        if (!selected.length) return;
        const ids = new Set(selected.map((file) => file.id));
        const files = draft.files.filter((file) => ids.has(file.id));
        update(key, { ...draft, files: draft.files.filter((file) => !ids.has(file.id)) });
        update(destination, {
          ...target,
          files: files.map((file) => ({ ...file, threadKey: destination })),
        });
      },
      beginSend(key: string) {
        const draft = current(key);
        if (draft.sending) return false;
        // A later pick owns its own notice, even when this send resolves afterwards.
        update(key, { ...draft, sending: true, notice: null });
        return true;
      },
      endSend(key: string) {
        update(key, { ...current(key), sending: false });
      },
    };
  }, [attempts]);

  return useMemo(
    () => ({
      ...actions,
      attempts,
      tasks,
      setTasks,
      get: (key: string) => drafts.get(key) ?? empty,
    }),
    [actions, attempts, drafts, tasks],
  );
}

const ChatAttachments = createContext<ReturnType<typeof useDraftCollection> | null>(null);

export function ChatAttachmentProvider({ children }: { children: ReactNode }) {
  const collection = useDraftCollection();
  return <ChatAttachments.Provider value={collection}>{children}</ChatAttachments.Provider>;
}

/** Task uploads already have server IDs. Keep only their labels and IDs in this session. */
export function useTaskDraftFiles(scope: string, botId: string) {
  const shared = useContext(ChatAttachments);
  const [local, setLocal] = useState<TaskFiles>(() => new Map());
  const key = JSON.stringify([scope, botId]);
  const setDrafts = shared?.setTasks ?? setLocal;
  const files = (shared?.tasks ?? local).get(key) ?? [];
  function setFiles(value: SetStateAction<TaskFile[]>) {
    setDrafts((drafts) => {
      const items = typeof value === "function" ? value(drafts.get(key) ?? []) : value;
      if (!items.length && !drafts.has(key)) return drafts;
      const next = new Map(drafts);
      if (items.length) next.set(key, items);
      else next.delete(key);
      return next;
    });
  }
  return { files, setFiles };
}

export function useComposerSendAttempts() {
  const shared = useContext(ChatAttachments);
  const [local] = useState(createSendAttempts);
  return shared?.attempts ?? local;
}

export function useChatAttachments() {
  const value = useContext(ChatAttachments);
  if (!value) throw new Error("ChatAttachmentProvider is missing");
  return value;
}
