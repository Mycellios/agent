import { useLingui } from "@lingui/react/macro";
import type { Bot } from "@mycellios/contracts";
import { BotAvatar, Button } from "@mycellios/ui-web";
import { Columns2, ExternalLink, Maximize2, MessageSquare, Minimize2, Plus, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { SideConversationView } from "../../components/SideConversationView";
import { emptySplit, openParallelChat, parallelKey, PARALLEL_EVENT, removeChat, showChat, toggleParallelChats, type ParallelTarget } from "../../lib/parallel-chats";
import { createSpaceRpc } from "../../lib/rpc";
import { isClosedConversation, type ConversationRow } from "../../lib/thread-tabs";
import { DirectChat } from "./direct-chat";
import "./parallel-chats.css";

export function SplitButton() {
  const { i18n } = useLingui();
  const label = i18n.locale.startsWith("es") ? "Dividir pantalla" : "Split view";
  return <Button variant="ghost" size="icon-sm" title={label} aria-label={label} onClick={toggleParallelChats}><Columns2 size={16} /></Button>;
}

type Item = { target: ParallelTarget; title: string; bot?: Bot; group: string; projectId?: string | null };
type Props = {
  user: string; space: string; bots: Bot[]; activeId?: string; main?: ParallelTarget;
  rows: readonly ConversationRow[];
  projects: readonly {name: string; conversations: readonly {botId:string; threadId:string; title:string}[]}[];
  direct: readonly {id:string; title:string; projectId?:string|null}[];
  blocked: boolean; reveal(): void; open(target: ParallelTarget): void; connect():void;
};

function Icon({ item }: { item: Item }) {
  return item.bot ? <BotAvatar identity={item.bot.id} color={item.bot.color} size={23} status={item.bot.status} /> : <MessageSquare size={16}/>;
}

function ChatBody({ item, user, space, connect }: Pick<Props, "user" | "space" | "connect"> & {item: Item}) {
  const target = item.target;
  const botId = "botId" in target ? target.botId : undefined;
  const threadId = "threadId" in target ? target.threadId : undefined;
  const client = useMemo(() => createSpaceRpc(space, botId && threadId ? { botId, taskThreadId: threadId } : undefined), [space, botId, threadId]);
  if ("directId" in target) return <DirectChat user={user} space={space} id={target.directId} rpc={client}
    draft={false} projectId={item.projectId ?? null} onMenu={()=>{}} onConnect={connect} settingsOpen={false} onSaved={()=>{}} />;
  return <SideConversationView embedded client={client} botId={target.botId} threadId={target.threadId}
    title={item.title} micoName={item.bot!.name} onOpenInChat={()=>{}} onClose={()=>{}} />;
}

export function ParallelChats(props: Props) {
  const {i18n} = useLingui();
  const es = i18n.locale.startsWith("es");
  const [state,set] = useState(emptySplit);
  const [hidden,hide] = useState(false);
  const [search,filter] = useState("");
  const [drag,dragging] = useState(false);
  const dock = useRef<HTMLElement>(null);
  const pool = useRef(new Map<string, Item>());
  const bots = props.bots.filter(b => b.spaceId === props.space && !b.archivedAt);
  const items = new Map<string,Item>();
  const main = props.main && parallelKey(props.main);
  const add = (item:Item) => {
    const key = parallelKey(item.target);
    if (key !== main) items.set(key,item);
  };
  const active = bots.find(b=>b.id===props.activeId);
  if(active) for(const row of props.rows) if(!isClosedConversation(row))
    add({target:{botId:active.id,threadId:row.threadId},bot:active,title:row.title || active.name,group:active.name});
  for (const project of props.projects) for (const row of project.conversations) {
    const bot = bots.find(b=>b.id===row.botId);
    if(bot) add({target:{botId:bot.id,threadId:row.threadId},bot,title:row.title || bot.name,group:project.name});
  }
  for (const bot of bots) add({target:{botId:bot.id},title:bot.name,bot,group:"Micos"});
  for (const chat of props.direct) add({target:{directId:chat.id},title:chat.title,group:"Chats",projectId:chat.projectId});
  // Keep already opened tasks when switching the coordinator, never across accounts or Spaces.
  for (const [key,item] of pool.current) {
    if (!state.tabs.includes(key) || !item.bot || item.bot.id===active?.id || !("threadId" in item.target) || !item.target.threadId) continue;
    const bot=bots.find(b=>b.id===item.bot?.id);
    if(bot && !items.has(key)) add({...item,bot});
  }
  useEffect(()=>{
    pool.current = new Map([...items].filter(([key])=>state.tabs.includes(key)));
    if(state.tabs.some(key=>!items.has(key))) set(prev=>prev.tabs.reduce((s,k)=>items.has(k)?s:removeChat(s,k),prev));
  });
  function choose(key:string) {
    if (!items.has(key)) return;
    props.reveal(); hide(false); filter(""); set(s=>showChat(s,key));
  }
  const visible = !hidden && !props.blocked && (state.picker || state.visible.length>0);
  function picker() {
    props.reveal(); hide(false); filter(""); set(s=>({...s,picker:true}));
  }
  useEffect(()=>{
    const handle = (event:Event)=>{
      const target = (event as CustomEvent<ParallelTarget>).detail;
      if (target && items.has(parallelKey(target))) choose(parallelKey(target));
      else if(!target && visible) hide(true);
      else if(!target && state.tabs.length) {props.reveal(); hide(false);}
      else picker();
    };
    const over=(event:DragEvent)=>{
      if(event.dataTransfer?.types.some(type=>type==="application/x-mycellios-bot-id" || type==="application/x-mycellios-parallel")) dragging(true);
    };
    const stop=()=>dragging(false);
    window.addEventListener(PARALLEL_EVENT,handle);
    window.addEventListener("dragover",over);
    window.addEventListener("dragend",stop);
    window.addEventListener("drop",stop);
    return ()=>{window.removeEventListener(PARALLEL_EVENT,handle);window.removeEventListener("dragover",over);window.removeEventListener("dragend",stop);window.removeEventListener("drop",stop);};
  });
  const shown = state.visible.filter(id=>items.has(id) && (!state.expanded || state.focus===id));
  const closeLabel=es?"Cerrar":"Close";
  const addLabel=es?"Añadir conversación":"Add conversation";
  return <>
    {drag && <div className="rk-parallel-drop" onDragOver={e=>{e.preventDefault();e.dataTransfer.dropEffect="copy";}}
      onDrop={e=>{e.preventDefault();const id=e.dataTransfer.getData("application/x-mycellios-bot-id");dragging(false);
        if(id) return choose(parallelKey({botId:id}));
        const raw=e.dataTransfer.getData("application/x-mycellios-parallel");
        try { choose(parallelKey(JSON.parse(raw))); } catch { /* external drag */ }}}>
      <span className="flex items-center gap-2"><Columns2 size={17}/>{es?"Abrir al lado":"Open beside"}</span></div>}
    {visible && <aside className="rk-parallel" ref={dock} aria-label={es?"En paralelo":"Parallel chats"}>
      <div className="rk-parallel-grip" onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={e=>{if(!e.currentTarget.hasPointerCapture(e.pointerId)||!dock.current)return;
          const box=dock.current.getBoundingClientRect();
          const left=dock.current.previousElementSibling?.getBoundingClientRect().left ?? 0;
          dock.current.style.setProperty("--parallel-width",Math.max(320,Math.min(box.right-left-320,box.right-e.clientX))+"px");
        }}/>
      {state.picker ? <>
        <div className="rk-parallel-head"><Columns2 size={16}/><span className="flex-1 text-sm font-medium">{es?"Abrir al lado":"Open beside"}</span>
          <Button variant="ghost" size="icon-sm" aria-label={closeLabel} onClick={()=>set(s=>({...s,picker:false}))}><X size={16}/></Button></div>
        <div className="m-3 flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm"><Search size={15}/>
          <input autoFocus className="min-w-0 flex-1 bg-transparent" placeholder={es?"Buscar Micos y conversaciones":"Search Micos and conversations"} value={search} onChange={e=>filter(e.target.value)}
            onKeyDown={e=>{if(e.key==="Escape")set(s=>({...s,picker:false}));}}/></div>
        <div className="rk-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-3">
          {Array.from(new Set([...items.values()].map(i=>i.group))).map(group=>{
            const rows=[...items].filter(([,item])=>item.group===group && (item.title+" "+group+" "+(item.bot?.name??"")).toLocaleLowerCase().includes(search.toLocaleLowerCase()));
            return rows.length ? <div key={group}><div className="px-2 py-2 text-xs text-muted-foreground">{group}</div>{rows.map(([key,item])=>
              <Button key={key} variant="ghost" className="flex w-full justify-start gap-2" onClick={()=>choose(key)}><Icon item={item}/><span className="min-w-0 flex-1 truncate text-start">{item.title}</span>
                {item.bot && group==="Micos" && <span className="text-xs text-muted-foreground">
                  {item.bot.unread ? (es?"Sin leer":"Unread") : item.bot.status==="running" ? (es?"En curso":"Working") : item.bot.status==="waiting_input" ? (es?"Te necesita":"Needs you") : ""}
                </span>}
              </Button>)}</div>:null;
          })}
          {!items.size && <p className="px-2 text-sm text-muted-foreground">{es?"No hay otras conversaciones en este espacio.":"No other conversations in this Space."}</p>}
        </div>
      </> : <>
        {state.tabs.length>shown.length && <div className="flex gap-1 overflow-x-auto border-b p-1">{state.tabs.map(k=>
          <Button key={k} size="sm" variant={state.focus===k?"secondary":"ghost"} className="max-w-40" onClick={()=>choose(k)}><span className="truncate">{items.get(k)?.title}</span></Button>)}</div>}
        {shown.map((key,index)=>{
          const item=items.get(key)!;
          const enlarge=state.expanded?(es?"Restaurar":"Restore"):(es?"Ampliar":"Expand");
          const open=es?"Abrir en el chat":"Open in the chat";
          return <article key={key} onFocusCapture={()=>set(s=>s.focus===key?s:{...s,focus:key})}>
            <div className="rk-parallel-head"><Icon item={item}/><span className="min-w-0 flex-1 truncate text-sm font-medium" title={item.title}>
              {item.bot && item.title!==item.bot.name ? item.bot.name+" · ":null}{item.title}</span>
              {index===0 && <Button variant="ghost" size="icon-sm" title={addLabel} aria-label={addLabel} onClick={picker}><Plus size={16}/></Button>}
              <Button size="icon-sm" variant="ghost" title={open} aria-label={open} onClick={()=>{set(s=>removeChat(s,key));props.open(item.target);}}><ExternalLink size={14}/></Button>
              {state.visible.length>1 && <Button size="icon-sm" variant="ghost" aria-label={enlarge} title={enlarge}
                onClick={()=>set(s=>({...s,focus:key,expanded:!s.expanded}))}>{state.expanded?<Minimize2 size={14}/>:<Maximize2 size={14}/>}</Button>}
              <Button size="icon-sm" variant="ghost" aria-label={closeLabel} title={closeLabel} onClick={()=>set(s=>removeChat(s,key))}><X size={15}/></Button>
            </div>
            <ChatBody item={item} user={props.user} space={props.space} connect={props.connect}/>
          </article>;
        })}
      </>}
    </aside>}
  </>;
}

export function ParallelTasks({ botId, rows }: {botId:string; rows:readonly ConversationRow[]}) {
  const {i18n}=useLingui();
  const es=i18n.locale.startsWith("es");
  const tasks = rows.filter(row => !isClosedConversation(row) &&
    (row.kind === "delegation" || row.startedBy === "agent" || row.startedBy === "delegation"));
  const summary = tasks.filter(row => row.state === "running" || row.state === "queued" || row.state === "waiting").slice(0, 3);
  const completed = tasks.filter(row => row.state === "idle" && row.outcome === "completed")
    .sort((a, b) => (b.updatedAt ?? b.createdAt ?? "").localeCompare(a.updatedAt ?? a.createdAt ?? ""));
  // Keep the latest result accessible even when all three active slots are occupied.
  summary.push(...completed.slice(0, Math.max(1, 3 - summary.length)));
  if (!summary.length) return null;
  return <div className="my-2 divide-y border-y">{summary.map(row => {
    const done = row.state === "idle";
    const label = done ? (es ? "Completado" : "Completed")
      : row.state === "waiting" ? (es ? "Te necesita" : "Needs you") : (es ? "En curso" : "Working");
    return <Button key={row.threadId} variant="ghost" className="w-full justify-start gap-2 rounded-none text-sm" onClick={() => openParallelChat(botId, row.threadId)}>
      <span className={done ? "size-2 rounded-full bg-emerald-500" : "size-2 rounded-full bg-amber-400"}/>
      <span className="min-w-0 flex-1 truncate text-start">{row.title}</span>
      <span className="text-xs text-muted-foreground">{label}</span><Columns2 size={14}/>
    </Button>;
  })}</div>;
}
