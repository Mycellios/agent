/**
 * A dedicated Cloudflare Worker for one signed Mycellios routine. Configure its
 * bindings separately for Stripe, Composio Gmail or Email Routing.
 */
const encoder = new TextEncoder();
const maxStripeBytes = 512 * 1024;
const maxComposioBytes = 1024 * 1024;
const maxClockSkewSeconds = 300;

function hex(bytes) {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hmacKey(bytes, usage) {
  return crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

async function sendRoutineEvent(env, id, type, data) {
  const endpoint = new URL(env.MYCELLIOS_ROUTINE_URL);
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash ||
      !/^\/(?:agent\/)?api\/v1\/routines\/[A-Za-z0-9_-]{1,128}\/events$/.test(endpoint.pathname)) {
    throw new Error("Invalid Mycellios routine URL");
  }
  const secret = env.MYCELLIOS_ROUTINE_SECRET;
  if (secret?.length > 96 || !/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret ?? "")) throw new Error("Invalid Mycellios routine secret");
  const bytes = Uint8Array.from(atob(secret.slice(6)), (character) => character.charCodeAt(0));
  if (bytes.length < 24 || bytes.length > 64) throw new Error("Invalid Mycellios routine secret");
  const timestamp = String(Math.floor(Date.now() / 1_000));
  const body = JSON.stringify({ type, data });
  const key = await hmacKey(bytes, "sign");
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(`${id}.${timestamp}.${body}`));
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "webhook-id": id,
      "webhook-timestamp": timestamp,
      "webhook-signature": `v1,${btoa(String.fromCharCode(...new Uint8Array(signature)))}`,
    },
    body,
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== 200 && response.status !== 202) {
    await response.body?.cancel();
    throw new Error("Mycellios could not accept the routine event");
  }
  const receipt = await response.json();
  if (receipt?.ok !== true || (receipt.status !== "queued" && receipt.status !== "ignored")) {
    throw new Error("Mycellios returned an invalid routine receipt");
  }
}

async function readBody(request, limit) {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const buffer = new Uint8Array(limit);
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return buffer.subarray(0, length);
      if (length + value.byteLength > buffer.length) {
        await reader.cancel();
        return null;
      }
      buffer.set(value, length);
      length += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

function freshTimestamp(value) {
  return /^\d{1,12}$/.test(value) && Math.abs(Date.now() / 1_000 - Number(value)) <= maxClockSkewSeconds;
}

function prefixedBody(prefix, body) {
  const bytes = encoder.encode(prefix);
  const signed = new Uint8Array(bytes.length + body.length);
  signed.set(bytes);
  signed.set(body, bytes.length);
  return signed;
}

async function validStripeSignature(header, body, secret) {
  if (!header || header.length > 2_048) return false;
  const fields = header.split(",").map((field) => field.trim());
  const timestamps = fields.filter((field) => field.startsWith("t="));
  if (timestamps.length !== 1) return false;
  const timestamp = timestamps[0].slice(2);
  if (!freshTimestamp(timestamp)) return false;
  const signatures = fields.filter((field) => /^v1=[a-f0-9]{64}$/i.test(field)).slice(0, 8);
  if (!signatures.length) return false;

  const signed = prefixedBody(timestamp + ".", body);
  const key = await hmacKey(encoder.encode(secret), "verify");
  const matches = await Promise.all(signatures.map((field) => {
    const digest = Uint8Array.from(field.slice(3).match(/../g), (byte) => Number.parseInt(byte, 16));
    return crypto.subtle.verify("HMAC", key, digest, signed);
  }));
  return matches.includes(true);
}

async function stripe(request, env) {
  if (new URL(request.url).pathname !== "/stripe" || request.method !== "POST" || !env.STRIPE_WEBHOOK_SECRET) {
    return new Response(null, { status: 404 });
  }
  if (env.STRIPE_MODE !== "test" && env.STRIPE_MODE !== "live") {
    return new Response(null, { status: 503 });
  }
  const body = await readBody(request, maxStripeBytes);
  if (body === null) return new Response(null, { status: 413 });
  if (!await validStripeSignature(request.headers.get("stripe-signature"), body, env.STRIPE_WEBHOOK_SECRET)) {
    return new Response(null, { status: 401 });
  }
  let event;
  try {
    event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!event || typeof event.type !== "string") return new Response(null, { status: 400 });
  if (event.type !== "invoice.paid") return new Response(null, { status: 204 });

  const invoice = event.data?.object;
  if (typeof event.id !== "string" || !/^evt_[A-Za-z0-9_]{1,128}$/.test(event.id) ||
      typeof invoice?.id !== "string" || !/^in_[A-Za-z0-9_]{1,128}$/.test(invoice.id) ||
      invoice.object !== "invoice" || invoice.status !== "paid" || typeof event.livemode !== "boolean") {
    return new Response(null, { status: 400 });
  }
  if (event.livemode !== (env.STRIPE_MODE === "live")) return new Response(null, { status: 204 });
  try {
    await sendRoutineEvent(env, `stripe:${env.STRIPE_MODE}:${invoice.id}`, "invoice.paid", {
      invoiceId: invoice.id,
      status: invoice.status,
      live: event.livemode,
    });
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 503 });
  }
}

function composioSignatureHeaders(request) {
  const id = request.headers.get("webhook-id");
  const timestamp = request.headers.get("webhook-timestamp");
  const signature = request.headers.get("webhook-signature");
  if (request.headers.get("x-composio-webhook-version") !== "V3" ||
      !/^msg_[A-Za-z0-9_-]{1,128}$/.test(id ?? "") || !freshTimestamp(timestamp ?? "") ||
      !signature || signature.length > 2_048) return null;
  const signatures = signature.trim().split(/\s+/)
    .filter((value) => /^v1,[A-Za-z0-9+/]{43}=$/.test(value)).slice(0, 8);
  if (!signatures.length) return null;
  return { id, timestamp, signatures };
}

async function validComposioSignature({ id, timestamp, signatures }, body, secret) {
  if (!freshTimestamp(timestamp)) return false;
  const key = await hmacKey(encoder.encode(secret), "verify");
  const signed = prefixedBody(`${id}.${timestamp}.`, body);
  const matches = await Promise.all(signatures.map((value) => crypto.subtle.verify(
    "HMAC", key, Uint8Array.from(atob(value.slice(3)), (character) => character.charCodeAt(0)), signed,
  )));
  return matches.includes(true);
}

function gmailIdentifier(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : undefined;
}

async function composio(request, env) {
  if (request.method !== "POST" || !env.COMPOSIO_WEBHOOK_SECRET) return new Response(null, { status: 404 });
  const { COMPOSIO_GMAIL_ACCOUNT_ID: account, COMPOSIO_TRIGGER_ID: trigger, COMPOSIO_USER_ID: user } = env;
  if (!/^ca_[A-Za-z0-9_-]{1,125}$/.test(account ?? "") ||
      !/^ti_[A-Za-z0-9_-]{1,125}$/.test(trigger ?? "") ||
      !user?.trim() || user.length > 256) return new Response(null, { status: 503 });

  const headers = composioSignatureHeaders(request);
  if (!headers) return new Response(null, { status: 401 });
  const body = await readBody(request, maxComposioBytes);
  if (body === null) return new Response(null, { status: 413 });
  if (!await validComposioSignature(headers, body, env.COMPOSIO_WEBHOOK_SECRET)) {
    return new Response(null, { status: 401 });
  }
  const { id } = headers;
  let event;
  try {
    event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    return new Response(null, { status: 400 });
  }
  if (event?.id !== id || typeof event.type !== "string") return new Response(null, { status: 400 });
  const metadata = event.metadata;
  if (event.type !== "composio.trigger.message" || metadata?.trigger_slug !== "GMAIL_NEW_GMAIL_MESSAGE" ||
      metadata.connected_account_id !== account || metadata.trigger_id !== trigger ||
      metadata.user_id !== user) return new Response(null, { status: 204 });

  // Keep the envelope as a fallback identity. Only allow Gmail identifiers into the routine.
  const messageId = gmailIdentifier(event.data?.id) ?? gmailIdentifier(event.data?.message_id);
  const threadId = gmailIdentifier(event.data?.threadId) ?? gmailIdentifier(event.data?.thread_id);
  const eventId = messageId ? `composio:gmail:message:${messageId}` : `composio:gmail:delivery:${id}`;
  try {
    await sendRoutineEvent(env, eventId, "email.received", {
      source: "gmail",
      ...(messageId ? { messageId } : {}),
      ...(threadId ? { threadId } : {}),
    });
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 503 });
  }
}

async function email(message, env) {
  const to = message.to.toLowerCase();
  if (!env.EMAIL_RECIPIENT || to !== env.EMAIL_RECIPIENT.toLowerCase()) {
    message.setReject("This address does not accept routine events");
    return;
  }
  const inReplyTo = message.headers.get("in-reply-to")?.trim();
  const messageId = message.headers.get("message-id")?.trim();
  if (!inReplyTo || !messageId || inReplyTo.length > 512 || messageId.length > 512) return;

  // Scope the id to the recipient and sender. Never read the MIME body or attachments.
  const identity = JSON.stringify([to, message.from, messageId]);
  const digest = hex(await crypto.subtle.digest("SHA-256", encoder.encode(identity)));
  await sendRoutineEvent(env, `email:${digest}`, "email.reply", {
    from: message.from.slice(0, 320),
    fromHeader: (message.headers.get("from") ?? "").slice(0, 512),
    to,
    messageId,
    inReplyTo,
    subject: (message.headers.get("subject") ?? "").slice(0, 512),
  });
}

export default {
  fetch(request, env) {
    if (new URL(request.url).pathname === "/composio") return composio(request, env);
    return stripe(request, env);
  },
  email,
};
