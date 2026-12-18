import { reserveVoiceWallet } from "./voice-wallet.js";
import { getLogger } from "@mycellios/logging";
import { startLensIndicator } from "./lens-indicator.js";
import { fileDrop } from "./dive-files.js";
import { focusLens, watchLensOpen, watchLensStop } from "./dive-stop.js";
import { renderInstruction } from "./dive-speech.js";
import { observeDesktop } from "./dive-observe.js";
import { diveAttempts } from "./dive-trials.js";
import { controlDesktop } from "./dive-desktop.js";
import { upgradeWebSocket } from "@hono/node-server";
import { DiveSession, openDive } from "@mycellios/adapters";
import type { Actor } from "@mycellios/contracts";
import { runAsTenant } from "@mycellios/db";
import type { Hono } from "hono";
import { liveUpgradeRefusal, withQuerySpace, type LiveTranscriptionRouteDeps } from "./voice-live-transcription.js";

export function mountDive(app: Hono, deps: Pick<LiveTranscriptionRouteDeps, "prisma" | "trustedOrigin">,
  authenticate: (request: Request) => Promise<Actor | null>, env = process.env, previewDir?: string,
  hosted?: { key:string; walletSecret:string; accountToken:(headers:Headers,userId:string)=>Promise<string|null|undefined> }) {
  if (hosted && previewDir) throw new Error("Lens modes are mutually exclusive");
  const paid = new Map<string,()=>void>();
  const local = !!previewDir && ["darwin","win32"].includes(process.platform);
  const key = hosted?.key ?? env.MYCELLIOS_DIVE_API_KEY?.trim();
  const owner = env.MYCELLIOS_DIVE_USER_ID?.trim();
  let current: DiveSession | undefined;
  let shortcut: (()=>void) | undefined;
  let stopped = false;
  const attempts = diveAttempts(previewDir);
  const enabled = () => Boolean(key && (hosted || owner) && !stopped);
  app.get("/api/dive/status", async c => {
    c.header("Cache-Control", "private, no-store");
    if (hosted) {
      const actor=enabled() && await authenticate(withQuerySpace(c.req.raw));
      return c.json(actor ? {enabled:true,credits:true,limited:paid.has(actor.userId)} : {enabled:false});
    }
    const allowed = enabled() && (await authenticate(withQuerySpace(c.req.raw)))?.userId === owner;
    if (!allowed) return c.json({ enabled: false });
    const limited = current || !attempts.available();
    return c.json({ enabled: true, ...(local ? { control: true } : {}), ...(limited ? { limited: true } : {}) });
  });
  app.get("/api/dive/live", async c => {
    if (!key || !enabled()) return c.notFound();
    const refused = liveUpgradeRefusal(c.req.raw, deps.trustedOrigin);
    if (refused) return c.json({ error: refused.error }, refused.status as 400);
    const actor = await authenticate(withQuerySpace(c.req.raw));
    if (!actor || (!hosted && actor.userId !== owner)) return c.notFound();
    if (hosted && (c.req.query("billing")!=="credits-v1" ||
      ["control","files","shortcut","input"].some(k=>c.req.query(k)!==undefined))) return c.notFound();
    const bot = await runAsTenant(actor, () => deps.prisma.bot.findFirst({
      where: { id: c.req.query("bot")!, userId: actor.userId, spaceId: actor.spaceId, archivedAt: null },
      select: { name: true },
    }));
    if (!bot) return c.notFound();
    if (c.req.query("shortcut") === "1") {
      if (!local) return c.notFound();
      let dispose: (()=>void) | undefined;
      let focusUntil = 0;
      return upgradeWebSocket(c, {
        onOpen: (_, ws) => {
          if (shortcut || !enabled()) return ws.close(4001);
          const unwatch = watchLensOpen(() => {
            focusUntil = Date.now()+2000;
            ws.send("open");
          }, () => ws.close(4003));
          shortcut = dispose = () => {
            if (shortcut !== dispose) return;
            shortcut = undefined;
            unwatch();
            ws.close();
          };
        },
        onMessage: ({data}) => {
          if (data === "focus" && focusUntil > Date.now() && shortcut === dispose) {
            focusUntil = 0;
            focusLens();
          }
        },
        onClose: () => dispose?.(), onError: () => dispose?.(),
      }, {onError:()=>dispose?.()});
    }
    let session: DiveSession | undefined;
    let indicator: ReturnType<typeof startLensIndicator>;
    let unwatch: (() => void) | undefined;
    let clear: (()=>void) | undefined;
    const remove = () => { clear?.(); };
    let gone=false;
    let wallet:Awaited<ReturnType<typeof reserveVoiceWallet>>=null;
    const finish=(cost:number)=>{
      if (paid.get(actor.userId)===end) paid.delete(actor.userId);
      const held=wallet;
      wallet=null;
      if (held) void held.settle(cost/1e8).catch(()=>getLogger().error("Lens settlement pending",{callId:held.id}));
    };
    const end = () => { gone=true; session?.close(); };
    return upgradeWebSocket(c, {
      onOpen: async (_, ws) => {
        if (!enabled() || (hosted ? paid.has(actor.userId) : current || !attempts.reserve())) return ws.close(4001);
        try {
          if (hosted) {
            paid.set(actor.userId,end);
            const token=await hosted.accountToken(c.req.raw.headers,actor.userId);
            if (gone || !token) { finish(0); return ws.close(4002); }
            wallet=await reserveVoiceWallet(hosted.walletSecret,token,fetch,true);
            if (gone || stopped || !wallet) { finish(0); return ws.close(4002); }
          }
          const sequence = local && c.req.query("control") === "workspace";
          const hybrid = local && c.req.query("input") === "hybrid";
          const peer = {
            send(data:string|ArrayBuffer) {
              if (sequence && hybrid && data==="ready") indicator=startLensIndicator();
              if (data==="control:off") { indicator?.stop(); indicator=undefined; }
              indicator?.send(data);
              if (wallet && typeof data==="string" && data.startsWith("cost:")) {
                const cost=Math.min(Math.round(wallet.limit*1e8),Number(data.slice(5)));
                return ws.send("cost:" + Math.ceil(cost*104/10000)*100);
              }
              ws.send(data);
            },
            close(code?:number) {
              if (code===4001) { indicator?.limit(); indicator=undefined; }
              ws.close(code);
            },
          };
          session = new DiveSession(openDive(key), peer, bot.name, cost => {
            if (hosted) return finish(cost);
            indicator?.stop(); indicator=undefined; remove(); unwatch?.(); current = undefined;
          },
            sequence ? (request, signal) => {
              remove();
              if (request.action === "file_drop") {
                return c.req.query("files")==="selected" ? fileDrop(request.file,request.folder,signal) : Promise.resolve("denied" as const);
              }
              if (request.action !== "point" || !request.pin)
                return controlDesktop(request,signal,c.req.query("speed"));
              let own: (()=>void) | undefined;
              return controlDesktop(request,signal,c.req.query("speed"), next => {
                if (!next && own !== clear) return;
                own = clear = next;
                if (current === session && ws.readyState === 1) ws.send(next ? "note:on" : "note:off");
              });
            } : undefined, sequence ? observeDesktop : undefined,
            local && ["hybrid","direct","text"].includes(c.req.query("input") ?? "") ? renderInstruction : undefined,
            hybrid || (local && c.req.query("input") === "direct"), hybrid, env.MYCELLIOS_LENS_VIDEO_DETAIL !== "full",
            wallet ? Math.round(wallet.limit*1e8) : undefined);
          if (!hosted) current = session;
          if (sequence) unwatch = watchLensStop(() => {
            remove();
            session?.receive("task:stop");
            session?.receive("control:off");
          });
        } catch { if(hosted) finish(0); ws.close(4003); }
      },
      onMessage: ({ data }) => {
        if (typeof data === "string" || data instanceof ArrayBuffer) indicator?.receive(data);
        if (data === "control:off" || data === "task:stop" || data === "note:clear") {
          remove();
          if (data === "control:off") unwatch?.();
          if (data === "note:clear") return;
        }
        if (typeof data === "string" || data instanceof ArrayBuffer) session?.receive(data);
      },
      onClose: end,
      onError: end,
    }, { onError: end });
  });
  return { closeAll() { stopped = true; shortcut?.(); current?.close(); for(const close of paid.values()) close(); } };
}
