import {isIP} from "node:net";
import {z} from "zod";

/** Mico demo videos: a public website recorded by the external render service, billed in Credits. */
export const DEMO_VIDEO_MODEL_ID="mycellios/demo-video";
export const DEMO_VIDEO_FORMATS=["16x9","9x16","1x1"] as const;
export type DemoVideoFormat=(typeof DEMO_VIDEO_FORMATS)[number];
/** The render service never produces a longer video, so no quote may assume more. */
export const DEMO_VIDEO_MAX_SECONDS=180;
/** Mirrors the chat attachment limit (`ATTACHMENT_MAX_BYTES` in the Agent contracts). */
export const DEMO_VIDEO_MAX_OUTPUT_BYTES=10*1024*1024;
export const DEMO_VIDEO_MIN_OUTPUT_BYTES=1024*1024;

const text=(max:number)=>z.string().max(max);
const selector=z.string().min(1).max(500);
const ms=(max:number)=>z.number().finite().nonnegative().max(max);
const coord=z.number().finite().min(-10000).max(10000);
const target=z.union([selector,z.object({x:coord,y:coord}).strict()]);
const timing={ms:ms(15000).positive().optional(),after:ms(15000).optional(),focus:target.optional()};
const action=z.union([
 z.object({click:selector,...timing}).strict(),
 z.object({hover:selector,...timing}).strict(),
 z.object({move:target,...timing}).strict(),
 z.object({scroll:z.union([coord,selector]),...timing}).strict(),
 z.object({type:z.object({selector,text:text(2000),submit:z.boolean().optional(),replace:z.boolean().optional()}).strict(),...timing}).strict(),
 z.object({press:z.string().min(1).max(40),selector:selector.optional(),...timing}).strict(),
 z.object({wait:ms(15000)}).strict(),
]);
const scene=z.object({
 /** A page of the recorded site: a path on the same origin, never another site. */
 url:text(500).regex(/^\/(?!\/)[^\s\\]*$/,"a path on the same site, starting with a single /").optional(),
 caption:text(300).optional(),
 voiceover:text(600).min(1).optional(),
 actions:z.array(action).max(24).optional(),
 focus:selector.optional(),
 motion:z.boolean().optional(),
 zoom:z.number().min(1).max(4).optional(),
 durationMs:ms(30000).positive().optional(),
}).strict();
const voice=z.object({
 enabled:z.boolean(),lang:z.literal("en"),
 pronounce:z.record(z.string().min(1).max(60),z.string().min(1).max(120)).refine(v=>Object.keys(v).length<=64).optional(),
}).strict();

/**
 * The subset of the render service's screenplay Micos may use. No `storage` and no third-party
 * loading: the coordinator, not the model, decides what the recorder may ask for.
 */
export const DemoVideoScreenplaySchema=z.object({
 title:z.string().min(1).max(120),
 subtitle:text(200).optional(),
 tagline:text(200).optional(),
 voice:voice.optional(),
 introMs:ms(10000).optional(),
 outroMs:ms(10000).optional(),
 scenes:z.array(scene).min(1).max(16),
}).strict();
export type DemoVideoScreenplay=z.infer<typeof DemoVideoScreenplaySchema>;

const PRIVATE_IPV4:ReadonlyArray<readonly [number,number]>=[
 [0x00000000,8],[0x0a000000,8],[0x64400000,10],[0x7f000000,8],[0xa9fe0000,16],[0xac100000,12],[0xc0000000,24],
 [0xc0000200,24],[0xc0586300,24],[0xc0a80000,16],[0xc6120000,15],[0xc6336400,24],[0xcb007100,24],[0xe0000000,4],[0xf0000000,4],
];
/**
 * A host a recorder may be pointed at: never localhost, an internal name, or an IP literal that is not
 * public. The render service checks again after DNS; this keeps an obvious request off the wire.
 */
export function isPublicSiteHost(hostname:string):boolean {
 const host=hostname.toLowerCase().replace(/^\[|\]$/g,"").replace(/\.$/,"");
 if(!host||host==="localhost"||host.endsWith(".localhost")||host.endsWith(".local")||host.endsWith(".internal"))return false;
 const kind=isIP(host);
 if(kind===4){
  const [a,b,c,d]=host.split(".").map(Number) as [number,number,number,number];
  const value=((a<<24)|(b<<16)|(c<<8)|d)>>>0;
  return !PRIVATE_IPV4.some(([base,bits])=>(value>>>(32-bits))===(base>>>(32-bits)));
 }
 if(kind===6){
  // Global unicast is 2000::/3; documentation (2001:db8::/32) and the IETF block (2001::/23) are not public.
  const [first=0,second=0]=host.split(":").map(part=>parseInt(part||"0",16));
  if(first<0x2000||first>0x3fff||first===0x2002)return false;
  if(first===0x2001&&(second<0x200||second===0xdb8))return false;
  if(first===0x3fff&&second<0x1000)return false;
  return true;
 }
 return true;
}

/** An https site on its default port, without credentials, that is not a private or local address. */
const publicUrl=z.string().max(2000).refine(value=>{
 try{
  const url=new URL(value);
  // The default port is dropped by the parser, so any port left is an explicit non-default one.
  return url.protocol==="https:"&&!url.username&&!url.password&&!url.hash&&url.port===""&&isPublicSiteHost(url.hostname);
 }catch{return false;}
},"demo_video_url_invalid");

export const ManagedDemoVideoRequestSchema=z.object({
 model:z.literal(DEMO_VIDEO_MODEL_ID),
 url:publicUrl,
 screenplay:DemoVideoScreenplaySchema,
 formats:z.array(z.enum(DEMO_VIDEO_FORMATS)).min(1).max(DEMO_VIDEO_FORMATS.length)
  .refine(list=>new Set(list).size===list.length,"demo_video_formats_duplicated"),
 voice:z.boolean(),
 /** Per-file size ceiling the recorder encodes to, so the MP4 fits a chat attachment. */
 maxBytes:z.number().int().min(DEMO_VIDEO_MIN_OUTPUT_BYTES).max(DEMO_VIDEO_MAX_OUTPUT_BYTES),
}).strict();
export type ManagedDemoVideoRequest=z.infer<typeof ManagedDemoVideoRequestSchema>;

/** Saved before the paid submission so a lost response can be recovered with the same key. */
export interface ManagedDemoVideoJob {
 /** Render-service job id; empty until the service accepted the submission. */
 id:string;
 /** The purchase key sent as Idempotency-Key. */
 key:string;
 tenant:string;
 formats:DemoVideoFormat[];
 maxBytes:number;
 /** The quoted maximum; a settlement never exceeds it. */
 maximumUsd:string;
 /** The exact body of the one submission, replayed only under the same Idempotency-Key. */
 body:Record<string,unknown>;
}
