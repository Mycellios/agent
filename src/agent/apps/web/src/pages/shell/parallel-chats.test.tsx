// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ParallelTasks, recentTasks } from "../../components/ParallelTasks";
import { ParallelChats } from "./parallel-chats";
import { openParallelChat, PARALLEL_EVENT, toggleParallelChats } from "../../lib/parallel-chats";
import { createSpaceRpc } from "../../lib/rpc";
import { readComposerContent, writeComposerDraft } from "../../lib/composer-draft";

vi.mock("@lingui/react/macro",()=>({useLingui:()=>({i18n:{locale:"es"},t:(s: TemplateStringsArray,...v:unknown[])=>String.raw(s,...v)})}));
vi.mock("@lingui/core/macro",()=>({t:(s: TemplateStringsArray,...v:unknown[])=>String.raw(s,...v)}));
vi.mock("./direct-chat",()=>({DirectChat:({id}:{id:string})=><span>{id}</span>}));
vi.mock("../../lib/rpc",async importOriginal=>({...(await importOriginal<typeof import("../../lib/rpc")>()),createSpaceRpc:vi.fn((_space:string,target?:{taskThreadId:string})=>{
  const threadId=target?.taskThreadId ?? "main";
  return {threads:{head:async()=>({threadId,cursor:1}),get:async({botId}:{botId:string})=>({threadId,botId,messages:[],cursor:1}),markRead:async()=>({})}};
})}));
vi.mock("../../components/AskCard",()=>({AskCard:()=>null}));
vi.mock("@mycellios/chat-ui/web",()=>({ChatMarkdown:({children}:{children:ReactNode})=>children}));

it("opens only selected chats in this Space and keeps their independent drafts across expand, collapse and close",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div");
  document.body.append(host);
  const root=createRoot(host);
  const bots=["a","b","c","foreign"].map(id=>({id,name:id,color:"blue",spaceId:id==="foreign"?"other":"s",status:"idle"}));
  const button=(name:string)=>host.querySelector<HTMLButtonElement>('button[aria-label="'+name+'"]')!;
  const fields=()=>Array.from(host.querySelectorAll("textarea"));
  try {
    await act(async()=>root.render(<ParallelChats user="u" space="s" bots={bots as never} activeId="a" main={{botId:"a"}}
      projects={[]} rows={[{threadId:"task",title:"Review"}]} direct={[]} blocked={false} reveal={()=>{}} open={()=>{}} connect={()=>{}}/>));
    await act(async()=>toggleParallelChats());
    expect(host.textContent).not.toContain("foreign");
    expect(createSpaceRpc).not.toHaveBeenCalled();
    await act(async()=>openParallelChat("a","task"));
    await act(async()=>openParallelChat("b"));
    expect(fields()).toHaveLength(2);
    expect(createSpaceRpc).toHaveBeenCalledWith("s",{botId:"a",taskThreadId:"task"});
    expect(createSpaceRpc).toHaveBeenCalledWith("s",undefined);
    for (const [i,field] of fields().entries()) await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field,"draft "+i);
      field.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await act(async()=>button("Ampliar").click());
    expect(fields()).toHaveLength(1);
    await act(async()=>button("Restaurar").click());
    expect(fields().map(f=>f.value)).toEqual(["draft 0","draft 1"]);
    await act(async()=>button("Cerrar").click());
    expect(fields().map(f=>f.value)).toEqual(["draft 1"]);
    await act(async()=>toggleParallelChats());
    expect(fields()).toHaveLength(0);
    await act(async()=>toggleParallelChats());
    expect(fields()[0]?.value).toBe("draft 1");
  }finally{await act(async()=>root.unmount());host.remove();localStorage.clear();vi.unstubAllGlobals();}
});

it("opens a structured draft from the embedded chat in the full composer", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const open = vi.fn();
  const draft = {
    text: "Review the document",
    scope: "u/s",
    mentions: [{ kind: "group" as const, id: "team", name: "Design" }],
  };
  writeComposerDraft("bot:b", draft);
  const bots = ["a", "b"].map((id) => ({
    id,
    name: id,
    color: "blue",
    spaceId: "s",
    status: "idle",
  }));
  try {
    await act(async () =>
      root.render(
        <ParallelChats
          user="u"
          space="s"
          bots={bots as never}
          activeId="a"
          main={{ botId: "a" }}
          projects={[]}
          rows={[]}
          direct={[]}
          blocked={false}
          reveal={() => {}}
          open={open}
          connect={() => {}}
        />,
      ),
    );
    await act(async () => toggleParallelChats());
    await act(async () => openParallelChat("b"));
    const action = [...host.querySelectorAll("article button")].find(
      (button) => button.textContent === "Open in the chat",
    ) as HTMLButtonElement;
    expect(action).toBeTruthy();
    await act(async () => action.click());
    expect(open).toHaveBeenCalledExactlyOnceWith({ botId: "b" });
    expect(host.querySelector("article")).toBeNull();
    expect(readComposerContent("bot:b", draft.scope)).toEqual(draft);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it("shows recent completed Mico tasks alongside active work and opens the finished thread", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const open = vi.fn();
  window.addEventListener(PARALLEL_EVENT, open);
  const done = { kind: "delegation", state: "idle", outcome: "completed" } as const;
  try {
    await act(async () => root.render(<ParallelTasks botId="a" rows={recentTasks([
      { ...done, threadId: "archived", title: "Archivada", archived: true },
      { ...done, threadId: "failed", title: "Fallida", outcome: "failed" },
      { ...done, threadId: "stopped", title: "Cancelada", outcome: "interrupted" },
      { ...done, threadId: "personal", title: "Personal", kind: "conversation", startedBy: "user" },
      { ...done, threadId: "agent", title: "Informe", kind: "conversation", startedBy: "agent" },
    ])} />));
    expect(host.textContent).toBe("InformeCompleted");
    await act(async () => root.render(<ParallelTasks botId="a" rows={recentTasks([
      { ...done, threadId: "old", title: "Anterior", updatedAt: "2026-01-01T00:00:00Z" },
      { ...done, threadId: "retry", title: "Reintento", state: "running" },
      { ...done, threadId: "ask", title: "Pregunta", state: "waiting" },
      { ...done, threadId: "new", title: "Resultado", updatedAt: "2026-01-02T00:00:00Z" },
    ])} />));
    const buttons = Array.from(host.querySelectorAll("button"));
    expect(buttons.map(b => b.textContent)).toEqual(["ReintentoWorking", "PreguntaNeeds you", "ResultadoCompleted"]);
    buttons[2]!.click();
    expect(open.mock.calls[0]![0].detail).toEqual({ botId: "a", threadId: "new" });
    await act(async () => root.render(<ParallelTasks botId="a" rows={recentTasks([
      { ...done, threadId: "a", title: "A", state: "running" },
      { ...done, threadId: "b", title: "B", state: "queued" },
      { ...done, threadId: "c", title: "C", state: "waiting" },
      { ...done, threadId: "new", title: "Resultado" },
    ])} />));
    expect(host.querySelectorAll("button")).toHaveLength(4);
    expect(host.lastElementChild?.lastElementChild?.textContent).toBe("ResultadoCompleted");
  } finally {
    window.removeEventListener(PARALLEL_EVENT, open);
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
