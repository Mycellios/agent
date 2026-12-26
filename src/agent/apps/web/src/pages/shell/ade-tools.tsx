import { useLingui } from "@lingui/react/macro";
import { Button, Checkbox, Input } from "@mycellios/ui-web";
import type { AdeAction, AdeResult, DesktopMicoFolder } from "@mycellios/contracts";
import { Code2, Folder, GitBranch, Globe, Monitor, Terminal, ChevronUp, ChevronDown, X } from "lucide-react";
import { AdeDrafts } from "./ade-sidebar";
import { useBotsSidebarWidth } from "./sidebar-layout";
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { desktopBridge } from "../../lib/desktop";
import type { RpcClient } from "../../lib/rpc";

type Props = {
  onClose(): void;
  scope: string;
  botId?: string;
  thread?: string;
  project?: string;
  rpc: RpcClient;
  browser(): void;
  reviewing?: boolean;
  rail?: number;
  reserve?(width: number | null): void;
  created(id: string): void;
};
type Layout = {
  width: number;
  height: number;
  terminal: boolean;
  tab: "code" | "git" | "pc";
  collapsed: boolean;
};
function layout(key: string): Layout {
  const defaults: Layout = {
    width: 410,
    height: 220,
    terminal: false,
    tab: "code",
    collapsed: false,
  };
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
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          change(value - (vertical ? e.movementX : e.movementY));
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
export function adeWidths(available: number, preferred: number, collapsed: boolean, reviewing: boolean) {
  const max = available - 320 - (reviewing ? 320 : 0);
  const tabs = reviewing && max < 320;
  const overlay = !reviewing && max < (collapsed ? 44 : 320);
  const limit = overlay ? Math.max(320, available) : Math.max(320, max);
  const width = collapsed ? 44 : Math.min(limit, Math.max(320, preferred));
  return { width, limit, tabs, overlay };
}
export function AdeTools({
  scope,
  onClose,
  botId,
  thread,
  project,
  rpc,
  browser,
  created,
  rail = 52,
  reviewing = false,
  reserve,
}: Props) {
  const { t } = useLingui();
  const key = "ade.layout." + scope;
  const [view, set] = useState(() => layout(key));
  const sidebar = useBotsSidebarWidth();
  const [viewport, updateViewport] = useState(window.innerWidth);
  useLayoutEffect(() => {
    const update = () => updateViewport(window.innerWidth);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  const {
    width,
    limit,
    tabs: browserOnly,
    overlay,
  } = adeWidths(viewport - sidebar - rail, view.width, view.collapsed, reviewing);
  useLayoutEffect(() => {
    reserve?.(browserOnly ? 0 : width);
    return () => reserve?.(null);
  }, [width, browserOnly, reserve]);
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
  const [git, setGit] = useState<AdeResult>(),
    [selected, select] = useState<string[]>([]),
    [message, describe] = useState("");
  const [previews, setPreviews] = useState(new Map<string, string>());
  const status = (review: AdeResult) => {
    setPreviews(new Map());
    setGit(review);
    select([]);
  };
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
  async function toggleAddition(name: string, checked: boolean) {
    const next = new Map(previews);
    if (checked) {
      // Read only explicitly selected files through the existing bounded text reader.
      const used = [...next.values()].reduce((sum, text) => sum + text.length, 0);
      if (used < 1024 * 1024) {
        const result = await call({ kind: "read", path: name }).catch(() => undefined);
        if (result?.text !== undefined && used + result.text.length <= 1024 * 1024)
          next.set(name, result.text);
      }
    } else next.delete(name);
    setPreviews(next);
    select((prev) => checked ? [...prev, name] : prev.filter((item) => item !== name));
  }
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
  const setup = pc?.ade && (
    <div className="space-y-3">
      <h3 className="font-medium">{t`New project conversation`}</h3>
      <p className="text-xs text-muted-foreground">{t`Choosing a folder assigns this Mico to this computer. New worktrees start from committed files only.`}</p>

      <p className="font-medium">
        {t`Computer`} · {t`This computer`}
      </p>
      <p className="text-xs text-muted-foreground">{t`To use another computer, open Desktop there. Repository access is local.`}</p>
      <Button
        variant="outline"
        disabled={!pc.chooseProject || busy}
        onClick={() =>
          void run(async () => {
            if (!botId || !pc.chooseProject || !(await pc.requestAccess()) || !alive.current) return;
            const chosen = await pc.chooseProject(botId);
            if (chosen) {
              pick(chosen);
              base("");
              if (!chosen.repositoryId) throw Error(t`Choose a Git repository with at least one commit.`);
            }
          })
        }
      >
        {folder ? t`Change repository` : t`Choose repository`}
      </Button>
      {folder && (
        <>
          <p className="truncate">{folder.name}</p>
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
                    await rpc.development.saveProject({
                      id,
                      name: folder.name.slice(0, 100),
                    });
                    if (!alive.current) return;
                    const identity = JSON.stringify([id, branch, title.trim()]);
                    if (pending.current?.identity !== identity)
                      pending.current = {
                        identity,
                        key: "project-task:" + crypto.randomUUID(),
                      };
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
      aria-label={t`Development tools`}
      onKeyDown={event => {
        if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          onClose();
        }
      }}
      className={`min-h-0 shrink-0 border-s bg-background text-sm ${browserOnly ? "hidden" : "flex"} ${overlay ? "absolute end-0 inset-y-0 z-20" : ""}`}
      style={{ width }}
    >
      {!view.collapsed && (
        <Split
          vertical
          label={t`Tools width`}
          value={width}
          change={(width) => patch({ width: Math.max(320, Math.min(limit, width)) })}
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className={"flex gap-1 border-b p-1 " + (view.collapsed ? "flex-col" : "flex-wrap")}>
          <Button
            size="icon-sm"
            variant="ghost"
            autoFocus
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
          <Button size="icon-sm" variant="ghost" aria-label={t`Close`} title={t`Close`} onClick={onClose}>
            <X size={15} />
          </Button>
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
                          const result = await call({
                            kind: "read",
                            path: next,
                          });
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
                              await call({
                                kind: "save",
                                path: file,
                                text,
                                version: original.version!,
                              }),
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
                          original.text?.includes("\r\n")
                            ? e.target.value.replace(/\n/g, "\r\n")
                            : e.target.value,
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
                    <pre className="overflow-auto text-xs">
                      {git.changes || (!git.newFiles?.length && !git.unavailableFiles?.length && t`Working tree clean`)}
                    </pre>
                    {!!git.unavailableFiles?.length && (
                      <div className="text-xs">
                        <p>{t`Symbolic links cannot be included`}</p>
                        {git.unavailableFiles.map((name) => <pre key={name}>{name}</pre>)}
                      </div>
                    )}
                    {!!git.newFiles?.length && (
                      <>
                        <p>{t`Include new files`}</p>
                        {git.newFiles.map((name) => (
                          <label key={name} className="flex items-center gap-2 text-xs">
                            <Checkbox
                              aria-label={name}
                              disabled={busy || git.staged}
                              checked={selected.includes(name)}
                              onCheckedChange={(checked) => void run(() => toggleAddition(name, !!checked))}
                            />
                            <span className="break-all whitespace-pre-wrap">{name}</span>
                          </label>
                        ))}
                      </>
                    )}
                    {selected.map((name) => (
                      <div key={name} className="text-xs">
                        <p className="break-all whitespace-pre-wrap">{name}</p>
                        <pre className="max-h-72 overflow-auto bg-muted p-2">
                          {previews.get(name) ?? t`Preview unavailable`}
                        </pre>
                      </div>
                    ))}
                    {git.staged && (
                      <p>{t`Review staged changes in your repository before committing here.`}</p>
                    )}
                    {git.truncated && (
                      <p>{t`Only the first 1 MiB is shown. The commit includes the full changes.`}</p>
                    )}
                    <pre className="max-h-72 overflow-auto bg-muted p-2 text-xs">{git.text}</pre>
                    <Input
                      value={message}
                      aria-label={t`Commit message`}
                      placeholder={t`Commit message`}
                      onChange={(e) => describe(e.target.value)}
                    />
                    <Button
                      disabled={busy || git.staged || !message.trim() || (!git.changes && !selected.length)}
                      onClick={() =>
                        void run(async () => {
                          await call({
                            kind: "commit",
                            version: git.version!,
                            message,
                            newFiles: selected,
                          });
                          describe("");
                          status(await call({ kind: "git" }));
                        })
                      }
                    >
                      {selected.length
                        ? t`Commit tracked changes and selected files`
                        : t`Commit tracked changes`}
                    </Button>
                    <p className="text-xs text-muted-foreground">
                      {git.published
                        ? t`The last known origin branch matches this commit. GitHub may have changed.`
                        : t`The last known origin branch is missing or differs. Fetch origin in your repository and refresh. If needed, publish this branch from that repository.`}
                    </p>
                    {git.publishCommand && (
                      <pre className="select-all overflow-auto text-xs">{git.publishCommand}</pre>
                    )}
                    <Button
                      variant="outline"
                      disabled={busy || !git.published}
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
          height={Math.min(view.height, innerHeight * 0.65)}
          resize={(height) =>
            patch({
              height: Math.max(140, Math.min(innerHeight * 0.65, height)),
            })
          }
          toggle={() =>
            patch({
              terminal: !view.terminal || view.collapsed,
              collapsed: false,
            })
          }
          ready={!!entries}
          canResume={!guide}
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
  canResume,
  call,
  guide,
}: {
  visible: boolean;
  height: number;
  resize(n: number): void;
  toggle(): void;
  ready: boolean;
  canResume: boolean;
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
    if (!canResume || !visible) return;
    let cancelled = false;
    void invoke
      .current({ kind: "resume" })
      .then((data) => {
        if (!cancelled && data.session) start(data.session);
      })
      .catch(() => {}); // A new thread may have no native grant yet.
    return () => {
      cancelled = true;
    };
  }, [canResume, visible]);
  useEffect(() => {
    if (!session || !visible) return;
    let revision: number | undefined;
    let done = false,
      timer: number;
    async function poll() {
      try {
        const data = await invoke.current({ kind: "poll", session, revision });
        if (done) return;
        revision = data.revision;
        if (data.text !== undefined) print(data.text.replace(/\r\n/g, "\n"));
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
    };
  }, [session, visible]);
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
        <div className="flex flex-col gap-2 p-2" style={{ height: height }}>
          {!ready && !session ? (
            <p>{guide ?? (output || t`Open the worktree first.`)}</p>
          ) : (
            <>
              <pre ref={screen} className="flex-1 overflow-auto whitespace-pre-wrap bg-muted p-2 text-xs">
                {output}
              </pre>
              <p className="text-xs text-muted-foreground">{t`Linux only. Ctrl+C interrupts a command. The session closes after 15 minutes without input.`}</p>
              <form
                className="flex gap-1"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (busy) return;
                  lock(true);
                  try {
                    if (session) {
                      await call({ kind: "input", line, session });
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
                    readOnly={busy}
                    maxLength={4096}
                    onKeyDown={(event) => {
                      if (
                        event.ctrlKey &&
                        event.key === "c" &&
                        event.currentTarget.selectionStart === event.currentTarget.selectionEnd
                      ) {
                        event.preventDefault();
                        void call({ kind: "interrupt", session }).catch((err) => print(String(err)));
                      }
                    }}
                  />
                )}
                <Button size="sm" disabled={busy} type="submit">
                  {session ? t`Send` : t`Start terminal`}
                </Button>
                {session && (
                  <Button
                    variant="ghost"
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      try {
                        await call({ kind: "stop", session });
                        start("");
                      } catch (err) {
                        print(String(err));
                      }
                    }}
                  >{t`Stop`}</Button>
                )}
              </form>
            </>
          )}
        </div>
      )}
    </div>
  );
}
