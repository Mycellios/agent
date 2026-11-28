import type { MessagingSurface } from "@mycellios/adapter-kit";
import type { Hono } from "hono";

export const MESSAGING_WEBHOOK_BASE_PATH = "/api/v1/messaging/webhook";

/**
 * Per-provider inbound webhooks. Verification (Slack HMAC, WhatsApp
 * signatures + GET challenge, Telegram secret header, sendblue shared
 * secret, Discord Ed25519 per installation) happens inside the surface's platform adapters; replay safety
 * comes from per-message client nonces downstream. Mounted only when the
 * messaging surface is enabled.
 */
export function mountMessagingWebhookRoutes(app: Hono, deps: { messaging: MessagingSurface }) {
  // Installation-addressed webhooks (a person's own Discord bot): the URL names the
  // installation and that installation's key verifies the request.
  app.post(`${MESSAGING_WEBHOOK_BASE_PATH}/:provider/:installation`, async (c) => {
    const response = deps.messaging.handleWebhook(
      `${c.req.param("provider")}~${c.req.param("installation")}`,
      c.req.raw,
    );
    if (!response) return c.json({ error: "Unknown provider" }, 404);
    return response;
  });
  app.all(`${MESSAGING_WEBHOOK_BASE_PATH}/:provider`, async (c) => {
    const response = deps.messaging.handleWebhook(c.req.param("provider"), c.req.raw);
    if (!response) return c.json({ error: "Unknown provider" }, 404);
    return response;
  });
  // The pre-multi-platform sendblue path; already-configured dashboards
  // keep delivering without an update.
  app.post("/api/v1/phone/webhook", async (c) => {
    const response = deps.messaging.handleWebhook("sendblue", c.req.raw);
    if (!response) return c.json({ error: "Unknown provider" }, 404);
    return response;
  });
}
