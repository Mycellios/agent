import { captchaPayload } from "./browser-turnstile.mjs";

export async function sendEmailCode(
  config: { url: string; anonKey: string; turnstileSiteKey?: string },
  email: string,
  captchaToken: string,
): Promise<Response> {
  return fetch(new URL("/auth/v1/otp", config.url), {
    method: "POST",
    headers: { apikey: config.anonKey, "content-type": "application/json" },
    body: JSON.stringify({
      email,
      create_user: true,
      ...captchaPayload(config.turnstileSiteKey, captchaToken),
    }),
    signal: AbortSignal.timeout(20_000),
  });
}
