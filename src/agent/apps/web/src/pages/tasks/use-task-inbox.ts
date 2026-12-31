import { t } from "@lingui/core/macro";
import type { InboxTask } from "@mycellios/contracts";
import { useEffect, useRef, useState } from "react";
import { useTaskDraftFiles } from "../../lib/chat-attachments";
import { newClientId } from "../../lib/client-id";
import type { RpcClient } from "../../lib/rpc";
import { errorText } from "../../lib/user-error";

export type PendingTask = {
  text: string;
  botId: string;
  clientNonce: string;
  deadline: number;
  phase: "scheduled" | "sending" | "uncertain";
  artifactIds?: string[];
};
const UNDO_MS = 6000;
const START_TIMEOUT_MS = 30_000;

type TaskOutcome = {
  receipt?: InboxTask;
  restored?: string;
  uncertain?: PendingTask;
  error: string;
};
type TaskStart = { value: PendingTask; done: Promise<TaskOutcome> };
// One outstanding start per account and Space in this tab. Reopening Tasks can still
// receive its result. A full reload instead requires an explicit, same-nonce retry.
const activeStarts = new Map<string, TaskStart>();
function read<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback;
  } catch {
    return fallback;
  }
}
export function useTaskInbox(client: RpcClient, scope: string, initialBotId: string) {
  const key = `mycellios:task-inbox:${scope}`;
  const [draft, setDraft] = useState(() => read(`${key}:draft`, "")),
    [botId, setBotId] = useState(() => read(`${key}:agent`, initialBotId));
  const [resuming] = useState(() => activeStarts.get(key));
  const [pending, setPending] = useState<PendingTask | null>(() => {
    if (resuming) return resuming.value;
    const saved = read<PendingTask | null>(`${key}:pending`, null);
    return saved
      ? { ...saved, phase: saved.phase === "sending" ? "uncertain" : saved.phase }
      : null;
  });
  const { files, setFiles, refused, setRefused } = useTaskDraftFiles(
    scope,
    pending?.botId ?? botId,
  );
  const [items, setItems] = useState<InboxTask[]>([]),
    [available, setAvailable] = useState<boolean | null>(null),
    [error, setError] = useState("");
  const [unsupported, setUnsupported] = useState(false);
  const loadingError = useRef(false);
  const [receipt, setReceipt] = useState<InboxTask | null>(null),
    [busy, setBusy] = useState(Boolean(resuming)),
    [refresh, setRefresh] = useState(0);
  const alive = useRef(true),
    pendingRef = useRef(pending),
    sending = useRef<Promise<InboxTask | null> | null>(null);
  pendingRef.current = pending;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useEffect(() => {
    try {
      localStorage.setItem(`${key}:draft`, JSON.stringify(draft));
      localStorage.setItem(`${key}:agent`, JSON.stringify(botId));
    } catch {
      setError(t`This browser could not save your draft.`);
    }
  }, [key, draft, botId]);
  function storePending(value: PendingTask | null) {
    pendingRef.current = value;
    persistPending(value);
    if (alive.current) setPending(value);
  }
  function persistPending(value: PendingTask | null) {
    try {
      if (value) localStorage.setItem(`${key}:pending`, JSON.stringify(value));
      else localStorage.removeItem(`${key}:pending`);
    } catch {
      /* A pending request remains in memory. */
    }
  }
  async function reload() {
    const result = await client.taskInbox.list();
    if (alive.current) setItems(result);
  }
  useEffect(() => {
    alive.current = true;
    let stopped = false,
      checked = false,
      timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        if (!checked) {
          await client.taskInbox.available();
          checked = true;
        }
        const result = await client.taskInbox.list();
        if (!stopped) {
          setAvailable(true);
          setItems(result);
          if (loadingError.current) setError("");
          loadingError.current = false;
          setUnsupported(false);
          timer = setTimeout(poll, 2500);
        }
      } catch (cause) {
        if (!stopped) {
          setAvailable(false);
          loadingError.current = true;
          setUnsupported(
            Boolean(
              cause && typeof cause === "object" && "code" in cause && cause.code === "NOT_FOUND",
            ),
          );
          setError(errorText(cause));
        }
      }
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [client, refresh]);
  // A reload discards local file names, but an unconfirmed start still carries
  // the uploaded IDs. Show that exact selection even before the user retries.
  function attached(value: PendingTask, known: typeof files) {
    if (!Array.isArray(value.artifactIds)) return [];
    return value.artifactIds.map(
      (id, index) =>
        known.find((file) => file.id === id) ?? {
          id,
          name: `${t`Attachment`} ${index + 1}`,
        },
    );
  }
  function clearRefusal() {
    if (!refused) return;
    setRefused(false);
    if (!loadingError.current) setError("");
  }
  function restore(value: PendingTask, text: string) {
    setDraft(text);
    setBotId(value.botId);
    if (value.artifactIds?.length) setFiles((current) => attached(value, current));
  }
  function observe(start: TaskStart) {
    const request = start.done.then((outcome) => {
      if (alive.current && pendingRef.current?.clientNonce === start.value.clientNonce) {
        pendingRef.current = outcome.uncertain ?? null;
        setPending(pendingRef.current);
        setBusy(false);
        setError(outcome.error);
        if (outcome.restored !== undefined) {
          setRefused(true);
          restore(start.value, outcome.restored);
        }
        const item = outcome.receipt;
        if (item) {
          setReceipt(item);
          setItems((current) => [item, ...current.filter((row) => row.id !== item.id)]);
        }
      }
      if (sending.current === request) sending.current = null;
      return outcome.receipt ?? null;
    });
    sending.current = request;
    return request;
  }

  /** Starting now, opening and returning during the same send all share one response. */
  function commit(value: PendingTask): Promise<InboxTask | null> {
    if (sending.current) return sending.current;
    const previous = activeStarts.get(key);
    if (previous) return observe(previous);
    // After a reload the pending start may be the only copy of the upload IDs.
    // Keep them in this Mico's draft if a refusal arrives after Tasks closes.
    if (value.artifactIds?.length && !files.length) setFiles((current) => attached(value, current));
    const next = { ...value, phase: "sending" as const };
    storePending(next);
    if (alive.current) {
      setBusy(true);
      setError("");
    }
    const start = { value: next, done: send(next).finally(() => activeStarts.delete(key)) };
    activeStarts.set(key, start);
    return observe(start);
  }

  async function send(value: PendingTask): Promise<TaskOutcome> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new DOMException("Task confirmation timed out", "TimeoutError"));
          controller.abort();
        }, START_TIMEOUT_MS);
      });
      const result = await Promise.race([
        client.taskInbox.start(
          {
            botId: value.botId,
            text: value.text,
            clientNonce: value.clientNonce,
            artifactIds: value.artifactIds,
          },
          { signal: controller.signal },
        ),
        deadline,
      ]);
      persistPending(null);
      if (value.artifactIds?.length) {
        setFiles((current) => current.filter((file) => !value.artifactIds?.includes(file.id)));
      }
      return { receipt: result, error: "" };
    } catch (cause) {
      const code = cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "";
      if (["BAD_REQUEST", "FORBIDDEN", "UNAUTHORIZED", "NOT_FOUND", "CONFLICT"].includes(code)) {
        setRefused(true);
        persistPending(null);
        const restored = [value.text, draftRef.current].filter(Boolean).join("\n\n");
        try {
          localStorage.setItem(`${key}:agent`, JSON.stringify(value.botId));
          localStorage.setItem(`${key}:draft`, JSON.stringify(restored));
        } catch {
          /* Retain the live draft if browser storage is unavailable. */
        }
        return { restored, error: errorText(cause) };
      }
      const uncertain = { ...value, phase: "uncertain" as const };
      persistPending(uncertain);
      // The receipt explains a lost response. Keep any more specific server guidance.
      const error = errorText(cause, "");
      return {
        uncertain,
        error: controller.signal.aborted || error === t`Could not reach the server` ? "" : error,
      };
    } finally {
      clearTimeout(timer);
    }
  }
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => {
    if (pending?.phase !== "scheduled") return;
    const timer = setTimeout(
      () => void commitRef.current(pending),
      Math.max(0, pending.deadline - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [pending]);
  useEffect(() => {
    alive.current = true;
    if (resuming && pendingRef.current?.clientNonce === resuming.value.clientNonce)
      void observe(resuming);
    return () => {
      alive.current = false;
      queueMicrotask(() => {
        if (alive.current) return;
        const current = pendingRef.current;
        if (current?.phase === "scheduled") void commitRef.current(current);
      });
    };
  }, [resuming]);
  return {
    draft,
    setDraft: (text: string) => {
      clearRefusal();
      setDraft(text);
    },
    files: pending ? attached(pending, files) : files,
    setFiles: (value: Parameters<typeof setFiles>[0]) => {
      clearRefusal();
      setFiles(value);
    },
    botId: pending?.botId ?? botId,
    setBotId: (id: string) => {
      clearRefusal();
      setBotId(id);
    },
    pending,
    receipt,
    items,
    available,
    unsupported,
    busy,
    error:
      error || (refused && !pending ? t`Could not send the task. You can edit the draft.` : ""),
    reload,
    refresh: () => setRefresh((value) => value + 1),
    dismissReceipt: () => setReceipt(null),
    start: (text = draftRef.current, artifactIds?: string[]) => {
      if (!text.trim() || !botId || available !== true || pendingRef.current) return false;
      clearRefusal();
      storePending({
        text: text.trim(),
        botId,
        clientNonce: newClientId(),
        deadline: Date.now() + UNDO_MS,
        phase: "scheduled",
        artifactIds,
      });
      setDraft("");
      setReceipt(null);
      setError("");
      return true;
    },
    undo: () => {
      const value = pendingRef.current;
      if (value?.phase !== "scheduled") return;
      storePending(null);
      restore(value, [value.text, draftRef.current].filter(Boolean).join("\n\n"));
      return value;
    },
    reassignPending: (id: string) => {
      const value = pendingRef.current;
      if (value?.phase === "scheduled" && !value.artifactIds?.length)
        storePending({ ...value, botId: id });
    },
    retry: () => {
      const value = pendingRef.current;
      if (value?.phase === "uncertain") void commit(value);
    },
    /**
     * Opening the task ends its undo window: it starts now instead of after six seconds. While it
     * is already on its way, this waits for it. Null when nothing was started.
     */
    startNow: (): Promise<InboxTask | null> => {
      const value = pendingRef.current;
      if (sending.current) return sending.current;
      if (value?.phase !== "scheduled") return Promise.resolve(null);
      return commit(value);
    },
  };
}
