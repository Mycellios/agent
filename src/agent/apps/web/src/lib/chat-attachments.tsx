import { inferAttachmentMimeType } from "@mycellios/core";
import type { ReactNode, SetStateAction } from "react";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
type TaskDraft = {
  files: TaskFile[];
  upload?: symbol;
  notice?: AttachmentNotice | null;
  error?: string;
  refused?: boolean;
};
const emptyTask: TaskDraft = { files: [] };
type TaskFiles = Map<string, TaskDraft>;

/** An explicit retry can come from a different chat surface, even after an upload was accepted. */
function createSendAttempts() {
  const attempts = new Map<
    string,
    { signature: string; nonce: string; pending: boolean; editedDuringSend: boolean }
  >();
  return {
    start(key: string, signature: string, savedNonce?: string) {
      const previous = attempts.get(key);
      const nonce =
        previous?.signature === signature ? previous.nonce : (savedNonce ?? newClientId());
      attempts.set(key, { signature, nonce, pending: true, editedDuringSend: false });
      return nonce;
    },
    edited(key: string) {
      const attempt = attempts.get(key);
      if (!attempt) return;
      // When editing ahead, keep the first receipt until the next explicit send.
      // Only an exact match (text, files, recipients, reply and quote) reuses it.
      if (attempt.pending) attempt.editedDuringSend = true;
      else if (!attempt.editedDuringSend) attempts.delete(key);
    },
    settled(key: string, nonce: string) {
      const attempt = attempts.get(key);
      if (attempt?.nonce === nonce) attempt.pending = false;
    },
    forget(key: string, nonce: string) {
      if (attempts.get(key)?.nonce === nonce) attempts.delete(key);
    },
    move(key: string, destination: string) {
      const attempt = attempts.get(key);
      if (!attempt || attempts.has(destination)) return;
      attempts.set(destination, { ...attempt, pending: false, editedDuringSend: false });
      attempts.delete(key);
    },
    clear: () => attempts.clear(),
  };
}

/** One in-memory collection per account and Space, above the task and dashboard remounts. */
function useDraftCollection(scope: string) {
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>());
  const tasks = useTaskDraftStore();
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
    Array.from(tasks.drafts.values()).some((task) => task.upload || task.files.length) ||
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
      scope,
      attempts,
      tasks,
      get: (key: string) => drafts.get(key) ?? empty,
    }),
    [actions, scope, attempts, drafts, tasks],
  );
}

const ChatAttachments = createContext<ReturnType<typeof useDraftCollection> | null>(null);

export function ChatAttachmentProvider({
  children,
  scope = "",
}: {
  children: ReactNode;
  scope?: string;
}) {
  const collection = useDraftCollection(scope);
  return <ChatAttachments.Provider value={collection}>{children}</ChatAttachments.Provider>;
}

/** A Tasks view can disappear mid-read. Only the account/Space provider owns the batch. */
function useTaskDraftStore() {
  const [drafts, setDrafts] = useState<TaskFiles>(() => new Map());
  const latest = useRef(drafts);
  useLayoutEffect(
    () => () => {
      // Revoke outstanding uploads before another owner can issue requests.
      latest.current = new Map();
    },
    [],
  );
  return useMemo(() => ({ drafts, latest, setDrafts }), [drafts]);
}

function useTaskDraft(scope: string, botId: string) {
  const shared = useContext(ChatAttachments);
  const local = useTaskDraftStore();
  const { drafts, latest, setDrafts } = shared?.tasks ?? local;
  const key = JSON.stringify([scope, botId]);
  const current = () => latest.current.get(key) ?? emptyTask;
  function update(task: TaskDraft) {
    const next = new Map(latest.current);
    if (task.files.length || task.upload || task.notice || task.error || task.refused)
      next.set(key, task);
    else if (!next.delete(key)) return;
    // A second drop or submit can precede React's next render.
    latest.current = next;
    setDrafts(next);
  }
  return { draft: drafts.get(key) ?? emptyTask, current, update };
}

/** Keep only uploaded file labels and server IDs, never file contents, in the draft. */
export function useTaskDraftFiles(scope: string, botId: string) {
  const { draft, current, update } = useTaskDraft(scope, botId);
  function setFiles(value: SetStateAction<TaskFile[]>) {
    const task = current();
    const files = typeof value === "function" ? value(task.files) : value;
    update({ ...task, files });
  }
  // Remember a refusal across navigation without storing a server message or file names on disk.
  function setRefused(refused: boolean) {
    const task = current();
    if (Boolean(task.refused) !== refused) update({ ...task, refused });
  }
  return { files: draft.files, setFiles, refused: draft.refused, setRefused };
}

export function useTaskUpload(scope: string, botId: string) {
  const { draft, current, update } = useTaskDraft(scope, botId);
  return {
    uploading: Boolean(draft.upload),
    notice: draft.notice ?? null,
    error: draft.error ?? "",
    inFlight: () => Boolean(current().upload),
    feedback(notice: AttachmentNotice | null, error = "") {
      const task = current();
      if (!task.upload) update({ files: task.files, notice, error });
    },
    begin() {
      const task = current();
      if (task.upload) return null;
      const upload = Symbol();
      update({ files: task.files, upload });
      const active = () => current().upload === upload;
      return {
        active,
        finish(notice: AttachmentNotice | null, error: string) {
          if (active()) update({ files: current().files, notice, error });
        },
      };
    },
  };
}

export function useComposerIdentity() {
  const shared = useContext(ChatAttachments);
  const [local] = useState(createSendAttempts);
  return { attempts: shared?.attempts ?? local, scope: shared?.scope ?? "" };
}

export function useChatAttachments() {
  const value = useContext(ChatAttachments);
  if (!value) throw new Error("ChatAttachmentProvider is missing");
  return value;
}
