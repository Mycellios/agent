import { useLingui } from "@lingui/react/macro";
import { Button, Input } from "@mycellios/ui-web";
import type { AdeAction, AdeResult, DesktopMicoFolder } from "@mycellios/contracts";
import { Code2, Folder, GitBranch, Globe, Monitor, Terminal, ChevronUp, ChevronDown } from "lucide-react";
import { AdeDrafts } from "./ade-sidebar";
import { useContext, useEffect, useRef, useState } from "react";
import { desktopBridge } from "../../lib/desktop";
import type { RpcClient } from "../../lib/rpc";

type Props = {
  scope: string;
  botId?: string;
  thread?: string;
  project?: string;
  rpc: RpcClient;
  browser(): void;
  created(id: string): void;
};
type Layout = { width: number; height: number; terminal: boolean; tab: "code" | "git" | "pc"; collapsed: boolean };
function layout(key: string): Layout {
  const defaults: Layout = { width: 410, height: 220, terminal: false, tab: "code", collapsed: false };
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (
      saved &&
      ["code", "git", "pc"].includes(saved.tab) &&
      Number.isFinite(saved.width) &&
      Number.isFinite(saved.height)
    )
      return saved;
  } catch {}
  return defaults;
}
function Split({
  vertical,
  label,
  value,
  change,
}: {
  vertical?: boolean;
  label: string;
  value: number;
  change(n: number): void;
}) {
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-valuenow={value}
      className={
        "shrink-0 touch-none hover:bg-primary/30 focus:bg-primary/30 " +
        (vertical ? "w-1 cursor-col-resize" : "h-1 cursor-row-resize")
      }
      onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) change(value - (vertical ? e.movementX : e.movementY));
      }}
      onKeyDown={(e) => {
        if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
          e.preventDefault();
          change(value + (/Left|Up/.test(e.key) ? 20 : -20));
        }
      }}
    />
  );
}
export function AdeTools({ scope, botId, thread, project, rpc, browser, created }: Props) {
  const { t } = useLingui();
  const key = "ade.layout." + scope;
  const [view, set] = useState(() => layout(key));
  const patch = (next: Partial<Layout>) => set((prev) => ({ ...prev, ...next }));
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(view));
    } catch {}
  }, [key, view]);
  const pc = desktopBridge()?.computer;
  const [busy, lock] = useState(false),
    [error, fail] = useState("");
  const [folder, pick] = useState<DesktopMicoFolder | null>(null),
    [branch, base] = useState(""),
    [title, name] = useState("");
  const [path, dir] = useState(""),
    [entries, list] = useState<AdeResult["entries"]>();
  const drafts = useContext(AdeDrafts);
  const draft = drafts?.get(scope);
  const [file, open] = useState(draft?.file ?? ""),
    [original, setOriginal] = useState<AdeResult>(draft?.original ?? {}),
    [text, edit] = useState(draft?.text ?? "");
  const [git, status] = useState<AdeResult>(),
    [message, describe] = useState("");
  const alive = useRef(true);
  const pending = useRef<{ identity: string; key: string } | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const dirty = file && text !== original.text;
  useEffect(() => {
    if (dirty) drafts?.set(scope, { file, original, text });
    else drafts?.delete(scope);
  }, [scope, drafts, dirty, file, original, text]);
  const discard = () => !dirty || window.confirm(t`Discard unsaved changes?`);
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    lock(true);
    fail("");
    try {
      await fn();
    } catch (e) {
      fail(e instanceof Error ? e.message : t`Could not continue`);
    } finally {
      lock(false);
    }
  };
  const call = async (action: AdeAction) => {
    if (!pc?.ade || !botId || !thread || !project) throw Error(t`Connect this project in Desktop first.`);
    return pc.ade({ botId, taskThreadId: thread, action });
  };
  async function browse(next: string) {
    const result = await call({ kind: "list", path: next });
    dir(next);
    list(result.entries);
  }
  async function connect() {
    if (!botId || !thread || !pc?.prepareTask || !(await pc.requestAccess())) return;
    await pc.prepareTask({ botId, taskThreadId: thread });
    await browse("");
    return true;
  }
  const tabs = [
    ["code", Code2, t`Code`],
    ["git", GitBranch, t`Changes`],
    ["pc", Monitor, t`Computer`],
  ] as const;
  const guide = !botId
    ? t`Select a Mico to start.`
    : !pc?.ade
      ? t`Open this conversation in Mycellios Desktop and allow access to this computer to work on local files.`
      : !project
        ? t`Choose a repository and a base branch to start a project conversation.`
        : null;
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  const setup = (
    <div className="space-y-3">
      <h3 className="font-medium">{t`New project conversation`}</h3>
      <p className="text-xs text-muted-foreground">{t`Choosing a folder assigns this Mico to this computer. New worktrees start from committed files only.`}</p>
      <label className="block">
        {t`Computer`}
        <select
          className="mt-1 block w-full rounded-md border bg-background p-2"
          disabled={!pc?.ade || busy || !!folder}
          value={folder ? "here" : ""}
          onChange={() =>
            void run(async () => {
              if (!botId || !pc?.chooseProject || !(await pc.requestAccess())) return;
              const chosen = await pc.chooseProject(botId);
              if (chosen) {
                pick(chosen);
                base("");
                if (!chosen.repositoryId) throw Error(t`Choose a Git repository with at least one commit.`);
              }
            })
          }
        >
          <option value="">{t`Select computer and repository`}</option>
          <option value="here">{t`This computer`}</option>
        </select>
      </label>
      {folder && (
        <>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              pick(null);
              base("");
            }}
          >
            {folder.name} · {t`Change`}
          </Button>
          {folder.repositoryId && (
            <>
              <label className="block">
                {t`Base branch`}
                <select
                  className="mt-1 block w-full rounded-md border bg-background p-2"
                  value={branch}
                  onChange={(e) => base(e.target.value)}
                  disabled={busy}
                >
                  <option value="">{t`Choose branch`}</option>
                  {folder.branches?.map((b) => (
                    <option key={b}>{b}</option>
                  ))}
                </select>
              </label>
              <Input
                aria-label={t`Conversation title`}
                placeholder={t`Conversation title`}
                value={title}
                maxLength={100}
                onChange={(e) => name(e.target.value)}
              />
              <Button
                disabled={!branch || !title.trim() || busy}
                onClick={() =>
                  void run(async () => {
                    if (!botId || !folder.repositoryId || !pc?.prepareTask || !discard()) return;
                    const id = folder.repositoryId;
                    await rpc.development.saveProject({ id, name: folder.name.slice(0, 100) });
                    if (!alive.current) return;
                    const identity = JSON.stringify([id, branch, title.trim()]);
                    if (pending.current?.identity !== identity)
                      pending.current = { identity, key: "project-task:" + crypto.randomUUID() };
                    const task = await rpc.development.open({
                      botId,
                      title: title.trim(),
                      projectKey: "project:" + id,
                      taskKey: pending.current.key,
                    });
                    if (!alive.current) return;
                    await pc.prepareTask({
                      botId,
                      taskThreadId: task.threadId,
                      baseBranch: branch,
                      repositoryId: id,
                    });
                    if (alive.current) created(task.threadId);
                  })
                }
              >{t`Create conversation`}</Button>
            </>
          )}
        </>
      )}
    </div>
  );
  return (
    <aside
      aria-label="ADE"
      className="flex min-h-0 shrink-0 border-s bg-background text-sm max-[1050px]:absolute max-[1050px]:end-0 max-[1050px]:inset-y-0 max-[1050px]:z-20"
      style={{ width: view.collapsed ? 44 : `min(${view.width}px, 46vw)` }}
    >
      {!view.collapsed && (
        <Split
          vertical
          label={t`Tools width`}
          value={view.width}
          change={(width) => patch({ width: Math.max(320, Math.min(innerWidth * 0.46, width)) })}
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className={"flex gap-1 border-b p-1 " + (view.collapsed ? "flex-col" : "flex-wrap")}>
          <Button
            size="icon-sm"
            variant="ghost"
            title={t`Browser`}
            aria-label={t`Browser`}
            onClick={() => {
              browser();
            }}
          >
            <Globe size={15} />
          </Button>
          {tabs.map(([tab, Icon, label]) => (
            <Button
              key={tab}
              size="sm"
              variant="ghost"
              title={label}
              aria-label={label}
              aria-pressed={view.tab === tab && !view.collapsed}
              className="aria-pressed:bg-muted"
              onClick={() => {
                patch({ tab, collapsed: view.tab === tab && !view.collapsed });
                if (tab === "git" && entries && (view.tab !== tab || view.collapsed))
                  void run(async () => status(await call({ kind: "git" })));
              }}
            >
              <Icon size={15} />
              {!view.collapsed && label}
            </Button>
          ))}
        </div>
        <div hidden={view.collapsed} className="min-h-0 flex-1 overflow-auto p-3 space-y-3">
          {project && <strong className="block truncate">{project}</strong>}
          {guide && view.tab === "code" && (
            <h3 className="flex gap-2 font-medium">
              <Folder size={16} />
              {t`Project files`}
            </h3>
          )}
          {guide && view.tab === "git" && (
            <h3 className="flex gap-2 font-medium">
              <GitBranch size={16} />
              {t`Branch, changes and commits`}
            </h3>
          )}
          {guide && <p className="text-muted-foreground">{guide}</p>}
          {error && (
            <p role="alert" className="break-words text-destructive">
              {error}
            </p>
          )}
          {botId && (view.tab === "pc" || !project) && setup}
          {!guide &&
            view.tab !== "pc" &&
            (!entries ? (
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    if (!(await connect())) return;
                    if (view.tab === "git") status(await call({ kind: "git" }));
                  })
                }
              >{t`Open worktree`}</Button>
            ) : view.tab === "code" ? (
              <>
                <div className="max-h-44 overflow-auto">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => void run(() => browse(path.split("/").slice(0, -1).join("/")))}
                  >
                    {path ? "../ " + path : t`Refresh files`}
                  </Button>
                  {entries.map((item) => (
                    <Button
                      key={item.name}
                      variant="ghost"
                      size="sm"
                      className="w-full justify-start truncate"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          const next = path ? path + "/" + item.name : item.name;
                          if (item.directory) return browse(next);
                          if (!discard()) return;
                          const result = await call({ kind: "read", path: next });
                          open(next);
                          setOriginal(result);
                          edit(result.text ?? "");
                        })
                      }
                    >
                      {item.directory ? <Folder size={14} /> : <Code2 size={14} />}
                      {item.name}
                    </Button>
                  ))}
                </div>
                {file && (
                  <>
                    <div className="flex items-center gap-2">
                      <span className="flex-1 truncate">
                        {file}
                        {dirty ? " *" : ""}
                      </span>
                      <Button
                        size="sm"
                        disabled={!dirty || busy}
                        onClick={() =>
                          void run(async () =>
                            setOriginal(
                              await call({ kind: "save", path: file, text, version: original.version! }),
                            ),
                          )
                        }
                      >{t`Save`}</Button>
                    </div>
                    <textarea
                      className="min-h-64 h-3/5 w-full resize-y rounded-md border bg-background p-2 font-mono text-xs"
                      aria-label={file}
                      spellCheck={false}
                      value={text}
                      onChange={(e) =>
                        edit(
                          original.text?.includes("\r\n") ? e.target.value.replace(/\n/g, "\r\n") : e.target.value,
                        )
                      }
                    />
                  </>
                )}
              </>
            ) : (
              <>
                <Button
                  disabled={busy}
                  onClick={() => void run(async () => status(await call({ kind: "git" })))}
                >{t`Refresh changes`}</Button>
                {git && (
                  <>
                    <p>
                      <GitBranch className="inline" size={14} /> {git.branch}
                    </p>
                    <pre className="overflow-auto text-xs">{git.changes || t`Working tree clean`}</pre>
                    <pre className="max-h-72 overflow-auto bg-muted p-2 text-xs">{git.text}</pre>
                    <Input
                      value={message}
                      aria-label={t`Commit message`}
                      placeholder={t`Commit message`}
                      onChange={(e) => describe(e.target.value)}
                    />
                    <Button
                      disabled={busy || !message.trim()}
                      onClick={() =>
                        void run(async () => {
                          await call({ kind: "commit", version: git.version!, message });
                          describe("");
                          status(await call({ kind: "git" }));
                        })
                      }
                    >{t`Commit tracked changes`}</Button>
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await call({ kind: "pr" });
                        })
                      }
                    >{t`Open pull request on GitHub`}</Button>
                    <h3>{t`Recent commits`}</h3>
                    <pre className="overflow-auto text-xs">{git.log}</pre>
                  </>
                )}
              </>
            ))}
        </div>
        <ConsolePanel
          visible={view.terminal && !view.collapsed}
          height={view.height}
          resize={(height) => patch({ height: Math.max(140, Math.min(innerHeight * 0.65, height)) })}
          toggle={() => patch({ terminal: !view.terminal || view.collapsed, collapsed: false })}
          ready={!!entries}
          call={call}
          guide={guide}
        />
      </div>
    </aside>
  );
}
function ConsolePanel({
  visible,
  height,
  resize,
  toggle,
  ready,
  call,
  guide,
}: {
  visible: boolean;
  height: number;
  resize(n: number): void;
  toggle(): void;
  ready: boolean;
  call(a: AdeAction): Promise<AdeResult>;
  guide: string | null;
}) {
  const { t } = useLingui();
  const [session, start] = useState(""),
    [line, input] = useState(""),
    [output, print] = useState(""),
    [busy, lock] = useState(false);
  const screen = useRef<HTMLPreElement>(null);
  const invoke = useRef(call);
  invoke.current = call;
  useEffect(() => {
    if (!session) return;
    let done = false,
      timer: number;
    async function poll() {
      try {
        const data = await invoke.current({ kind: "poll", session });
        if (done) return;
        if (data.text) print((prev) => (prev + data.text).slice(-65536));
        if (data.ended) start("");
        else timer = window.setTimeout(poll, 850);
      } catch (e) {
        if (!done) {
          print(String(e));
          start("");
        }
      }
    }
    void poll();
    return () => {
      done = true;
      clearTimeout(timer);
      void invoke.current({ kind: "stop", session }).catch(() => {});
    };
  }, [session]);
  useEffect(() => {
    if (screen.current) screen.current.scrollTop = screen.current.scrollHeight;
  }, [output, visible]);
  return (
    <div className="border-t">
      {visible && <Split value={height} change={resize} label={t`Terminal height`} />}
      <Button
        variant="ghost"
        size="sm"
        aria-expanded={visible}
        onClick={toggle}
        aria-label={t`Terminal`}
        className="w-full justify-start overflow-hidden"
      >
        <Terminal className="shrink-0" size={15} />
        {t`Terminal`}
        {visible ? <ChevronDown /> : <ChevronUp />}
      </Button>
      {visible && (
        <div className="flex flex-col gap-2 p-2" style={{ height }}>
          {!ready ? (
            <p>{guide ?? t`Open the worktree first.`}</p>
          ) : (
            <>
              <pre ref={screen} className="flex-1 overflow-auto whitespace-pre-wrap bg-muted p-2 text-xs">
                {output}
              </pre>
              <form
                className="flex gap-1"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (busy) return;
                  lock(true);
                  try {
                    if (session) {
                      await call({ kind: "input", line, session });
                      print((prev) => prev + "\n$ " + line + "\n");
                      input("");
                    } else {
                      const data = await call({ kind: "terminal" });
                      start(data.session ?? "");
                      print("");
                    }
                  } catch (err) {
                    print(String(err));
                  } finally {
                    lock(false);
                  }
                }}
              >
                {session && (
                  <Input
                    className="font-mono"
                    aria-label={t`Command`}
                    value={line}
                    onChange={(e) => input(e.target.value)}
                    disabled={busy}
                  />
                )}
                <Button size="sm" disabled={busy} type="submit">
                  {session ? t`Send` : t`Start terminal`}
                </Button>
                {session && <Button variant="ghost" type="button" onClick={() => start("")}>{t`Stop`}</Button>}
              </form>
            </>
          )}
        </div>
      )}
    </div>
  );
}
