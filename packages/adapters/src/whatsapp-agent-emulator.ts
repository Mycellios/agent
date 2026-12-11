import { WHATSAPP_AGENT_ORIGIN } from "./whatsapp-agent/api.js";

export interface WhatsAppAgentEmulatorSend {
  to: string;
  type: string;
  text?: string;
  mediaId?: string;
  caption?: string;
  filename?: string;
  replyTo?: string;
}

export interface WhatsAppAgentEmulatorInbound {
  /** Defaults to the owner. */
  from?: string;
  id?: string;
  name?: string;
  /** Unix seconds; defaults to now. */
  timestamp?: number;
  text?: string;
  /** A media message: the file is served through the media endpoints. */
  media?: {
    type: "image" | "audio" | "video" | "document" | "sticker";
    data: Uint8Array;
    mimeType: string;
    caption?: string;
    filename?: string;
    voice?: boolean;
    /** The size the service reports, when it differs from the bytes. */
    reportedSize?: number;
  };
  reaction?: { messageId: string; emoji: string };
}

type Failure = { status: number; code?: number; retryAfter?: number };
type Operation = "updates" | "messages" | "statuses" | "media-upload" | "media-info" | "file";

/**
 * Deterministic WhatsApp Agent Platform boundary: answers the calls the adapter makes over an
 * injected fetch with the documented envelopes, offsets and errors. Nothing reaches WhatsApp.
 * Long polls return at once; a test advances by calling `receive` between polls.
 */
export class WhatsAppAgentEmulator {
  apiKey: string;
  readonly ownerId: string;
  /** Every poll the client made: the offset (null when omitted) and the wait it asked for. */
  readonly polls: Array<{ offset: number | null; timeout: number | null }> = [];
  readonly sent: WhatsAppAgentEmulatorSend[] = [];
  readonly statuses: Array<{ messageId: string; typing: boolean }> = [];
  readonly uploads = new Map<string, { mimeType: string; name: string; data: Uint8Array }>();
  readonly requests: Array<{ method: string; path: string }> = [];
  private readonly files = new Map<
    string,
    { mimeType: string; data: Uint8Array; reportedSize: number }
  >();
  private readonly queue: Array<{
    offset: number;
    name: string | null;
    message: Record<string, unknown>;
  }> = [];
  private readonly failures = new Map<Operation, Failure[]>();
  private next = 1_000;
  private messageCount = 0;
  private mediaCount = 0;

  constructor(options: { apiKey?: string; ownerId?: string } = {}) {
    this.apiKey = options.apiKey ?? "whatsapp-agent-emulator-key-0001";
    this.ownerId = options.ownerId ?? "user:15550001111";
  }

  /** The next offset the service would hand out. */
  get head(): number {
    return this.next;
  }

  /** Make the next call of `operation` fail with this status (and vendor code). */
  failNext(operation: Operation, failure: Failure, times = 1) {
    const list = this.failures.get(operation) ?? [];
    for (let index = 0; index < times; index++) list.push(failure);
    this.failures.set(operation, list);
  }

  /** The owner revoked the key: every call is refused from now on. */
  revokeKey() {
    this.apiKey = `${this.apiKey}-revoked`;
  }

  /** Queue a message from the owner (or `from`); returns its message id. */
  receive(inbound: WhatsAppAgentEmulatorInbound): string {
    const from = inbound.from ?? this.ownerId;
    const id = inbound.id ?? `wamid.EMU${++this.messageCount}`;
    const message: Record<string, unknown> = {
      from,
      id,
      timestamp: String(inbound.timestamp ?? Math.floor(Date.now() / 1000)),
    };
    if (inbound.reaction) {
      message.type = "reaction";
      message.reaction = { message_id: inbound.reaction.messageId, emoji: inbound.reaction.emoji };
    } else if (inbound.media) {
      const mediaId = `media-${++this.mediaCount}`;
      this.files.set(mediaId, {
        mimeType: inbound.media.mimeType,
        data: inbound.media.data,
        reportedSize: inbound.media.reportedSize ?? inbound.media.data.byteLength,
      });
      message.type = inbound.media.type;
      message[inbound.media.type] = {
        id: mediaId,
        mime_type: inbound.media.mimeType,
        ...(inbound.media.caption ? { caption: inbound.media.caption } : {}),
        ...(inbound.media.filename ? { filename: inbound.media.filename } : {}),
        ...(inbound.media.voice ? { voice: true } : {}),
      };
    } else {
      message.type = "text";
      message.text = { body: inbound.text ?? "" };
    }
    this.queue.push({ offset: this.next++, name: inbound.name ?? null, message });
    return id;
  }

  readonly fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    const method = init?.method?.toUpperCase() ?? "GET";
    this.requests.push({ method, path: `${url.pathname}${url.search}` });
    if (url.origin !== WHATSAPP_AGENT_ORIGIN)
      throw new Error(`WhatsApp agent emulator received unexpected URL ${url.origin}`);
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${this.apiKey}`)
      return error(401, "Invalid OAuth access token.", 190);
    const path = url.pathname;

    if (method === "GET" && path === "/agent/v1/updates") return this.updates(url);
    if (method === "POST" && path === "/agent/v1/messages") {
      const failure = this.fail("messages");
      if (failure) return failure;
      return this.message(await json(init?.body));
    }
    if (method === "POST" && path === "/agent/v1/statuses") {
      const failure = this.fail("statuses");
      if (failure) return failure;
      const body = await json(init?.body);
      this.statuses.push({
        messageId: String(body.message_id ?? ""),
        typing: Boolean(body.typing_indicator),
      });
      return Response.json({ success: true });
    }
    if (method === "POST" && path === "/agent/v1/media") {
      const failure = this.fail("media-upload");
      if (failure) return failure;
      const form = init?.body;
      if (!(form instanceof FormData)) return error(400, "Bad upload", 131009);
      const file = form.get("file");
      if (!(file instanceof Blob)) return error(400, "Bad upload", 131009);
      const id = `upload-${++this.mediaCount}`;
      this.uploads.set(id, {
        mimeType: String(form.get("type") ?? ""),
        name: file instanceof File ? file.name : "",
        data: new Uint8Array(await file.arrayBuffer()),
      });
      return Response.json({ id });
    }
    const media = /^\/agent\/v1\/media\/([^/]+)$/.exec(path);
    if (method === "GET" && media) {
      const failure = this.fail("media-info");
      if (failure) return failure;
      const id = decodeURIComponent(media[1]!);
      const file = this.files.get(id);
      if (!file) return error(404, "Media not found", 100);
      return Response.json({
        messaging_product: "whatsapp",
        id,
        url: `${WHATSAPP_AGENT_ORIGIN}/emulator/files/${encodeURIComponent(id)}`,
        mime_type: file.mimeType,
        file_size: file.reportedSize,
      });
    }
    const file = /^\/emulator\/files\/([^/]+)$/.exec(path);
    if (method === "GET" && file) {
      const failure = this.fail("file");
      if (failure) return failure;
      const found = this.files.get(decodeURIComponent(file[1]!));
      return found
        ? new Response(Buffer.from(found.data), { headers: { "content-type": found.mimeType } })
        : error(404, "Media not found", 100);
    }
    return error(404, "Unknown endpoint", 100);
  };

  private updates(url: URL): Response {
    const offsetText = url.searchParams.get("offset");
    const timeout = url.searchParams.get("timeout");
    this.polls.push({
      offset: offsetText === null ? null : Number(offsetText),
      timeout: timeout === null ? null : Number(timeout),
    });
    const failure = this.fail("updates");
    if (failure) return failure;
    const limit = Number(url.searchParams.get("limit") ?? 100);
    // Without an offset the service starts at the newest message.
    const from = offsetText === null ? this.next - 1 : Number(offsetText);
    const page = this.queue.filter((item) => item.offset >= from).slice(0, limit);
    if (page.length === 0) return new Response(null, { status: 204 });
    const last = page[page.length - 1]!;
    return Response.json({
      object: "whatsapp_agent_platform",
      entry: [
        {
          id: "agent-1",
          changes: page.map((item) => ({
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              contacts: item.name
                ? [{ wa_id: String(item.message.from), profile: { name: item.name } }]
                : [],
              messages: [item.message],
              statuses: [],
            },
          })),
        },
      ],
      next_offset: last.offset + 1,
    });
  }

  private message(body: Record<string, unknown>): Response {
    const to = String(body.to ?? "");
    if (to !== this.ownerId) return error(403, "Only the agent's owner can be messaged", 131005);
    const type = String(body.type ?? "");
    const text = (body.text as { body?: unknown } | undefined)?.body;
    if (type === "text" && (typeof text !== "string" || text.length > 4096))
      return error(400, "Invalid text", 100);
    const media = body[type] as { id?: string; caption?: string; filename?: string } | undefined;
    const context = body.context as { message_id?: string } | undefined;
    this.sent.push({
      to,
      type,
      ...(typeof text === "string" ? { text } : {}),
      ...(media?.id ? { mediaId: media.id } : {}),
      ...(media?.caption ? { caption: media.caption } : {}),
      ...(media?.filename ? { filename: media.filename } : {}),
      ...(context?.message_id ? { replyTo: context.message_id } : {}),
    });
    return Response.json({
      messaging_product: "whatsapp",
      contacts: [{ input: to, wa_id: to }],
      messages: [{ id: `wamid.OUT${this.sent.length}` }],
    });
  }

  private fail(operation: Operation): Response | null {
    const failure = this.failures.get(operation)?.shift();
    if (!failure) return null;
    const response = error(failure.status, "emulated failure", failure.code ?? 1);
    if (failure.retryAfter) response.headers.set("retry-after", String(failure.retryAfter));
    return response;
  }
}

function error(status: number, message: string, code: number): Response {
  return Response.json(
    { error: { message, type: "OAuthException", code, fbtrace_id: "emulated" } },
    { status },
  );
}

async function json(body: unknown): Promise<Record<string, unknown>> {
  try {
    return typeof body === "string" ? (JSON.parse(body) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
