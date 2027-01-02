import assert from "node:assert/strict";

// Used by both the standalone model socket and the signed assignment executor.
export function ataulaControls({ app, sha, checks }) {
  assert(app === "ataula-api" && typeof sha === "string" && /^[a-f0-9]{40}$/.test(sha));
  assert(Array.isArray(checks) && checks.length === 2);
  const endpoint = (path) => {
    const check = checks.find((item) => item.name === `health /api/v1/${path}`);
    assert(check?.kind === "health" && check.viewport === null);
    return check;
  };
  const health = endpoint("health");
  const ready = endpoint("ready");
  const passed = (check) => check.status === "passed" && check.httpStatus === 200;
  return {
    health: passed(health),
    readiness: passed(ready),
    revision: health.observedRevision === sha && ready.observedRevision === sha,
  };
}

export function verifyAtaulaDecision(decision, challenge, expected) {
  assert(expected && decision.challenge === challenge);
  assert.deepStrictEqual(decision.controls, expected);
  assert(
    decision.verdict === "failed" ||
      (decision.verdict === "passed" && Object.values(expected).every(Boolean)),
  );
}
