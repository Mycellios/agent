import { createHmac, randomUUID } from "node:crypto";
import { productBrand } from "@mycellios/contracts";

export const HOSTED_QWEN_MINUTES = 30;
export const LEGACY_QWEN_MINUTES = 15;

/** Only Agent signs the relay's final cost. No wallet input comes from the browser. */
export async function reserveVoiceWallet(secret: string, token: string, transport = fetch, route: boolean | "omni" = false) {
  const omni = route === "omni";
  const path = omni ? "omni" : route ? "lens" : "voice";
  const id = randomUUID();
  let maxMinutes = LEGACY_QWEN_MINUTES;
  async function submit(usd?: string) {
    const body = JSON.stringify({ id, time: Date.now(), usd });
    const authorization = "Bearer " + token;
    const signature = createHmac("sha256", secret).update((route ? path + "-v1\n" : "") + authorization + "\n" + body).digest("hex");
    const response = await transport(productBrand.apiBaseUrl + "/managed/" + path, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(6000), body,
      headers: { authorization, "content-type": "application/json", "x-voice-signature": signature },
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 402) return null;
      throw new Error("Voice wallet unavailable");
    }
    const { micros, maxMinutes: minutes } = await response.json() as { micros: number; maxMinutes?: number };
    if (usd === undefined && route !== true && typeof minutes === "number" &&
        Number.isInteger(minutes) && minutes > 0 && minutes <= HOSTED_QWEN_MINUTES) maxMinutes = minutes;
    if (!Number.isSafeInteger(micros) || micros < 0 || micros > (omni ? 200000 : 100000)) throw new Error("Invalid voice receipt");
    return micros;
  }
  const micros = await submit();
  if (!micros || (route && micros > (omni ? 192307 : 96153))) return null;
  const limit = micros / 1e6;
  return { id, limit, maxMinutes, async settle(cost: number | undefined) {
    if (cost === undefined) throw new Error("Voice cost missing");
    if (!Number.isFinite(cost) || cost < 0) throw new Error("Invalid voice cost");
    // A cumulative provider total can have more than the coordinator's 18
    // fractional digits. Keep ordinary decimal strings exact (including the cap).
    const amount = Math.min(limit, cost);
    const raw = String(amount);
    const usd = /^0(?:\.\d{1,18})?$/.test(raw) ? raw : Math.max(1e-18, amount).toFixed(18);
    // Settlement is idempotent. Never retry opening a paid session.
    const charged = await submit(usd).catch(() => submit(usd));
    if (charged === null || charged > (route ? Math.ceil(micros*104/100) : micros)) throw new Error("Voice settlement pending");
  } };
}
