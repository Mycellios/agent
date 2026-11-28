import { generateKeyPairSync, sign } from "node:crypto";

/** A throwaway Ed25519 application key, signing like Discord does. Tests only. */
export function discordTestKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const jwk = publicKey.export({ format: "jwk" }) as { x: string };
  const publicKeyHex = Buffer.from(jwk.x, "base64url").toString("hex");
  return {
    publicKeyHex,
    signedRequest(
      body: string | Buffer,
      options: { url?: string; timestamp?: number; tamper?: boolean } = {},
    ): Request {
      const timestamp = String(options.timestamp ?? Math.floor(Date.now() / 1000));
      const raw = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
      const signature = sign(null, Buffer.concat([Buffer.from(timestamp), raw]), privateKey);
      const sent = options.tamper ? Buffer.concat([raw, Buffer.from(" ")]) : raw;
      return new Request(options.url ?? "https://api.example.test/discord", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-signature-ed25519": signature.toString("hex"),
          "x-signature-timestamp": timestamp,
        },
        body: new Uint8Array(sent),
      });
    },
  };
}

export const TEST_APPLICATION_ID = "123456789012345678";

/** A `/ask` interaction from a bot DM, shaped like Discord's payload. */
export function askInteraction(
  overrides: Record<string, unknown> = {},
  text = "What is on my calendar?",
): string {
  return JSON.stringify({
    id: "987654321098765432",
    application_id: TEST_APPLICATION_ID,
    type: 2,
    context: 1,
    channel_id: "555555555555555555",
    user: { id: "444444444444444444", username: "ana", global_name: "Ana" },
    token: "interaction-token",
    data: { name: "ask", options: [{ name: "message", type: 3, value: text }] },
    ...overrides,
  });
}
