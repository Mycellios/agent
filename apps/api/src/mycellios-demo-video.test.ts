import {afterEach,it,expect,vi} from "vitest";
import {RPCHandler} from "@orpc/server/fetch";
import {serializeModelSecret} from "@mycellios/adapters";
import {productBrand,type Actor} from "@mycellios/contracts";
import {createRouter,type RouterDeps} from "./router.js";
const actor:Actor={userId:"alice",spaceId:"personal",email:"alice@test.invalid",isDeploymentOwner:false};
const KEY="11111111-2222-3333-4444-555555555555";
const recording={url:"https://example.com/",title:"Example",format:"9x16",voice:true,scenes:[{url:"/pricing",caption:"Plans",actions:[{click:"#buy"}]}]};
afterEach(()=>vi.unstubAllEnvs());
function enable(){vi.stubEnv("MYCELLIOS_MANAGED_APPS_ENABLED","true");vi.stubEnv("MYCELLIOS_DEMO_VIDEO_ENABLED","true");}
function setup() {
 const upstream=vi.fn<typeof fetch>().mockResolvedValue(Response.json({status:"ok"})),lookup=vi.fn(async()=>[{id:"owned",userId:"alice",provider:"openai-compatible",secretId:"one",userPreferences:[]}]);
 const deps={prisma:{userModelCredential:{findMany:lookup},secret:{findFirst:vi.fn(async()=>({ciphertext:"fixture"}))}},
  secrets:{load:vi.fn(async()=>serializeModelSecret({kind:"openai_compatible",baseUrl:productBrand.apiBaseUrl,apiKey:"private-fixture",enabledModelIds:[]}))},
  env:{sandboxProvider:"fake"},modelConnectionFetch:upstream} as unknown as RouterDeps;
 const handler=new RPCHandler(createRouter(deps));
 return {upstream,lookup,call:async(action:string,o:{expectedUserId?:string|null;payload?:unknown;key?:string;owner?:Actor|null}={})=>{
  const expectedUserId=o.expectedUserId===null?undefined:o.expectedUserId??"alice";
  const result=await handler.handle(new Request("http://127.0.0.1/rpc/models/mycelliosDemoVideo",{method:"POST",headers:{"content-type":"application/json"},
   body:JSON.stringify({json:{action,expectedUserId,payload:JSON.stringify(o.payload??{}),key:o.key}})}),{prefix:"/rpc",context:{actor:o.owner===undefined?actor:o.owner}});
  return result.response!;
 }};
}
const body=(f:ReturnType<typeof setup>,n=0)=>JSON.parse(String(f.upstream.mock.calls[n]?.[1]?.body));
it.each([["false","true"],["true","false"],["true",undefined],[undefined,"true"]])("stays off unless both flags are true (%s, %s)",async(apps,video)=>{
 if(apps)vi.stubEnv("MYCELLIOS_MANAGED_APPS_ENABLED",apps);if(video)vi.stubEnv("MYCELLIOS_DEMO_VIDEO_ENABLED",video);
 const f=setup();expect((await f.call("info")).status).toBe(412);expect((await f.call("execute",{payload:{input:recording,quoteToken:"t"},key:KEY})).status).toBe(412);
 expect(f.lookup).not.toHaveBeenCalled();expect(f.upstream).not.toHaveBeenCalled();
});
it("also opens with the media studio flag, like the other Credit media apps",async()=>{
 vi.stubEnv("MYCELLIOS_MANAGED_APPS_ENABLED","false");vi.stubEnv("MYCELLIOS_MEDIA_STUDIO_ENABLED","true");vi.stubEnv("MYCELLIOS_DEMO_VIDEO_ENABLED","true");
 expect((await setup().call("info",{expectedUserId:null})).status).toBe(200);
 vi.stubEnv("MYCELLIOS_DEMO_VIDEO_ENABLED","false");
 expect((await setup().call("info",{expectedUserId:null})).status).toBe(412);
});
it("pins the viewer before any credential lookup",async()=>{
 enable();const f=setup();
 for(const expectedUserId of [null,"bob"])expect((await f.call("quote",{expectedUserId,payload:recording})).status).toBe(403);
 expect((await f.call("quote",{owner:null})).status).toBe(401);
 expect(f.lookup).not.toHaveBeenCalled();expect(f.upstream).not.toHaveBeenCalled();
});
it("reads info without a viewer pin and returns the authenticated viewer",async()=>{
 enable();const f=setup(),response=await f.call("info",{expectedUserId:null});expect(response.status).toBe(200);
 expect(await response.json()).toEqual({json:{status:"ok",viewer:"alice"}});
 expect(f.upstream.mock.calls[0]?.[0]).toBe(productBrand.apiBaseUrl+"/managed/demo-video/info");expect(f.upstream.mock.calls[0]?.[1]?.method).toBe("GET");
});
it("sends the owned key and a service-shaped request on quote, never the caller's own request",async()=>{
 enable();const f=setup(),response=await f.call("quote",{payload:recording});expect(response.status).toBe(200);
 expect(await response.text()).not.toContain("private-fixture");
 const call=f.upstream.mock.calls[0]!;expect(call[0]).toBe(productBrand.apiBaseUrl+"/managed/demo-video/quote");
 expect((call[1]?.headers as Record<string,string>).authorization).toBe("Bearer private-fixture");
 expect(body(f)).toMatchObject({model:"mycellios/demo-video",url:"https://example.com/",formats:["9x16"],voice:true,maxBytes:10*1024*1024,
  screenplay:{title:"Example",voice:{enabled:true,lang:"en"},scenes:[{url:"/pricing",caption:"Plans"}]}});
});
it("passes the idempotency key to execute and requires one",async()=>{
 enable();const f=setup();
 expect((await f.call("execute",{payload:{input:recording,quoteToken:"signed"}})).status).toBe(400);expect(f.upstream).not.toHaveBeenCalled();
 expect((await f.call("execute",{payload:{input:recording,quoteToken:"signed"},key:KEY})).status).toBe(200);
 const call=f.upstream.mock.calls[0]!;expect((call[1]?.headers as Record<string,string>)["idempotency-key"]).toBe(KEY);
 expect(call[0]).toBe(productBrand.apiBaseUrl+"/managed/demo-video/execute");expect(body(f)).toMatchObject({quoteToken:"signed",request:{model:"mycellios/demo-video",url:"https://example.com/"}});
});
it.each([
 ["a local address",{...recording,url:"https://localhost/"}],["a private address",{...recording,url:"https://10.0.0.5/"}],["plain http",{...recording,url:"http://example.com/"}],
 ["credentials",{...recording,url:"https://user:pw@example.com/"}],["another site as a scene",{...recording,scenes:[{url:"//evil.example/"}]}],
 ["too many scenes",{...recording,scenes:Array.from({length:17},()=>({caption:"x"}))}],["no scenes",{...recording,scenes:[]}],["unknown fields",{...recording,storage:{a:1}}],
])("rejects %s before any credential lookup or request",async(_name,payload)=>{
 enable();const f=setup();expect((await f.call("quote",{payload})).status).toBe(400);expect((await f.call("execute",{payload:{input:payload,quoteToken:"t"},key:KEY})).status).toBe(400);
 expect(f.lookup).not.toHaveBeenCalled();expect(f.upstream).not.toHaveBeenCalled();
});
it("reports a refused quote as an answer, and any other failure as unavailable",async()=>{
 enable();const f=setup();f.upstream.mockResolvedValueOnce(Response.json({error:{code:"demo_video_too_long"}},{status:422}));
 expect(await (await f.call("quote",{payload:recording})).json()).toEqual({json:{status:"refused",code:"demo_video_too_long"}});
 f.upstream.mockResolvedValueOnce(new Response(null,{status:500}));expect((await f.call("quote",{payload:recording})).status).toBe(503);
});
it("turns an unknown purchase key into not_submitted on status only",async()=>{
 enable();const f=setup();f.upstream.mockResolvedValue(new Response(null,{status:404}));
 expect(await (await f.call("status",{payload:{idempotencyKey:KEY}})).json()).toEqual({json:{status:"not_submitted"}});
 expect((await f.call("content",{payload:{idempotencyKey:KEY}})).status).toBe(404);expect((await f.call("done",{payload:{idempotencyKey:KEY}})).status).toBe(404);
 expect((await f.call("status",{payload:{idempotencyKey:"bad key"}})).status).toBe(400);expect(f.upstream).toHaveBeenCalledTimes(3);
});
it("returns the MP4 as base64 within the size bound and refuses more",async()=>{
 enable();const f=setup(),mp4=(size:number)=>new Response(new Uint8Array(size),{headers:{"content-type":"video/mp4"}});
 f.upstream.mockResolvedValueOnce(mp4(10*1024*1024));
 const ok=await f.call("content",{payload:{idempotencyKey:KEY,format:"16x9"}});expect(ok.status).toBe(200);
 const json=await ok.json() as {json:{data:string;mediaType:string}};expect(json.json.mediaType).toBe("video/mp4");expect(Buffer.from(json.json.data,"base64").length).toBe(10*1024*1024);
 expect(body(f)).toEqual({idempotencyKey:KEY,format:"16x9"});
 f.upstream.mockResolvedValueOnce(mp4(12*1024*1024));expect((await f.call("content",{payload:{idempotencyKey:KEY}})).status).toBeGreaterThanOrEqual(500);
 f.upstream.mockResolvedValueOnce(new Response("nope",{headers:{"content-type":"text/html"}}));expect((await f.call("content",{payload:{idempotencyKey:KEY}})).status).toBe(503);
});
it("tells the service the file is held only on done",async()=>{
 enable();const f=setup();f.upstream.mockResolvedValue(Response.json({status:"done"}));
 expect((await f.call("done",{payload:{idempotencyKey:KEY}})).status).toBe(200);expect(String(f.upstream.mock.calls[0]?.[0])).toBe(productBrand.apiBaseUrl+"/managed/demo-video/done");
});
