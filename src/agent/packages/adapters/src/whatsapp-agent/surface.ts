import type {
  AdapterContext,
  AdapterDescriptor,
  MessagingCapabilities,
  MessagingInboundEvent,
  MessagingPlatformDescriptor,
  MessagingSendRequest,
  MessagingSendResult,
  MessagingSurface,
} from "@mycellios/adapter-kit";
import { getLogger } from "@mycellios/logging";
import { MessagingSendError } from "../chat-sdk-surface.js";
import { WhatsAppAgentApi, whatsappAgentSendError } from "./api.js";
import { WHATSAPP_AGENT_CAPTION_LIMIT, WHATSAPP_AGENT_TEXT_LIMIT } from "./format.js";
import { whatsappAgentMaxBytes, whatsappAgentMediaKind } from "./media.js";
import { WHATSAPP_AGENT_PROVIDER, WHATSAPP_AGENT_SENDER } from "./messages.js";

export { WHATSAPP_AGENT_PROVIDER };
/** One private conversation with the owner: no groups; the service shows a typing indicator. */
export const WHATSAPP_AGENT_CAPABILITIES: MessagingCapabilities = {
  direct: true,
  groups: false,
  receipt: "typing",
  files: true,
};

/** What a connected agent's sealed credential holds. */
export interface WhatsAppAgentCredential {
  apiKey: string;
}

export function serializeWhatsAppAgentCredential(credential: WhatsAppAgentCredential): string {
  return JSON.stringify({ v: 1, apiKey: credential.apiKey });
}

export function parseWhatsAppAgentCredential(value: string): WhatsAppAgentCredential {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new Error("Invalid WhatsApp agent credential");
  }
  const record = parsed as { v?: unknown; apiKey?: unknown } | null;
  if (record?.v !== 1 || typeof record.apiKey !== "string" || !record.apiKey)
    throw new Error("Invalid WhatsApp agent credential");
  return { apiKey: record.apiKey };
}

/** Nothing is addressed to this provider over HTTP; every webhook is "not found". */
export function whatsappAgentRejection(): Response {
  return new Response("Not found", { status: 404 });
}

/**
 * One connected WhatsApp agent for sending. Inbound is polled by WhatsAppAgentPollers in
 * the API process, never here; this surface only answers, shows the typing indicator and
 * opens the owner's thread.
 */
export class WhatsAppAgentSurface implements MessagingSurface {
  private readonly api: WhatsAppAgentApi;

  constructor(credential: string, options: { fetch?: typeof fetch } = {}) {
    this.api = new WhatsAppAgentApi(parseWhatsAppAgentCredential(credential).apiKey, options.fetch);
  }

  describe(): AdapterDescriptor<{ providers: string[] }> {
    return {
      id: "whatsapp-agent",
      contractVersion: "1",
      adapterVersion: "1",
      capabilities: { providers: [WHATSAPP_AGENT_PROVIDER] },
    };
  }

  platforms(): MessagingPlatformDescriptor[] {
    return [{ provider: WHATSAPP_AGENT_PROVIDER, capabilities: WHATSAPP_AGENT_CAPABILITIES }];
  }

  onInbound(_sink: (event: MessagingInboundEvent) => Promise<void>): void {
    // Polled elsewhere; this surface never produces inbound events.
  }

  handleWebhook(): Promise<Response> | null {
    return null;
  }

  async sendToThread(
    request: MessagingSendRequest,
    _context: AdapterContext,
  ): Promise<MessagingSendResult> {
    const to = recipientOf(request.threadId);
    const body = request.body.trim();
    const { attachment } = request;
    try {
      if (!attachment) {
        if (!body) throw permanentSendError("Empty WhatsApp message");
        // Bodies are split before they are queued; never let one oversized row fail forever.
        return { handle: await this.api.sendText(to, clip(body, WHATSAPP_AGENT_TEXT_LIMIT)) };
      }
      const kind = whatsappAgentMediaKind(attachment.mimeType);
      if (attachment.data.byteLength > whatsappAgentMaxBytes(kind))
        throw permanentSendError("File is larger than WhatsApp accepts");
      const mediaId = await this.api.upload(attachment.data, attachment.mimeType, attachment.name);
      // Audio has no caption and a long text would be cut: send those as a separate message.
      const captioned = body && kind !== "audio" && body.length <= WHATSAPP_AGENT_CAPTION_LIMIT;
      const handle = await this.api.sendMedia(to, kind, {
        id: mediaId,
        ...(captioned ? { caption: body } : {}),
        ...(kind === "document" ? { filename: attachment.name } : {}),
      });
      if (body && !captioned) {
        try {
          return { handle: await this.api.sendText(to, clip(body, WHATSAPP_AGENT_TEXT_LIMIT)) };
        } catch {
          // The file is already with the owner: failing now would make the queue send it again.
          getLogger().warn("whatsapp agent text after a sent file was not delivered");
        }
      }
      return { handle };
    } catch (error) {
      throw error instanceof MessagingSendError ? error : whatsappAgentSendError(error);
    }
  }

  async openDirectThread(provider: string, address: string): Promise<string> {
    if (provider !== WHATSAPP_AGENT_PROVIDER || !WHATSAPP_AGENT_SENDER.test(address))
      throw new Error("Invalid WhatsApp agent address");
    return `${WHATSAPP_AGENT_PROVIDER}:${address}`;
  }

  /** Marks the message read and shows "typing" until the answer arrives. */
  async acknowledge(_threadId: string, handle: string): Promise<void> {
    await this.api.markRead(handle, true);
  }
}

function recipientOf(threadId: string): string {
  const prefix = `${WHATSAPP_AGENT_PROVIDER}:`;
  const recipient = threadId.startsWith(prefix) ? threadId.slice(prefix.length) : "";
  if (!WHATSAPP_AGENT_SENDER.test(recipient)) throw permanentSendError("Invalid WhatsApp thread");
  return recipient;
}

function permanentSendError(message: string): MessagingSendError {
  return new MessagingSendError(new Error(message), { permanent: true, retryAfterMs: null });
}

/** Cut to at most `limit` UTF-16 units, ending in an ellipsis, without splitting a surrogate pair. */
function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let cut = limit - 1;
  if (/[\uD800-\uDBFF]/.test(text[cut - 1] ?? "")) cut--;
  return `${text.slice(0, cut)}…`;
}
