import { watchLensStop } from "./dive-stop.js";
import { renderInstruction } from "./dive-speech.js";
import { observeDesktop } from "./dive-observe.js";
import { hasDiveTrial, reserveDiveTrial, trialLimit } from "./dive-trials.js";
import { controlDesktop } from "./dive-desktop.js";
import { upgradeWebSocket } from "@hono/node-server";
import { DiveSession, openDive } from "@mycellios/adapters";
import type { Actor } from "@mycellios/contracts";
import { runAsTenant } from "@mycellios/db";
import type { Hono } from "hono";
import { liveUpgradeRefusal, withQuerySpace, type LiveTranscriptionRouteDeps } from "./voice-live-transcription.js";

export function mountDive(app: Hono, deps: Pick<LiveTranscriptionRouteDeps, "prisma" | "trustedOrigin">,
  authenticate: (request: Request) => Promise<Actor | null>, env = process.env, previewDir?: string) {
  const local = !!previewDir && ["darwin","win32"].includes(process.platform);
  const key = env.MYCELLIOS_DIVE_API_KEY?.trim();
  const owner = env.MYCELLIOS_DIVE_USER_ID?.trim();
  let current: DiveSession | undefined;
  let stopped = false;
  let trials = 0;
  const enabled = () => Boolean(key && owner && !stopped);
  app.get("/api/dive/status", async c => {
    c.header("Cache-Control", "private, no-store");
    const allowed = enabled() && (await authenticate(withQuerySpace(c.req.raw)))?.userId === owner;
    if (!allowed) return c.json({ enabled: false });
    const limited = current || trials >= trialLimit || (previewDir && !hasDiveTrial(previewDir));
    return c.json({ enabled: true, ...(local ? { control: true } : {}), ...(limited ? { limited: true } : {}) });
  });
  app.get("/api/dive/live", async c => {
    if (!key || !enabled()) return c.notFound();
    const refused = liveUpgradeRefusal(c.req.raw, deps.trustedOrigin);
    if (refused) return c.json({ error: refused.error }, refused.status as 400);
    const actor = await authenticate(withQuerySpace(c.req.raw));
    if (!actor || actor.userId !== owner) return c.notFound();
    const bot = await runAsTenant(actor, () => deps.prisma.bot.findFirst({
      where: { id: c.req.query("bot")!, userId: actor.userId, spaceId: actor.spaceId, archivedAt: null },
      select: { name: true },
    }));
    if (!bot) return c.notFound();
    let session: DiveSession | undefined;
    let unwatch: (() => void) | undefined;
    const end = () => session?.close();
    return upgradeWebSocket(c, {
      onOpen: (_, ws) => {
        if (!enabled() || trials >= trialLimit || current || (previewDir && !reserveDiveTrial(previewDir))) return ws.close(4001);
        trials++;
        try {
          const sequence = local && c.req.query("control") === "guided";
          session = new DiveSession(openDive(key), ws, bot.name, () => { unwatch?.(); current = undefined; },
            sequence ? (request, signal) => controlDesktop(request, signal, c.req.query("speed")) : undefined, sequence ? observeDesktop : undefined,
            local && c.req.query("input") === "text" ? renderInstruction : undefined,
            local && c.req.query("input") === "direct");
          current = session;
          if (sequence) unwatch = watchLensStop(() => {
            session?.receive("task:stop");
            session?.receive("control:off");
          });
        } catch { ws.close(4003); }
      },
      onMessage: ({ data }) => {
        if (data === "control:off") unwatch?.();
        if (typeof data === "string" || data instanceof ArrayBuffer) session?.receive(data);
      },
      onClose: end,
      onError: end,
    }, { onError: end });
  });
  return { closeAll() { stopped = true; current?.close(); } };
}
