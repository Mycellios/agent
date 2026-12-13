import { describe, expect, it } from "vitest";
import { WhatsAppAgentEmulator } from "../whatsapp-agent-emulator.js";
import {
  isWhatsAppAgentApiKey,
  WHATSAPP_AGENT_LIMIT,
  WhatsAppAgentCredentialError,
  WhatsAppAgentInstallProvider,
  whatsappAgentWorkspaceId,
} from "./install-provider.js";
import { parseWhatsAppAgentCredential } from "./surface.js";

function setup() {
  const emulator = new WhatsAppAgentEmulator();
  const provider = new WhatsAppAgentInstallProvider(emulator.fetch);
  const verify = (token = emulator.apiKey, workspaceId = whatsappAgentWorkspaceId(token)) =>
    provider.verifyCredential({ workspaceId, token });
  return { emulator, provider, verify };
}
const reason = async (promise: Promise<unknown>) =>
  ((await promise.catch((error: unknown) => error)) as Error).message;

describe("WhatsAppAgentInstallProvider", () => {
  it("is a dedicated, webhook-free provider limited to five agents", () => {
    const { provider } = setup();
    expect(provider.provider).toBe("whatsapp-agent");
    expect(provider.dedicatedBot).toBe(true);
    expect(provider.installationWebhooks.reject().status).toBe(404);
    expect(WHATSAPP_AGENT_LIMIT).toBe(5);
  });

  it("derives a stable workspace id from the key", () => {
    const id = whatsappAgentWorkspaceId("a".repeat(20));
    expect(id).toMatch(/^wa-[0-9a-f]{24}$/);
    expect(whatsappAgentWorkspaceId(`  ${"a".repeat(20)}\n`)).toBe(id);
    expect(whatsappAgentWorkspaceId("b".repeat(20))).not.toBe(id);
  });

  it("checks the key shape", () => {
    expect(isWhatsAppAgentApiKey("a".repeat(16))).toBe(true);
    expect(isWhatsAppAgentApiKey(" a".repeat(1) + "b".repeat(15))).toBe(true);
    expect(isWhatsAppAgentApiKey("short")).toBe(false);
    expect(isWhatsAppAgentApiKey("has space in it 1234567")).toBe(false);
    expect(isWhatsAppAgentApiKey("é".repeat(20))).toBe(false);
    expect(isWhatsAppAgentApiKey("a".repeat(2049))).toBe(false);
  });

  it("verifies with one probe and returns the sealed key and the queue head", async () => {
    const { emulator, verify } = setup();
    emulator.receive({ text: "old message" });
    emulator.receive({ text: "newer message" });
    const grant = await verify();
    expect(grant.workspaceId).toBe(whatsappAgentWorkspaceId(emulator.apiKey));
    expect(grant.workspaceName).toBe("WhatsApp agent");
    expect(parseWhatsAppAgentCredential(grant.credential)).toEqual({ apiKey: emulator.apiKey });
    expect(emulator.polls).toEqual([{ offset: null, timeout: 0 }]);
    // The probe saves where "now" is, so the backlog is never answered.
    expect(grant.cursor).toBe(String(emulator.head));
  });

  it("marks an empty queue with the head cursor, never with no cursor", async () => {
    const { verify } = setup();
    expect((await verify()).cursor).toBe("head");
  });

  it("trims the pasted key", async () => {
    const { emulator, provider } = setup();
    const grant = await provider.verifyCredential({
      workspaceId: whatsappAgentWorkspaceId(emulator.apiKey),
      token: `  ${emulator.apiKey}\n`,
    });
    expect(parseWhatsAppAgentCredential(grant.credential).apiKey).toBe(emulator.apiKey);
  });

  it("refuses a malformed key or a mismatched workspace id before calling WhatsApp", async () => {
    const { emulator, verify } = setup();
    expect(await reason(verify("short"))).toContain("API key");
    expect(await reason(verify(emulator.apiKey, "wa-someoneelse"))).toContain("API key");
    expect(emulator.requests).toHaveLength(0);
  });

  it("explains what the owner can fix, never the key", async () => {
    const { emulator, verify } = setup();
    emulator.failNext("updates", { status: 401, code: 190 });
    const refused = await reason(verify());
    expect(refused).toBe("WhatsApp did not accept this API key");
    emulator.failNext("updates", { status: 409, code: 1_752_041 });
    expect(await reason(verify())).toContain("Another app is already reading");
    emulator.failNext("updates", { status: 429 });
    expect(await reason(verify())).toContain("limiting requests");
    emulator.failNext("updates", { status: 500 });
    const other = verify();
    await expect(other).rejects.toBeInstanceOf(WhatsAppAgentCredentialError);
    expect(await reason(other)).not.toContain(emulator.apiKey);
  });

  it("builds a sending surface for a sealed credential", () => {
    const { provider } = setup();
    const surface = provider.surface(JSON.stringify({ v: 1, apiKey: "k".repeat(20) }));
    expect(surface.platforms()[0]?.provider).toBe("whatsapp-agent");
  });
});
