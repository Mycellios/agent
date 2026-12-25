// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ParallelChats } from "./parallel-chats";
import { openParallelChat, toggleParallelChats } from "../../lib/parallel-chats";
import { createSpaceRpc } from "../../lib/rpc";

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
