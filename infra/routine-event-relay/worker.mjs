/**
 * A dedicated Cloudflare Worker for one signed Mycellios routine. Configure its
 * bindings separately for the Stripe webhook or the Email Routing recipient.
 */
const encoder = new TextEncoder();
const maxStripeBytes = 512 * 1024;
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

async function readStripeBody(request) {
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const buffer = new Uint8Array(maxStripeBytes);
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

async function validStripeSignature(header, body, secret) {
  if (!header || header.length > 2_048) return false;
  const fields = header.split(",").map((field) => field.trim());
  const timestamps = fields.filter((field) => field.startsWith("t="));
  if (timestamps.length !== 1) return false;
  const timestamp = timestamps[0].slice(2);
  if (!/^\d{1,12}$/.test(timestamp) ||
      Math.abs(Date.now() / 1_000 - Number(timestamp)) > maxClockSkewSeconds) return false;
  const signatures = fields.filter((field) => /^v1=[a-f0-9]{64}$/i.test(field)).slice(0, 8);
  if (!signatures.length) return false;

  const prefix = encoder.encode(timestamp + ".");
  const signed = new Uint8Array(prefix.length + body.length);
  signed.set(prefix);
  signed.set(body, prefix.length);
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
  const body = await readStripeBody(request);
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

export default { fetch: stripe, email };
