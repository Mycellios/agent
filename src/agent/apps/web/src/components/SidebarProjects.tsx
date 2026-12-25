import { ParallelRow } from "./ParallelRow";
import { Trans, useLingui } from "@lingui/react/macro";
import type { DirectChatRow, ProjectSummary } from "@mycellios/contracts";
import {
  Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
  Input, OptionSelect, Popover, PopoverContent, PopoverTrigger,
} from "@mycellios/ui-web";
import { ChevronDown, Folder, MessageSquare, MessageSquarePlus, MoreHorizontal, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  createProjectHistoryPreloader, projectHistoryPreloads, readLastProjectThread, scopedProjectHistoryPreloader,
} from "../lib/project-history-preload";
import type { RpcClient } from "../lib/rpc";
import { useSidebarSectionCollapsed } from "../lib/sidebar-sections";
import { SidebarProjectActions } from "./SidebarProjectActions";

export function SidebarProjects({ embedded = false, parallelEnabled, projects, rpc, bots, activeThread, historyPreferenceKey, creating, onCreating, onRefresh, onSelect, onWarm, failed, directRows = [], directId, directProject, onDirect }: {
  embedded?: boolean;
  parallelEnabled?: boolean; directRows?: DirectChatRow[]; directId?: string | null; directProject?: string | null;
  onDirect?(id?: string, projectId?: string): void;
  projects: ProjectSummary[]; rpc: RpcClient; bots: { id: string; name: string }[];
  historyPreferenceKey?: string;
  activeThread?: string; creating: boolean; onCreating(value: boolean): void; onRefresh(): void;
  onSelect(botId: string, threadId: string): void;
  onWarm?(botId: string, threadId: string): Promise<void>;
  failed: boolean;
}) {
  const { t } = useLingui();
  const chatFoldersLabel = t`Chat folders`;
  const activeProjectId = directProject ?? projects.find(p => p.conversations.some(c => c.threadId === activeThread))?.id;
  const [sectionCollapsed, toggleSection] = useSidebarSectionCollapsed("projects");
  const [expanded, expand] = useState<string[]>(() => activeProjectId ? [activeProjectId] : []);
  const [intendedProjectId, setIntendedProjectId] = useState<string>();
  const [lastProjectThread, setLastProjectThread] = useState(() => readLastProjectThread(historyPreferenceKey));
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [headingMenu, setHeadingMenu] = useState(false);
  const folderInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!creating || !embedded) return;
    // Wait for the Micos menu to release focus before editing the folder name.
    const frame = requestAnimationFrame(() => folderInput.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [creating, embedded]);
  const projectId = useRef(crypto.randomUUID());
  const alive = useRef(true);
  const saving = useRef(false);
  const [unscopedPreloader] = useState(createProjectHistoryPreloader);
  const preloader = historyPreferenceKey ? scopedProjectHistoryPreloader(historyPreferenceKey) : unscopedPreloader;
  const warmingIntent = useRef(false);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    if (activeProjectId) expand(ids => ids.includes(activeProjectId) ? ids : [...ids, activeProjectId]);
  }, [activeProjectId, activeThread]);
  useEffect(() => {
    if (!activeProjectId || !activeThread || !historyPreferenceKey) return;
    setLastProjectThread(activeThread);
    try { localStorage.setItem(historyPreferenceKey, activeThread); } catch { /* Keep the in-memory hint. */ }
  }, [activeProjectId, activeThread, historyPreferenceKey]);
  const warmTargets = JSON.stringify(projectHistoryPreloads(
    projects, intendedProjectId, expanded.at(-1), lastProjectThread, activeThread,
  ));
  useEffect(() => {
    if (!onWarm) return;
    return preloader.schedule(JSON.parse(warmTargets) as [string, string][], onWarm);
  }, [onWarm, preloader, warmTargets]);
  function warmFromIntent(botId: string, threadId: string) {
    if (!onWarm || threadId === activeThread || warmingIntent.current || preloader.isInFlight(threadId)) return;
    warmingIntent.current = true;
    void onWarm(botId, threadId).catch(() => undefined).finally(() => { warmingIntent.current = false; });
  }
  function clearProjectIntent(projectId: string) {
    setIntendedProjectId(id => id === projectId ? undefined : id);
  }
  const loadError = failed && <p role="alert" className="text-xs text-destructive"><Trans>Chat folders are unavailable. Try again.</Trans></p>;
  const content = <>
    {!embedded && <div className="flex items-center justify-between gap-1 ps-1 pe-2 text-xs font-medium text-muted-foreground"
      onContextMenu={event => { event.preventDefault(); setHeadingMenu(true); }}>
      <button type="button" aria-expanded={!sectionCollapsed} data-testid="sidebar-projects-toggle" onClick={toggleSection}
        className="group/section flex min-h-7 min-w-0 items-center gap-1 rounded-md px-1.5 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring">
        <span><Trans>Chat folders</Trans></span>
        <ChevronDown aria-hidden="true" size={13} className={`shrink-0 transition-transform motion-reduce:transition-none ${sectionCollapsed ? "-rotate-90" : "opacity-0 group-hover/section:opacity-100 group-focus-visible/section:opacity-100"}`} />
      </button>
      <DropdownMenu open={headingMenu} onOpenChange={setHeadingMenu}>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className="shrink-0"
          aria-label={t`Actions for ${chatFoldersLabel}`} />}>
          <MoreHorizontal size={14} aria-hidden="true" />
        </DropdownMenuTrigger>
        {/* The folder name input keeps the focus once the form opens. */}
        <DropdownMenuContent align="end" finalFocus={!creating}>
          <DropdownMenuItem data-testid="create-new-chat-folder" onClick={() => { if (sectionCollapsed) toggleSection(); onCreating(true); }}>
            <MessageSquarePlus /><Trans>New chat folder</Trans>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>}
    {creating ? <form className="space-y-2 p-2" onSubmit={async event => {
      event.preventDefault(); if (saving.current || !name.trim()) return;
      saving.current = true; setBusy(true); setError("");
      try {
        const project = await rpc.development.saveProject({ id: projectId.current, name: name.trim() });
        if (!alive.current) return;
        expand(ids => [...ids, project.id]); projectId.current = crypto.randomUUID(); setName(""); onCreating(false); onRefresh();
      } catch { if (alive.current) setError(t`Could not save the folder. Try again.`); }
      finally { saving.current = false; if (alive.current) setBusy(false); }
    }}>
      <Input ref={folderInput} aria-label={t`Folder name`} placeholder={t`Folder name`} autoFocus maxLength={100} value={name} disabled={busy} onChange={e => setName(e.target.value)} />
      <div className="flex gap-1"><Button type="submit" size="sm" disabled={busy || !name.trim()}><Trans>Create</Trans></Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => onCreating(false)}><Trans>Cancel</Trans></Button></div>
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
      {loadError}
    </form> : embedded ? loadError : null}
    {!embedded && sectionCollapsed ? null : projects.map(project => <div key={project.id} className="min-w-0">
      <div className="group/project flex min-w-0 items-center gap-1">
        <Button variant="ghost" size="sm" className="min-w-0 flex-1 justify-start gap-2 px-2 font-normal" aria-expanded={expanded.includes(project.id)}
          onPointerEnter={() => setIntendedProjectId(project.id)} onPointerLeave={() => clearProjectIntent(project.id)}
          onFocus={() => setIntendedProjectId(project.id)} onBlur={() => clearProjectIntent(project.id)}
          onClick={() => expand(ids => ids.includes(project.id) ? ids.filter(id => id !== project.id) : [...ids, project.id])}>
          <Folder size={16} className="shrink-0" /><span className="truncate">{project.name}</span>
          <ChevronDown size={13} className={expanded.includes(project.id) ? "shrink-0" : "shrink-0 -rotate-90"} />
        </Button>
        <NewProjectConversation onDirect={onDirect} project={project} bots={bots} rpc={rpc} onCreated={(botId, threadId) => { onRefresh(); onSelect(botId, threadId); }} />
        <SidebarProjectActions project={project} rpc={rpc} onRefresh={onRefresh} />
      </div>
      {expanded.includes(project.id) ? <div className="ms-4 space-y-0.5 border-s border-sidebar-border ps-2">
        {project.conversations.map(chat => <ParallelRow key={chat.threadId} target={parallelEnabled && chat.threadId !== activeThread ? {botId:chat.botId,threadId:chat.threadId}:undefined}><Button variant={chat.threadId === activeThread ? "secondary" : "ghost"} size="sm" className="w-full min-w-0 justify-start gap-2 aria-[current=page]:font-semibold"
          onPointerEnter={() => warmFromIntent(chat.botId, chat.threadId)} onFocus={() => warmFromIntent(chat.botId, chat.threadId)}
          aria-current={chat.threadId === activeThread ? "page" : undefined} onClick={() => onSelect(chat.botId, chat.threadId)} title={chat.title}>
          <MessageSquare size={14} className="shrink-0" /><span className="truncate">{chat.title}</span>{chat.unread ? <span aria-label={t`Unread`} className="size-1.5 shrink-0 rounded-full bg-primary" /> : null}
        </Button></ParallelRow>)}
        {directRows.filter(row => row.projectId === project.id).map(row =>
          <ParallelRow key={row.id} target={parallelEnabled && directId !== row.id ? {directId:row.id}:undefined}><Button variant={directId === row.id ? "secondary" : "ghost"} size="sm"
            title={row.title} className="w-full min-w-0 justify-start gap-2 aria-[current=page]:font-semibold" aria-current={directId === row.id ? "page" : undefined}
            onClick={() => onDirect?.(row.id)}><MessageSquare size={14} /><span className="truncate">{row.title}</span></Button></ParallelRow>)}
        {!project.conversations.length && !directRows.some(row => row.projectId === project.id) ? <p className="px-2 py-1 text-xs text-muted-foreground"><Trans>Add a conversation to begin.</Trans></p> : null}
      </div> : null}
    </div>)}
  </>;
  return embedded ? content : <section aria-label={chatFoldersLabel} className="min-w-0 shrink-0 pt-1">{content}</section>;
}

function NewProjectConversation({ project, bots, rpc, onCreated, onDirect }: {
  onDirect?(id?: string, projectId?: string): void;
  project: ProjectSummary; bots: { id: string; name: string }[]; rpc: RpcClient; onCreated(botId: string, threadId: string): void;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false), [title, setTitle] = useState(""), [botId, setBotId] = useState(bots[0]?.id ?? "");
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const request = useRef<{ botId: string; title: string; key: string } | null>(null), pending = useRef(false), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const bot = bots.some(b => b.id === botId) ? botId : bots[0]?.id ?? "";
  return <Popover open={open} onOpenChange={value => { if (!busy) setOpen(value); }}>
    <PopoverTrigger render={<Button variant="ghost" size="icon-sm"
      aria-label={t`New conversation in ${project.name}`} title={t`New conversation in ${project.name}`}
      className="shrink-0 [@media(hover:hover)_and_(pointer:fine)]:opacity-0 group-hover/project:opacity-100! group-focus-within/project:opacity-100! data-[popup-open]:opacity-100!" />}
    ><Plus size={14} /></PopoverTrigger>
    <PopoverContent align="start" className="w-72 max-w-[calc(100vw-2rem)]">
      {onDirect && <Button variant="secondary" className="mb-3 w-full" disabled={busy}
        onClick={() => { setOpen(false); onDirect(undefined, project.id); }}>{t`New chat without a Mico`}</Button>}
      <form className="space-y-3" onSubmit={async event => {
        event.preventDefault(); if (pending.current || !title.trim() || !bot) return;
        pending.current = true; setBusy(true); setError("");
        if (request.current?.botId !== bot || request.current?.title !== title.trim())
          request.current = { botId: bot, title: title.trim(), key: `project-task:${crypto.randomUUID()}` };
        try {
          const result = await rpc.development.open({ botId: bot, projectKey: `project:${project.id}`, taskKey: request.current.key, title: title.trim() });
          if (!alive.current) return;
          request.current = null; setOpen(false); setTitle(""); onCreated(bot, result.threadId);
        } catch { if (alive.current) setError(t`Could not create the conversation. Try again.`); }
        finally { pending.current = false; if (alive.current) setBusy(false); }
      }}>
        <div className="flex items-center justify-between gap-2"><span className="truncate text-sm font-medium">{project.name}</span><Button variant="ghost" size="icon-sm" aria-label={t`Close`} disabled={busy} onClick={() => setOpen(false)}><X size={14} /></Button></div>
        <Input aria-label={t`Conversation title`} placeholder={t`What do you want to work on?`} autoFocus maxLength={100} value={title} disabled={busy} onChange={e => setTitle(e.target.value)} />
        {bots.length > 1 ? <OptionSelect aria-label={t`Mico`} value={bot} options={bots.map(b => ({ value: b.id, label: b.name }))} onValueChange={setBotId} disabled={busy} /> : null}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <Button type="submit" size="sm" disabled={busy || !title.trim() || !bot}><Trans>Create conversation</Trans></Button>
      </form>
    </PopoverContent>
  </Popover>;
}
