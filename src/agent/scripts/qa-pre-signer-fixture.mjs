// Ephemeral, one-shot IPC fixture. No key import/export or network listener.

import { strict as assert } from "node:assert";
import { generateKeyPairSync, sign, verify } from "node:crypto";

const role = process.argv[2];
assert(role === "issuer" || role === "mico");
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const key = publicKey.export({ format: "pem", type: "spki" });
process.once("message", ({ reservation: r, reviewerKey }) => {
  assert.equal(key, role === "issuer" ? r.issuerKey : reviewerKey);
  assert.equal(r.environment, "PRE");
  assert.notEqual(r.issuerKey, reviewerKey);
  process.once("message", ({ claim: c, signature }) => {
    for (const field of ["environment", "userId", "spaceId", "challenge", "reviewer"])
      assert.equal(c[field], r[field]);
    assert.equal(c.reviewerKey, reviewerKey);
    const now = Date.now();
    assert(
      Date.parse(r.createdAt) <= Date.parse(c.issuedAt) &&
        Date.parse(c.issuedAt) <= now &&
        now < Date.parse(r.deadline),
    );
    assert(now < Date.parse(c.expiresAt) && Date.parse(c.expiresAt) <= Date.parse(r.identityLimit));
    const bytes = (domain) =>
      Buffer.from(
        JSON.stringify([
          domain,
          c.environment,
          c.userId,
          c.spaceId,
          c.reviewer,
          c.reviewerKey,
          c.challenge,
          c.issuedAt,
          c.expiresAt,
        ]),
      );
    if (role === "mico")
      assert(
        verify(
          null,
          bytes("qa-pre-mico-identity-v1"),
          r.issuerKey,
          Buffer.from(signature, "base64"),
        ),
      );
    const domain = role === "issuer" ? "qa-pre-mico-identity-v1" : "qa-pre-mico-possession-v1";
    process.send(sign(null, bytes(domain), privateKey).toString("base64"), () =>
      process.disconnect(),
    );
  });
});
process.send(key);
