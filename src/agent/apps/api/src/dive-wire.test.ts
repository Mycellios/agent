import { once, EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createNoServerWebSocketServer } from "@mycellios/adapters";
import { Hono } from "hono";
import WebSocket from "ws";
import { expect, it, vi } from "vitest";
import { mountDive } from "./dive.js";

const fake = vi.hoisted(() => ({open:vi.fn(),control:vi.fn(),watch:vi.fn(),focus:vi.fn()}));
vi.mock("@mycellios/adapters", async original => ({
  ...await original<typeof import("@mycellios/adapters")>(), openDive:fake.open,
}));
vi.mock("./dive-desktop.js", () => ({controlDesktop:fake.control, navigation:[]}));

vi.mock("./dive-stop.js", () => ({watchLensStop:()=>()=>{},watchLensOpen:fake.watch,focusLens:fake.focus}));
vi.mock("./dive-observe.js", () => ({observeDesktop:async()=>[{name:"buscar",x:250,y:300}]}));

it.each(["shortcut","workspace","guided","assist","sequence","auto","1","off"])("requires explicit automatic control on the local WebSocket (%s)", async mode => {
  fake.open.mockClear();
  fake.control.mockReset();
  const dir = mkdtempSync(join(tmpdir(),"dive-wire-"));
  const provider = Object.assign(new EventEmitter(), {
    readyState:1, bufferedAmount:0, send:vi.fn(), terminate:vi.fn(),
  });
  const upstream = (type:string, fields={}) => provider.emit("message",JSON.stringify({type,...fields}));
  fake.open.mockReturnValue(provider);
  fake.control.mockResolvedValueOnce("sent").mockResolvedValue("denied");
  const app = new Hono();
  const original = Object.getOwnPropertyDescriptor(process,"platform")!;
  let origin = "";
  const deps = {prisma:{bot:{findFirst:async()=>({name:"Mico"})}} as never, trustedOrigin:(o:string)=>o===origin};
  const auth = async()=>({userId:"owner",spaceId:"local"} as never);
  const env = {MYCELLIOS_DIVE_USER_ID:"owner",MYCELLIOS_DIVE_API_KEY:"mock"};
  let api;
  try {
    Object.defineProperty(process,"platform",{value:"darwin"});
    api=mountDive(app,deps,auth,env,dir);
    const hosted = new Hono();
    mountDive(hosted,deps,auth,env);
    expect(await (await hosted.request("/api/dive/status")).json()).toEqual({enabled:true});
  } finally { Object.defineProperty(process,"platform",original); }
  const server=serve({fetch:app.fetch,port:0,hostname:"127.0.0.1",
    websocket:{server:createNoServerWebSocketServer()}});
  await once(server,"listening");
  origin="http://127.0.0.1:"+(server.address() as AddressInfo).port;
  const unregister=vi.fn();
  fake.watch.mockReset().mockReturnValue(unregister);
  const ws=new WebSocket(origin.replace("http:","ws:")+"/api/dive/live?v=1&control="+mode+"&bot=mico"+(mode==="shortcut"?"&shortcut=1":""),{origin});
  const messages:string[]=[];
  ws.on("message",m=>messages.push(m.toString()));
  try {
    await once(ws,"open");
    if (mode==="shortcut") {
      expect(fake.open).not.toHaveBeenCalled();
      expect(fake.watch).toHaveBeenCalledOnce();
      fake.watch.mock.calls[0]![0]();
      await vi.waitFor(()=>expect(messages).toContain("open"));
      ws.send("focus");
      ws.send("focus");
      await vi.waitFor(()=>expect(fake.focus).toHaveBeenCalledOnce());
      ws.close();
      await vi.waitFor(()=>expect(unregister).toHaveBeenCalledOnce());
      expect(fake.focus).toHaveBeenCalledOnce();
      return;
    }
    expect(fake.open).toHaveBeenCalledOnce();
    if (mode !== "workspace") {
      upstream("session.created", {session:{model:"qwen3.8-omni-flash-realtime"}});
      expect(JSON.parse(provider.send.mock.calls[0]![0]).session.tools).toBeUndefined();
      expect(fake.control).not.toHaveBeenCalled();
      return;
    }
    upstream("session.updated");
    upstream("input_audio_buffer.speech_started");
    await vi.waitFor(()=>expect(messages).toContain("frame:1"));
    ws.send(Buffer.alloc(1280));
    ws.send("1:+/9j/");
    ws.send("1:.AAAA");
    await vi.waitFor(()=>expect(provider.send).toHaveBeenCalledTimes(2));
    upstream("input_audio_buffer.speech_stopped");
    upstream("response.created",{response:{id:"first"}});
    upstream("response.function_call_arguments.done",{response_id:"first",call_id:"order",
      name:"desktop",arguments:'{"action":"browser"}'});
    upstream("response.done",{response:{id:"first",status:"completed",usage:{
      input_tokens:10,output_tokens:3,total_tokens:13,input_tokens_details:{text_tokens:5,audio_tokens:5},
      output_tokens_details:{text_tokens:3},
    }}});
    await vi.waitFor(()=>expect(messages).toContain("frame:41"), {timeout:3000});
    expect(fake.control).toHaveBeenCalledExactlyOnceWith({action:"browser"},expect.any(AbortSignal),undefined);
    ws.send("41:./9j/BBBB");
    await vi.waitFor(()=>expect(provider.send.mock.calls.at(-1)![0]).toContain("response.create"));
    const {next} = JSON.parse(JSON.parse(provider.send.mock.calls.at(-2)![0]).item.output);
    expect(next).toMatch(/^[0-9a-f]{12}$/);
    upstream("response.created",{response:{id:"followup"}});
    upstream("response.function_call_arguments.done",{response_id:"followup",call_id:"second",
      name:"desktop",arguments:JSON.stringify({action:"click",target:0,resume:next})});
    upstream("response.done",{response:{id:"followup",status:"completed",usage:{
      input_tokens:10,output_tokens:3,total_tokens:13,input_tokens_details:{text_tokens:5,audio_tokens:5},
      output_tokens_details:{text_tokens:3},
    }}});
    await vi.waitFor(()=>expect(messages).toContain("action:denied"));
    expect(fake.control).toHaveBeenLastCalledWith({action:"click",x:250,y:300,expectedName:"buscar"},expect.any(AbortSignal),undefined);
    ws.send("control:off");
    await vi.waitFor(()=>expect(messages).toContain("control:off"));
    expect(ws.readyState).toBe(WebSocket.OPEN);
    api.closeAll();
    await once(ws,"close");
    expect(provider.terminate).toHaveBeenCalledOnce();
  } finally {
    ws.terminate();
    api.closeAll();
    server.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
