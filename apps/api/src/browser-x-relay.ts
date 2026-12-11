import { getLogger } from "@mycellios/logging";
import { BROWSER_EXTENSION_ORIGINS } from "@mycellios/contracts/content-security-policy";
import type { Actor } from "@mycellios/contracts";
import type { Hono } from "hono";
import {
  BROWSER_X_MAX_BYTES,
  type BrowserXStatus,
  composeXMessage,
  parseBrowserXSend,
} from "../../../../contracts/browser-x.js";
import { readBoundedBody } from "./http-body.js";

const EXTENSION_ORIGINS = new Set<string>(BROWSER_EXTENSION_ORIGINS);

/** A failed hand-over. `reached` tells the extension the conversation may already exist. */
export class BrowserXReceiveError extends Error {
  constructor(
    readonly code: string,
    readonly reached: boolean,
  ) {
    super(code);
  }
}

const HINTS = {
  "signed-out": "Sign in to Mycellios in this browser.",
  "no-x-agent": "Add the X Mico from Integrations → X.",
  "no-model": "Choose a model for your X Mico in Mycellios.",
  "server-failed": "Mycellios could not check your X Mico. Try again in a moment.",
} as const;
const blocked = (reason: keyof typeof HINTS): BrowserXStatus => ({ ready: false, reason, hint: HINTS[reason] });

export interface BrowserXRelayDeps {
  enabled: boolean;
  authenticate(request: Request): Promise<{ actor: Actor; sessionId: string } | null>;
  /**
   * The caller's own X Mico (the oldest active one made from the template, in the Space their session
   * resolves to), or null when they have none. `needsModel` is true while a message to it would be
   * refused for lack of a model.
   */
  findXAgent(actor: Actor): Promise<{ id: string; needsModel: boolean } | null>;
  /** Starts one conversation with the Mico, once per client message id. */
  receive(
    actor: Actor,
    input: { botId: string; clientMessageId: string; text: string },
  ): Promise<{ duplicate: boolean }>;
}

/**
 * X replies through the browser extension (specs/composio-x-extension-parity, phase 2). Fixed routes for
 * the official extension's service worker, authenticated by the browser's own first-party session: only the
 * exact extension origins with the extension header are accepted and no CORS grant is sent, so a page on
 * the site or another extension cannot post as the person. The server never calls X; it receives what the
 * extension read and hands it to the person's X Mico.
 */
export function mountBrowserXRelay(app: Hono, deps: BrowserXRelayDeps) {
  const log = (reason: string) => getLogger().warn("browser_x.request_rejected", { "browser_x.reason": reason });
  const extensionOnly = (request: Request) =>
    EXTENSION_ORIGINS.has(request.headers.get("origin") ?? "") && request.headers.get("x-mycellios-extension") === "1";

  // A POST, not a GET: Chrome sends no Origin header on a GET from an extension (measured in Chromium), so
  // only a POST can be held to the exact extension origins. The body is empty and only bounded.
  app.post("/api/browser-x/status", async (c) => {
    c.header("cache-control", "no-store");
    if (!deps.enabled) return c.json({ error: "Unavailable" }, 404);
    if (!extensionOnly(c.req.raw)) return c.json({ error: "Extension required" }, 403);
    const session = await deps.authenticate(c.req.raw);
    if (!session) return c.json(blocked("signed-out"), 401);
    if ((await readBoundedBody(c.req.raw, 1024)) === null) return c.json({ error: "Too large" }, 413);
    try {
      const agent = await deps.findXAgent(session.actor);
      if (!agent) return c.json(blocked("no-x-agent"));
      return c.json(agent.needsModel ? blocked("no-model") : ({ ready: true } satisfies BrowserXStatus));
    } catch {
      log("status_failed");
      return c.json(blocked("server-failed"), 503);
    }
  });

  app.post("/api/browser-x/send", async (c) => {
    c.header("cache-control", "no-store");
    if (!deps.enabled) return c.json({ error: "Unavailable" }, 404);
    if (!extensionOnly(c.req.raw)) return c.json({ error: "Extension required" }, 403);
    const session = await deps.authenticate(c.req.raw);
    if (!session) return c.json({ ok: false, error: "signed_out", reached: false }, 401);
    const body = await readBoundedBody(c.req.raw, BROWSER_X_MAX_BYTES);
    if (body === null) return c.json({ ok: false, error: "too_large", reached: false }, 413);
    let input: ReturnType<typeof parseBrowserXSend>;
    try {
      input = parseBrowserXSend(JSON.parse(body));
    } catch {
      return c.json({ ok: false, error: "invalid_request", reached: false }, 400);
    }
    try {
      const agent = await deps.findXAgent(session.actor);
      if (!agent) return c.json({ ok: false, error: "no_x_agent", reached: false }, 409);
      if (agent.needsModel) return c.json({ ok: false, error: "model_required", reached: false }, 409);
      const { duplicate } = await deps.receive(session.actor, {
        botId: agent.id,
        clientMessageId: input.clientMessageId,
        text: composeXMessage(input.payload),
      });
      return c.json({ ok: true, ...(duplicate ? { duplicate: true } : {}) });
    } catch (error) {
      // Codes only: never the post, its author or the person's text.
      const code = error instanceof BrowserXReceiveError ? error.code : "failed";
      log(code);
      return c.json({ ok: false, error: code, reached: error instanceof BrowserXReceiveError && error.reached }, 502);
    }
  });
}
