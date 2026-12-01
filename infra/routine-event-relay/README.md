# Email replies and paid invoices

Ask a Mico in its direct chat to create a signed routine for email replies or Stripe invoices. Copy the URL and reveal the secret from its webhook card. The routine still needs a configured source. Its old schedule can stay active while the new route is being tested.

Deploy [worker.mjs](worker.mjs) as a dedicated Cloudflare Worker per routine. Set `MYCELLIOS_ROUTINE_URL` to the exact URL from the card and store `MYCELLIOS_ROUTINE_SECRET` as a Worker secret. The two supported sources use separate Workers and signing credentials.

## Email replies

Set `EMAIL_RECIPIENT` to a dedicated address and create a Cloudflare Email Routing rule for that exact recipient that sends to the Worker. Route a copy of the relevant mailbox replies to this address and keep the original in the mailbox. Preserve `Message-ID` and `In-Reply-To` in the routed copy. A reply with both headers produces an `email.reply` event containing the envelope sender and recipient, the visible From header, the two identifiers, and the subject. The routine can use an authorized mailbox connection to look up the original by Message-ID if it needs the body. The relay reads only the SMTP envelope and the headers listed above. A fresh message or a reply missing those headers is skipped. A transient delivery error propagates to SMTP so the mail server can retry.

Email headers identify a likely reply. Filter by the expected mailbox or thread where appropriate, and use the existing Mico approvals for sensitive actions. Delivery depends on the mail routing rule.

## Stripe invoices

Store the endpoint signing secret in `STRIPE_WEBHOOK_SECRET`. Set `STRIPE_MODE` to `test` or `live` to match the dashboard mode. Create a Stripe snapshot event destination for `invoice.paid` at the Worker's `/stripe` path. The Worker verifies Stripe's signature against the raw request, checks the invoice status and mode, and sends only the invoice ID, status, and mode to the routine. It uses the same delivery ID for an invoice in the same mode, including retries.

## Verify the connection

Send one actual matching message or generate one paid invoice in Stripe test mode. Confirm that the routine history shows the delivery and its own run completes. Resend the same Stripe event or redeliver the same message to confirm a single run. Once the replacement is verified, pause the previous poll explicitly. An ignored event can have a successful transport response, so use routine history to confirm it ran.

Run the relay fixtures with `node --test infra/routine-event-relay/worker.test.mjs` from the Agent workspace.
