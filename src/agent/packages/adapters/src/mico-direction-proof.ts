import { createPrivateKey, randomUUID, sign } from "node:crypto";
import { readFileSync } from "node:fs";

const tools = new Set(["jarvis_direction_read", "jarvis_tasks_create", "jarvis_tasks_transition"]);

// Only the trusted worker config selects the endpoint, connector and signing key.
// Neither the model's arguments nor a shared session can supply the acting bot.
export function directionProof(
  server: { id: string; endpoint?: string | null },
  context: { userId: string; botId?: string | null },
  name: string,
  args: unknown,
) {
  if (!tools.has(name) || server.id !== process.env.MYCELLIOS_DIRECTION_SERVER_ID) return;
  try {
    if (!process.env.MYCELLIOS_DIRECTION_CONFIG_FILE) throw Error();
    const config = JSON.parse(readFileSync(process.env.MYCELLIOS_DIRECTION_CONFIG_FILE, "utf8"));
    if (server.id !== config.server || context.userId !== config.user) throw Error();
    if (!context.botId || !server.endpoint || server.endpoint !== config.endpoint ||
        new URL(server.endpoint).protocol !== "https:" || !config.connection) throw Error();
    const key = createPrivateKey(config.privateKey);
    if (key.asymmetricKeyType !== "ed25519") throw Error();
    const at = Date.now();
    const nonce = randomUUID();
    const payload = ["mycellios.direction.v1", config.connection, server.id, context.userId,
      context.botId, at, nonce, name, args ?? {}];
    return {
      mico: context.botId, at, nonce,
      signature: sign(null, Buffer.from(JSON.stringify(payload)), key).toString("base64url"),
    };
  } catch {
    throw new Error("Direction identity unavailable");
  }
}
