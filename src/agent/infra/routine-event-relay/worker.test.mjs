import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import worker from "./worker.mjs";

const key = Buffer.alloc(32, 22);
const settings = {
  MYCELLIOS_ROUTINE_URL: "https://example.test/agent/api/v1/routines/routine-id/events",
  MYCELLIOS_ROUTINE_SECRET: `whsec_${key.toString("base64")}`,
  STRIPE_MODE: "test",
  STRIPE_WEBHOOK_SECRET: "whsec_stripe_fixture",
  EMAIL_RECIPIENT: "replies@example.test",
};

function stripeRequest(event, { age = 0, signatureBody } = {}) {
  const body = JSON.stringify(event);
  const time = Math.floor(Date.now() / 1_000) - age;
  const signature = createHmac("sha256", settings.STRIPE_WEBHOOK_SECRET)
    .update(`${time}.${signatureBody ?? body}`).digest("hex");
  return new Request("https://relay.example.test/stripe", {
    method: "POST", body, headers: { "stripe-signature": `t=${time},v1=${signature}` },
  });
}

function captureFetch(t, status = 202) {
  const captured = [];
  t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(url.href, settings.MYCELLIOS_ROUTINE_URL);
    assert.equal(request.redirect, "error");
    assert.equal(request.method, "POST");
    const headers = request.headers;
    const id = headers["webhook-id"];
    const timestamp = headers["webhook-timestamp"];
    const signature = createHmac("sha256", key)
      .update(`${id}.${timestamp}.${request.body}`).digest("base64");
    assert.equal(headers["webhook-signature"], `v1,${signature}`);
    captured.push({ id, body: JSON.parse(request.body) });
    return Response.json({ ok: true, status: "queued" }, { status });
  });
  return captured;
}

const paid = {
  id: "evt_fixture",
  type: "invoice.paid",
  livemode: false,
  data: { object: { id: "in_fixture", object: "invoice", status: "paid", customer_email: "hidden@example.test" } },
};

test("Stripe authenticates before signing only paid invoice metadata and deduplicates by invoice", async (t) => {
  const captured = captureFetch(t);
  assert.equal((await worker.fetch(stripeRequest(paid, { signatureBody: "{}" }), settings)).status, 401);
  assert.equal((await worker.fetch(stripeRequest(paid, { age: 301 }), settings)).status, 401);
  assert.equal((await worker.fetch(stripeRequest({ ...paid, type: "invoice.created" }), settings)).status, 204);
  assert.equal((await worker.fetch(stripeRequest({ ...paid, livemode: true }), settings)).status, 204);
  assert.equal(captured.length, 0);
  assert.equal((await worker.fetch(stripeRequest(paid), settings)).status, 204);
  assert.equal((await worker.fetch(stripeRequest({ ...paid, id: "evt_repeat" }), settings)).status, 204);
  const expected = {
    id: "stripe:test:in_fixture",
    body: { type: "invoice.paid", data: { invoiceId: "in_fixture", status: "paid", live: false } },
  };
  assert.deepEqual(captured, [expected, expected]);
});

test("Stripe rejects oversized deliveries and returns a retryable failure when Mycellios is down", async (t) => {
  const captured = captureFetch(t, 503);
  assert.equal((await worker.fetch(stripeRequest({ blob: "a".repeat(512 * 1024) }), settings)).status, 413);
  assert.equal(captured.length, 0);
  assert.equal((await worker.fetch(stripeRequest(paid), settings)).status, 503);
  assert.equal(captured.length, 1);
});

function mail(overrides = {}) {
  return {
    from: "sender@example.test",
    to: settings.EMAIL_RECIPIENT,
    headers: new Headers({
      from: "Prospect <sender@example.test>",
      "message-id": "<reply@example.test>",
      "in-reply-to": "<original@example.test>",
      subject: "Re: Project",
    }),
    get raw() { throw new Error("The relay must not read the body"); },
    setReject() { assert.fail("Unexpected SMTP rejection"); },
    ...overrides,
  };
}

test("email accepts only replies routed to the configured recipient and preserves a stable delivery id", async (t) => {
  const captured = captureFetch(t);
  let rejected = false;
  await worker.email(mail({ to: "other@example.test", setReject() { rejected = true; } }), settings);
  assert.equal(rejected, true);
  await worker.email(mail({ headers: new Headers({ "message-id": "<new@example.test>" }) }), settings);
  await worker.email(mail({ headers: new Headers({ "in-reply-to": "<original@example.test>" }) }), settings);
  assert.equal(captured.length, 0);

  await worker.email(mail(), settings);
  await worker.email(mail(), settings);
  assert.match(captured[0].id, /^email:[a-f0-9]{64}$/);
  assert.deepEqual(captured[0], captured[1]);
  assert.deepEqual(captured[0].body, { type: "email.reply", data: {
    from: "sender@example.test", fromHeader: "Prospect <sender@example.test>",
    to: "replies@example.test", messageId: "<reply@example.test>",
    inReplyTo: "<original@example.test>", subject: "Re: Project",
  } });
});

test("email propagates temporary relay failures to the mail server", async (t) => {
  captureFetch(t, 429);
  await assert.rejects(worker.email(mail(), settings), /could not accept/);
});

const composioSettings = {
  ...settings,
  COMPOSIO_WEBHOOK_SECRET: "whsec_composio_text_fixture",
  COMPOSIO_GMAIL_ACCOUNT_ID: "ca_gmail",
  COMPOSIO_TRIGGER_ID: "ti_inbox",
  COMPOSIO_USER_ID: "owner-in-this-project",
};

const gmailDelivery = {
  id: "msg_event_1",
  type: "composio.trigger.message",
  metadata: {
    trigger_slug: "GMAIL_NEW_GMAIL_MESSAGE",
    connected_account_id: "ca_gmail",
    trigger_id: "ti_inbox",
    user_id: "owner-in-this-project",
  },
  data: {
    id: "184abc", threadId: "184def", subject: "private subject",
    from: "private@example.test", body: "private body", attachments: ["private attachment"],
  },
};

function composioRequest(event, { age = 0, signedBody, headerId = event.id, version = "V3" } = {}) {
  const body = JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1_000) - age;
  const signature = createHmac("sha256", composioSettings.COMPOSIO_WEBHOOK_SECRET)
    .update(`${headerId}.${timestamp}.${signedBody ?? body}`).digest("base64");
  return new Request("https://relay.example.test/composio", {
    method: "POST", body, headers: {
      "webhook-id": headerId,
      "webhook-timestamp": timestamp,
      "webhook-signature": `v1,${signature}`,
      "x-composio-webhook-version": version,
    },
  });
}

test("Composio verifies the signed V3 envelope before dispatch and rejects malformed deliveries", async (t) => {
  const captured = captureFetch(t);
  const cases = [
    [composioRequest(gmailDelivery, { signedBody: "{}" }), 401],
    [composioRequest(gmailDelivery, { age: 301 }), 401],
    [composioRequest(gmailDelivery, { version: "V2" }), 401],
    [composioRequest(gmailDelivery, { headerId: "msg_other" }), 400],
    [composioRequest({ ...gmailDelivery, data: "a".repeat(1024 * 1024) }), 413],
  ];
  for (const [request, status] of cases) {
    assert.equal((await worker.fetch(request, composioSettings)).status, status);
  }
  assert.equal((await worker.fetch(composioRequest(gmailDelivery), { ...composioSettings, COMPOSIO_USER_ID: "" })).status, 503);
  assert.deepEqual(captured, []);
});

test("Composio Gmail matches the account, user, trigger and type before forwarding only identifiers", async (t) => {
  const captured = captureFetch(t);
  for (const [field, value] of Object.entries({
    connected_account_id: "ca_other", trigger_id: "ti_other", user_id: "someone_else", trigger_slug: "GMAIL_EMAIL_SENT_TRIGGER",
  })) {
    const other = { ...gmailDelivery, metadata: { ...gmailDelivery.metadata, [field]: value } };
    assert.equal((await worker.fetch(composioRequest(other), composioSettings)).status, 204);
  }
  assert.equal((await worker.fetch(composioRequest({ ...gmailDelivery, type: "composio.trigger.disabled" }), composioSettings)).status, 204);
  assert.deepEqual(captured, []);

  assert.equal((await worker.fetch(composioRequest(gmailDelivery), composioSettings)).status, 204);
  const retry = { ...gmailDelivery, id: "msg_event_2" };
  assert.equal((await worker.fetch(composioRequest(retry), composioSettings)).status, 204);
  const expected = { id: "composio:gmail:message:184abc", body: { type: "email.received", data: {
    source: "gmail", messageId: "184abc", threadId: "184def",
  } } };
  assert.deepEqual(captured, [expected, expected]);
});

test("Composio reports a retryable failure and falls back to the delivery identity", async (t) => {
  const captured = captureFetch(t, 503);
  const noIdentifiers = { ...gmailDelivery, data: { body: "private body" } };
  assert.equal((await worker.fetch(composioRequest(noIdentifiers), composioSettings)).status, 503);
  assert.deepEqual(captured, [{
    id: "composio:gmail:delivery:msg_event_1", body: { type: "email.received", data: { source: "gmail" } },
  }]);
});
