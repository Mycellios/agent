import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  ApnsLiveActivitySender,
  apnsConfigFromEnv,
  apnsProviderToken,
  buildTurnActivityPush,
  turnActivityPhase,
  turnActivityState,
} from "./live-activity-push.js";

const now = new Date("2026-11-28T12:00:00.000Z");
const seconds = now.getTime() / 1000;
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const config = {
  teamId: "ABCDE12345",
  keyId: "KEY1234567",
  privateKey,
  bundleId: "com.mycellios.agent",
  production: false,
};

describe("turn activity state", () => {
  it("maps run statuses and ignores unknown ones", () => {
    expect(turnActivityPhase("running")).toBe("working");
    expect(turnActivityPhase("waiting_input")).toBe("waiting");
    expect(turnActivityPhase("completed")).toBe("done");
    expect(turnActivityPhase("cancelled")).toBe("stopped");
    expect(turnActivityPhase("mystery")).toBeNull();
  });

  it("keeps lock-screen text generic when previews are private", () => {
    const shown = turnActivityState({
      status: "running",
      line: "Reading invoices.pdf",
      startedAt: now,
      privatePreview: false,
    });
    expect(shown).toEqual({ phase: "working", line: "Reading invoices.pdf", startedAt: seconds });
    const hidden = turnActivityState({
      status: "running",
      line: "Reading invoices.pdf",
      startedAt: now,
      privatePreview: true,
    });
    expect(hidden?.line).toBe("Working…");
  });

  it("bounds the line and carries the ask only while waiting", () => {
    const long = turnActivityState({
      status: "waiting_input",
      line: "x".repeat(500),
      startedAt: now,
      askId: "m1",
      privatePreview: false,
    });
    expect(Array.from(long!.line)).toHaveLength(120);
    expect(long?.askId).toBe("m1");
    expect(
      turnActivityState({ status: "running", startedAt: now, askId: "m1", privatePreview: false })
        ?.askId,
    ).toBeUndefined();
  });

  it("offers a waiting question's answers only with previews, keeping its ids either way", () => {
    const question = {
      status: "waiting_input",
      startedAt: now,
      askId: "m1",
      runId: "r1",
      taskThread: true,
      actions: [
        { id: "yes", label: "Yes, book the flight" },
        { id: "no", label: "No" },
        { id: "", label: "Broken" },
        { id: "later", label: "  " },
        ...["a", "b", "c"].map((id) => ({ id, label: id.repeat(60) })),
      ],
    };
    const shown = turnActivityState({ ...question, privatePreview: false })!;
    expect(shown).toMatchObject({ askId: "m1", runId: "r1", taskThread: true });
    expect(shown.actions?.map((action) => action.id)).toEqual(["yes", "no", "a", "b"]);
    expect(Array.from(shown.actions![2]!.label)).toHaveLength(40);
    const hidden = turnActivityState({ ...question, privatePreview: true })!;
    expect(hidden).toMatchObject({ askId: "m1", runId: "r1", taskThread: true, line: "Needs your answer" });
    expect(hidden.actions).toBeUndefined();
    expect(JSON.stringify(hidden)).not.toContain("flight");
    // Without its run the answer could not reach threads/answer, so no buttons are offered.
    expect(turnActivityState({ ...question, runId: undefined, privatePreview: false })!.actions).toBeUndefined();
    expect(turnActivityState({ ...question, status: "running", privatePreview: false })).not.toHaveProperty("runId");
  });
});

describe("live activity payloads", () => {
  const state = { phase: "working" as const, line: "Searching", startedAt: seconds };

  it("sends routine progress at low priority to the liveactivity topic", () => {
    const push = buildTurnActivityPush({
      event: "update",
      state,
      bundleId: "com.mycellios.agent",
      now,
    });
    expect(push.headers).toMatchObject({
      "apns-push-type": "liveactivity",
      "apns-topic": "com.mycellios.agent.push-type.liveactivity",
      "apns-priority": "5",
    });
    expect(push.payload.aps).toEqual({
      timestamp: seconds,
      event: "update",
      "content-state": state,
      "stale-date": seconds + 900,
    });
  });

  it("ends with a dismissal date and an alert at high priority", () => {
    const push = buildTurnActivityPush({
      event: "end",
      state: { ...state, phase: "done", line: "Done" },
      bundleId: "com.mycellios.agent",
      now,
      alert: { title: "Researcher", body: "Finished" },
    });
    expect(push.headers["apns-priority"]).toBe("10");
    expect(push.payload.aps).toMatchObject({
      event: "end",
      "dismissal-date": seconds + 900,
      alert: { title: "Researcher", body: "Finished" },
    });
    expect(push.payload.aps["stale-date"]).toBeUndefined();
    expect(push.payload.aps.sound).toBe("default");
  });

  it("shows a quiet banner when asked for no sound", () => {
    const push = buildTurnActivityPush({
      event: "start",
      state,
      bundleId: "com.mycellios.agent",
      now,
      attributes: { botId: "b", threadId: "t", botName: "Mycellios" },
      alert: { title: "Mycellios", body: "Your Mico is working.", sound: false },
    });
    expect(push.payload.aps.alert).toEqual({ title: "Mycellios", body: "Your Mico is working." });
    expect(push.payload.aps.sound).toBeUndefined();
  });

  it("names the Swift attributes type for push-to-start", () => {
    const push = buildTurnActivityPush({
      event: "start",
      state,
      bundleId: "com.mycellios.agent",
      now,
      attributes: { botId: "b", threadId: "t", botName: "Researcher" },
    });
    expect(push.payload.aps).toMatchObject({
      "attributes-type": "TurnActivityAttributes",
      attributes: { botId: "b", threadId: "t", botName: "Researcher" },
    });
    expect(() =>
      buildTurnActivityPush({ event: "start", state, bundleId: "com.mycellios.agent", now }),
    ).toThrow(/attributes/);
  });
});

describe("APNs delivery", () => {
  it("signs an ES256 provider token APNs can verify", () => {
    const token = apnsProviderToken(config, now);
    const [header, claims, signature] = token.split(".");
    expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({
      alg: "ES256",
      kid: "KEY1234567",
    });
    expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toEqual({
      iss: "ABCDE12345",
      iat: seconds,
    });
    const valid = verify(
      "sha256",
      Buffer.from(`${header}.${claims}`),
      { key: createPublicKey(privateKey), dsaEncoding: "ieee-p1363" },
      Buffer.from(signature!, "base64url"),
    );
    expect(valid).toBe(true);
  });

  it("posts to the sandbox device path and asks to forget dead tokens", async () => {
    const transport = vi
      .fn()
      .mockResolvedValueOnce({ status: 200 })
      .mockResolvedValueOnce({ status: 410, reason: "Unregistered" });
    const sender = new ApnsLiveActivitySender(config, transport, () => now);
    const push = buildTurnActivityPush({
      event: "update",
      state: { phase: "working", line: "x", startedAt: seconds },
      bundleId: config.bundleId,
      now,
    });
    expect(await sender.send("ab".repeat(32), push)).toBe("sent");
    expect(transport.mock.calls[0]![0]).toMatchObject({
      origin: "https://api.sandbox.push.apple.com",
      path: `/3/device/${"ab".repeat(32)}`,
      headers: expect.objectContaining({
        "apns-push-type": "liveactivity",
        authorization: expect.stringMatching(/^bearer /),
      }),
    });
    expect(await sender.send("ab".repeat(32), push)).toBe("forget");
    expect(await sender.send("not a token", push)).toBe("forget");
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it("stays off unless explicitly configured with a P-256 key", () => {
    expect(apnsConfigFromEnv({})).toBeUndefined();
    expect(() => apnsConfigFromEnv({ MYCELLIOS_LIVE_ACTIVITY_PUSH: "1" })).toThrow(/needs/);
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const parsed = apnsConfigFromEnv({
      MYCELLIOS_LIVE_ACTIVITY_PUSH: "1",
      APNS_TEAM_ID: "ABCDE12345",
      APNS_KEY_ID: "KEY1234567",
      APNS_PRIVATE_KEY: pem,
      APNS_BUNDLE_ID: "com.mycellios.agent",
    });
    expect(parsed?.production).toBe(true);
  });
});
