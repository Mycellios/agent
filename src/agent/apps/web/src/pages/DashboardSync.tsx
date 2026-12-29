import { useLingui } from "@lingui/react/macro";
import { PanelDraft, PanelLayout, type PanelSnapshot, type PanelSync } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { useEffect, useRef, useState } from "react";
import type { RpcClient } from "../lib/rpc";

type Value = NonNullable<PanelSnapshot["value"]>;
type Target = { kind: "layout" } | { kind: "draft"; familyId: string };

// Keep an unsaved copy separate from the last server revision, even after a reload.
export function useDashboardSync<T extends Value>(
  client: RpcClient,
  key: string,
  target: Target,
  initial: T,
  hasLocal: boolean,
  apply: (v: T) => void,
  enabled = true,
  normalize: (value: T) => T = (value) => value,
) {
  const { t } = useLingui();
  const receive = useRef(apply);
  receive.current = apply;
  const clean = useRef(normalize);
  clean.current = normalize;
  const [problem, setProblem] = useState<"offline" | "conflict">();
  const [engine] = useState(() => {
    const pendingKey = key + ":pending";
    let revision: number | undefined;
    let dirty: { value: T; clearVersion?: number } | undefined;
    let conflict: PanelSnapshot | undefined;
    let active = false,
      busy = false,
      offline = false;
    let running: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let latest = initial;
    try {
      const pending = JSON.parse(localStorage.getItem(pendingKey) ?? "null");
      const parsed = (target.kind === "draft" ? PanelDraft : PanelLayout).safeParse(pending?.value);
      if (parsed.success) {
        latest = parsed.data as T;
        dirty = { value: latest, clearVersion: pending.clearVersion };
        revision = Number.isInteger(pending.revision) ? pending.revision : undefined;
      }
    } catch {
      /* storage disabled */
    }
    function persist() {
      try {
        if (dirty) localStorage.setItem(pendingKey, JSON.stringify({ ...dirty, revision }));
        else {
          const previous = JSON.parse(localStorage.getItem(pendingKey) ?? "null");
          if (
            previous &&
            ("nonce" in latest
              ? previous.value?.nonce === latest.nonce
              : JSON.stringify(previous.value) === JSON.stringify(latest))
          )
            localStorage.removeItem(pendingKey);
        }
      } catch {
        /* the editor also reports storage failures */
      }
    }
    function flush() {
      running ??= synchronize().finally(() => {
        running = undefined;
      });
      return running;
    }
    async function synchronize() {
      clearTimeout(timer);
      if (busy || conflict) return;
      busy = true;
      try {
        if (revision === undefined || !dirty) {
          const row = await client.artifacts.syncDashboard(target);
          if (
            (revision !== undefined && dirty && row.revision !== revision) ||
            (revision === undefined && dirty && row.revision > 0)
          ) {
            conflict = row;
            setProblem("conflict");
            return;
          }
          revision = row.revision;
          if (!dirty && row.value) {
            latest = row.value as T;
            if (active) receive.current(latest);
          } else if (!dirty && !revision && hasLocal) dirty = { value: latest };
        }
        while (dirty) {
          const sent = dirty;
          const row = await client.artifacts.syncDashboard({
            ...target,
            write: { ...sent, value: clean.current(sent.value), revision },
          } as PanelSync);
          if (row.conflict) {
            conflict = row;
            setProblem("conflict");
            return;
          }
          revision = row.revision;
          if (sent === dirty) dirty = undefined;
          persist();
        }
        offline = false;
        setProblem(undefined);
      } catch {
        offline = true;
        persist();
        setProblem("offline");
      } finally {
        busy = false;
      }
    }
    function visibility() {
      if (document.hidden && !dirty) return;
      void flush();
    }
    return {
      start() {
        active = true;
        if (dirty) receive.current(latest);
        void flush();
        window.addEventListener("online", visibility);
        document.addEventListener("visibilitychange", visibility);
        const poll = setInterval(() => {
          if (!document.hidden && !dirty) void flush();
        }, 30000);
        return () => {
          active = false;
          clearInterval(poll);
          window.removeEventListener("online", visibility);
          document.removeEventListener("visibilitychange", visibility);
          if (dirty) void flush();
        };
      },
      save(value: T, clearVersion?: number) {
        latest = value;
        dirty = { value, clearVersion };
        persist();
        clearTimeout(timer);
        timer = setTimeout(() => void flush(), target.kind === "layout" || clearVersion ? 0 : 600);
      },
      async prepare(nonce: string) {
        await flush();
        return (
          !busy &&
          !dirty &&
          !conflict &&
          !offline &&
          revision !== undefined &&
          "nonce" in latest &&
          latest.nonce === nonce
        );
      },
      resolve(local: boolean) {
        if (conflict) {
          revision = conflict.revision;
          if (!local && conflict.value) {
            try {
              localStorage.setItem(key + ":recovery", JSON.stringify(latest));
            } catch {
              /* storage disabled */
            }
            dirty = undefined;
            persist();
            latest = conflict.value as T;
            receive.current(latest);
          } else {
            try {
              localStorage.setItem(key + ":recovery", JSON.stringify(conflict.value));
            } catch {
              /* storage disabled */
            }
            dirty = { value: latest };
          }
          conflict = undefined;
          persist();
        }
        setProblem(undefined);
        void flush();
      },
    };
  });
  useEffect(() => (enabled ? engine.start() : undefined), [engine, enabled]);
  const warning = problem ? (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
      {problem === "offline"
        ? t`Sync unavailable. Changes remain on this device.`
        : t`Another device saved changes. Choose which copy to keep.`}
      {problem === "conflict" && (
        <Button
          variant="outline"
          onClick={() => engine.resolve(false)}
        >{t`Load saved copy`}</Button>
      )}
      <Button variant="outline" onClick={() => engine.resolve(true)}>
        {problem === "offline" ? t`Retry sync` : t`Apply my changes`}
      </Button>
    </div>
  ) : null;
  return { ...engine, warning };
}
