import { MessagingSendError } from "../chat-sdk-surface.js";

export const WHATSAPP_AGENT_ORIGIN = "https://api.whatsapp.com";
const REQUEST_TIMEOUT_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 5 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
/** How much longer than the server-side wait a poll may take before it is abandoned. */
const POLL_GRACE_MS = 15_000;
/** Bound every answer we read: small ones for sends, a larger one for a page of updates. */
const RESPONSE_MAX_BYTES = 256 * 1024;
const UPDATES_MAX_BYTES = 4 * 1024 * 1024;
export const WHATSAPP_AGENT_PAGE_LIMIT = 100;
/**
 * The saved position of an agent whose queue was empty when it was connected: its next poll
 * starts at the newest message, so whatever arrives after connecting is read and nothing before.
 */
export const WHATSAPP_AGENT_HEAD_CURSOR = "head";
export const WHATSAPP_AGENT_POLL_SECONDS = 25;

/** Hosts a media URL may point at besides the API's own origin (exact or subdomain). */
const MEDIA_HOST_SUFFIXES = [
  "fbsbx.com",
  "whatsapp.com",
  "whatsapp.net",
  "facebook.com",
  "fbcdn.net",
];

/** Media ids are opaque tokens; dots and slashes would change the request path. */
const MEDIA_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

const REFUSED_CODE = 190;
const REPLACED_CODE = 1_752_041;

export type WhatsAppAgentOperation =
  | "updates"
  | "send"
  | "status"
  | "upload"
  | "media"
  | "download";

/**
 * A WhatsApp agent API failure with only the operation, HTTP status (0 when nothing
 * answered) and the vendor's numeric code. The key and the body never appear in it.
 */
export class WhatsAppAgentApiError extends Error {
  override readonly name = "WhatsAppAgentApiError";
  constructor(
    readonly operation: WhatsAppAgentOperation,
    readonly status: number,
    readonly code: number | null,
    readonly retryAfterMs: number | null = null,
  ) {
    super(
      `WhatsApp agent ${operation} failed (${status === 0 ? "no answer" : status}${
        code === null ? "" : `, code ${code}`
      })`,
    );
  }

  /** The key is wrong or revoked: polling must stop until the owner pastes a new one. */
  get refused(): boolean {
    return (
      this.status === 401 ||
      this.code === REFUSED_CODE ||
      // A bad key answers 400/100 on the updates call only.
      (this.operation === "updates" && this.status === 400 && this.code === 100)
    );
  }

  /** A newer poll for the same key replaced this one. */
  get replaced(): boolean {
    return this.status === 409 || this.code === REPLACED_CODE;
  }

  get rateLimited(): boolean {
    return this.status === 429;
  }
}

/** One page of updates; `body` is the raw envelope, null when nothing arrived (204). */
export interface WhatsAppAgentUpdatesPage {
  body: unknown;
  /** Where the next poll continues; null when the service gave none. */
  nextOffset: number | null;
}

export interface WhatsAppAgentMediaInfo {
  url: string;
  mimeType: string | null;
  size: number | null;
}

export type WhatsAppAgentMediaType = "image" | "video" | "audio" | "document";

/** The few calls of the WhatsApp Agent Platform the channel needs; the key stays in here. */
export class WhatsAppAgentApi {
  constructor(
    private readonly apiKey: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  /**
   * Long-polls for messages. Without `offset` the service starts at the newest message, which is
   * how a first connection learns where "now" is.
   */
  async updates(options: {
    offset?: number;
    timeoutSeconds: number;
    signal?: AbortSignal;
  }): Promise<WhatsAppAgentUpdatesPage> {
    const query = new URLSearchParams({
      limit: String(WHATSAPP_AGENT_PAGE_LIMIT),
      timeout: String(options.timeoutSeconds),
    });
    if (options.offset !== undefined) query.set("offset", String(options.offset));
    const { status, body } = await this.request("updates", "GET", `/agent/v1/updates?${query}`, {
      timeoutMs: options.timeoutSeconds * 1000 + POLL_GRACE_MS,
      maxBytes: UPDATES_MAX_BYTES,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if (status === 204 || body === null) return { body: null, nextOffset: null };
    const next = record(body)?.next_offset;
    return {
      body,
      nextOffset: typeof next === "number" && Number.isSafeInteger(next) && next >= 0 ? next : null,
    };
  }

  async sendText(to: string, text: string, replyTo?: string): Promise<string> {
    return this.send({ to, type: "text", text: { body: text } }, replyTo);
  }

  async sendMedia(
    to: string,
    type: WhatsAppAgentMediaType,
    media: { id: string; caption?: string; filename?: string },
    replyTo?: string,
  ): Promise<string> {
    return this.send({ to, type, [type]: media }, replyTo);
  }

  /** Marks a message read and shows the typing indicator while the Mico works. */
  async markRead(messageId: string, typing = true): Promise<void> {
    await this.request("status", "POST", "/agent/v1/statuses", {
      json: {
        messaging_product: "whatsapp",
        status: "read",
        message_id: messageId,
        ...(typing ? { typing_indicator: { type: "text" } } : {}),
      },
    });
  }

  /** Uploads a file and returns the media id to attach to a message. */
  async upload(data: Uint8Array, mimeType: string, name: string): Promise<string> {
    const form = new FormData();
    form.set("messaging_product", "whatsapp");
    form.set("type", mimeType);
    form.set("file", new Blob([new Uint8Array(data)], { type: mimeType }), name);
    const { body } = await this.request("upload", "POST", "/agent/v1/media", {
      form,
      timeoutMs: UPLOAD_TIMEOUT_MS,
    });
    const id = record(body)?.id;
    if (typeof id !== "string" || !id) throw new Error("WhatsApp agent returned no media id");
    return id;
  }

  async mediaInfo(id: string): Promise<WhatsAppAgentMediaInfo> {
    if (!MEDIA_ID.test(id)) throw new Error("WhatsApp agent media id is not valid");
    const { body } = await this.request(
      "media",
      "GET",
      `/agent/v1/media/${encodeURIComponent(id)}`,
    );
    const info = record(body);
    const url = info?.url;
    if (typeof url !== "string" || !url) throw new Error("WhatsApp agent returned no media URL");
    const size = info?.file_size;
    return {
      url,
      mimeType: typeof info?.mime_type === "string" ? info.mime_type : null,
      size: typeof size === "number" && Number.isFinite(size) && size >= 0 ? size : null,
    };
  }

  /** A received file's bytes; one the service reports as larger than `maxBytes` is never fetched. */
  async media(id: string, maxBytes: number): Promise<Uint8Array> {
    const info = await this.mediaInfo(id);
    if (info.size !== null && info.size > maxBytes)
      throw new Error("WhatsApp agent file is too large");
    return this.download(info.url, maxBytes);
  }

  /**
   * Fetches a file the service holds. The key goes only to the API's own origin and
   * WhatsApp/Meta hosts, redirects are refused and the bytes are capped.
   */
  async download(url: string, maxBytes: number): Promise<Uint8Array> {
    if (!isMediaUrl(url)) throw new Error("WhatsApp agent media URL is not trusted");
    const response = await this.call("download", url, "GET", {
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
    });
    if (!response.ok) throw await failure("download", response);
    const declared = Number(response.headers.get("content-length") ?? NaN);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("WhatsApp agent file is too large");
    }
    return readBytes(response, maxBytes, "WhatsApp agent file is too large", "download");
  }

  private async send(message: Record<string, unknown>, replyTo?: string): Promise<string> {
    const { body } = await this.request("send", "POST", "/agent/v1/messages", {
      json: {
        messaging_product: "whatsapp",
        ...message,
        ...(replyTo ? { context: { message_id: replyTo } } : {}),
      },
    });
    const messages = record(body)?.messages;
    const id = Array.isArray(messages) ? record(messages[0])?.id : undefined;
    if (typeof id !== "string" || !id) throw new Error("WhatsApp agent returned no message id");
    return id;
  }

  private async request(
    operation: WhatsAppAgentOperation,
    method: string,
    path: string,
    options: {
      json?: unknown;
      form?: FormData;
      timeoutMs?: number;
      maxBytes?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<{ status: number; body: unknown }> {
    const response = await this.call(operation, `${WHATSAPP_AGENT_ORIGIN}${path}`, method, options);
    if (!response.ok) throw await failure(operation, response);
    if (response.status === 204) {
      await response.body?.cancel().catch(() => undefined);
      return { status: 204, body: null };
    }
    const text = new TextDecoder().decode(
      await readBytes(
        response,
        options.maxBytes ?? RESPONSE_MAX_BYTES,
        "WhatsApp agent response too large",
        operation,
      ),
    );
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { status: response.status, body };
  }

  private async call(
    operation: WhatsAppAgentOperation,
    url: string,
    method: string,
    options: {
      json?: unknown;
      form?: FormData;
      timeoutMs?: number;
      signal?: AbortSignal;
    },
  ): Promise<Response> {
    const timeout = AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS);
    try {
      return await this.fetcher(url, {
        method,
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          ...(options.json === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(options.json === undefined ? {} : { body: JSON.stringify(options.json) }),
        ...(options.form ? { body: options.form } : {}),
        redirect: "error",
        signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout,
      });
    } catch {
      // Whatever the transport reports, nothing from it (a URL, a header) is kept.
      throw new WhatsAppAgentApiError(operation, 0, null);
    }
  }
}

/** Map a WhatsApp agent failure to the outbox's retry policy. */
export function whatsappAgentSendError(error: unknown): MessagingSendError {
  if (error instanceof WhatsAppAgentApiError) {
    // 400 is a rejected payload, 403 a recipient that is not the owner (131005): resending
    // cannot succeed. A refused key is the owner's to fix, so the row fails too.
    const permanent =
      error.status === 400 || error.status === 401 || error.status === 403 || error.status === 404;
    return new MessagingSendError(error, {
      permanent,
      retryAfterMs: error.rateLimited ? (error.retryAfterMs ?? 60_000) : null,
    });
  }
  return new MessagingSendError(error, { permanent: false, retryAfterMs: null });
}

async function failure(
  operation: WhatsAppAgentOperation,
  response: Response,
): Promise<WhatsAppAgentApiError> {
  let code: number | null = null;
  try {
    const bytes = await readBytes(response, RESPONSE_MAX_BYTES, "too large", operation);
    const error = record(record(JSON.parse(new TextDecoder().decode(bytes)))?.error);
    if (typeof error?.code === "number") code = error.code;
  } catch {
    // An unreadable body still leaves the status.
  }
  const retryAfter = Number(response.headers.get("retry-after") ?? NaN);
  return new WhatsAppAgentApiError(
    operation,
    response.status,
    code,
    response.status === 429 && Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.ceil(retryAfter * 1000)
      : null,
  );
}

/** True for the API's own origin or an https WhatsApp/Meta host (exact suffix, dot-separated). */
export function isMediaUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  // Whatever the host, only plain https: no credentials, no explicit port.
  if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
  if (url.origin === WHATSAPP_AGENT_ORIGIN) return true;
  return MEDIA_HOST_SUFFIXES.some(
    (suffix) => url.hostname === suffix || url.hostname.endsWith(`.${suffix}`),
  );
}

async function readBytes(
  response: Response,
  maxBytes: number,
  message: string,
  operation: WhatsAppAgentOperation,
): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    let read: ReadableStreamReadResult<Uint8Array>;
    try {
      read = await reader.read();
    } catch {
      // A broken or aborted body is a transport failure; nothing from it is kept.
      throw new WhatsAppAgentApiError(operation, 0, null);
    }
    if (read.done) break;
    total += read.value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error(message);
    }
    chunks.push(read.value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A saved cursor as a position: the head marker, an offset, or none when it is unusable. */
export function parseWhatsAppAgentCursor(
  value: string | null,
): { kind: "head" } | { kind: "offset"; offset: number } | { kind: "none" } {
  if (value === WHATSAPP_AGENT_HEAD_CURSOR) return { kind: "head" };
  if (value !== null && /^\d{1,15}$/.test(value) && Number.isSafeInteger(Number(value)))
    return { kind: "offset", offset: Number(value) };
  return { kind: "none" };
}
