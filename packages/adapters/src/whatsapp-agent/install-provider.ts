import type { MessagingInstallGrant, MessagingInstallProvider } from "@mycellios/adapter-kit";
import { credentialDigest } from "../credential-digest.js";
import { WHATSAPP_AGENT_HEAD_CURSOR, WhatsAppAgentApi, WhatsAppAgentApiError } from "./api.js";
import {
  serializeWhatsAppAgentCredential,
  WHATSAPP_AGENT_CAPABILITIES,
  WHATSAPP_AGENT_PROVIDER,
  WhatsAppAgentSurface,
  whatsappAgentRejection,
} from "./surface.js";

/** WhatsApp lets one account create this many agents. */
export const WHATSAPP_AGENT_LIMIT = 5;
const API_KEY = /^[\x21-\x7e]{16,2048}$/;

/** Thrown for a key the owner must correct or a state they can fix; the text is shown to them. */
export class WhatsAppAgentCredentialError extends Error {
  override readonly name = "WhatsAppAgentCredentialError";
}

/** The stable id of an agent: derived from its key, so the same key is the same installation. */
export function whatsappAgentWorkspaceId(apiKey: string): string {
  return `wa-${credentialDigest(apiKey.trim()).slice(0, 24)}`;
}

/** True when `value` has the shape of an agent key (before WhatsApp is asked). */
export function isWhatsAppAgentApiKey(value: string): boolean {
  return API_KEY.test(value.trim());
}

/**
 * A person's own WhatsApp agent. Connecting asks WhatsApp once whether the key works and where
 * its message queue stands, so what was written before connecting is never answered. The key
 * is sealed; nothing about it is shown again.
 */
export class WhatsAppAgentInstallProvider implements MessagingInstallProvider {
  readonly provider = WHATSAPP_AGENT_PROVIDER;
  readonly capabilities = WHATSAPP_AGENT_CAPABILITIES;
  readonly installationWebhooks = { reject: whatsappAgentRejection, none: true };
  readonly dedicatedBot = true;

  constructor(private readonly fetcher: typeof fetch = fetch) {}

  async verifyCredential(input: {
    workspaceId: string;
    token: string;
  }): Promise<MessagingInstallGrant> {
    const apiKey = input.token.trim();
    if (!API_KEY.test(apiKey))
      throw new WhatsAppAgentCredentialError("Paste the API key shown for your WhatsApp agent");
    if (input.workspaceId !== whatsappAgentWorkspaceId(apiKey))
      throw new WhatsAppAgentCredentialError("Paste the API key shown for your WhatsApp agent");
    let nextOffset: number | null;
    try {
      nextOffset = (await new WhatsAppAgentApi(apiKey, this.fetcher).updates({ timeoutSeconds: 0 }))
        .nextOffset;
    } catch (error) {
      if (error instanceof WhatsAppAgentApiError) {
        if (error.refused)
          throw new WhatsAppAgentCredentialError("WhatsApp did not accept this API key");
        if (error.replaced)
          throw new WhatsAppAgentCredentialError(
            "Another app is already reading this agent's messages. Stop it and try again.",
          );
        if (error.rateLimited)
          throw new WhatsAppAgentCredentialError("WhatsApp is limiting requests. Wait a minute.");
      }
      throw new WhatsAppAgentCredentialError("WhatsApp could not check this key. Try again.");
    }
    return {
      workspaceId: input.workspaceId,
      workspaceName: "WhatsApp agent",
      credential: serializeWhatsAppAgentCredential({ apiKey }),
      // An empty queue still has a place: the next poll starts at the newest message.
      cursor: nextOffset === null ? WHATSAPP_AGENT_HEAD_CURSOR : String(nextOffset),
    };
  }

  surface(credential: string) {
    return new WhatsAppAgentSurface(credential, { fetch: this.fetcher });
  }

  /** Never used: this provider has no webhooks (installationWebhooks). */
  async parseWebhook(): Promise<never> {
    throw new Error("WhatsApp agents do not use webhooks");
  }
}
