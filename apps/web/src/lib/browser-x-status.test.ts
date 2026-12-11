import { describe, expect, it } from "vitest";
import { parseBrowserXMessage } from "./browser-x-status";

const EXTENSION = "chrome-extension://bnbdbnbloaeblmjpoknddcffkmpfhmgg";
const parent = {};
const message = (data: unknown, origin = EXTENSION, source: unknown = parent) => parseBrowserXMessage({ data, origin, source } as never, parent);

describe("browser X status", () => {
  it("reads the panel's report", () => {
    expect(message({ type: "mycellios:browser-x-status", granted: false, ready: false })).toEqual({ kind: "needs-access" });
    expect(message({ type: "mycellios:browser-x-status", granted: true, ready: true })).toEqual({ kind: "ready" });
    expect(message({ type: "mycellios:browser-x-status", granted: true, ready: false, reason: "no-x-agent" })).toEqual({ kind: "blocked", reason: "no-x-agent" });
    expect(message({ type: "mycellios:browser-x-status", granted: true, ready: false, reason: "no-model" })).toEqual({ kind: "blocked", reason: "no-model" });
    expect(message({ type: "mycellios:browser-x-status", granted: true, ready: false, reason: "odd" })).toEqual({ kind: "blocked", reason: "server-failed" });
  });

  it("ignores other senders, other origins and malformed messages", () => {
    expect(message({ type: "mycellios:browser-x-status", granted: true, ready: true }, "https://evil.example")).toBeNull();
    expect(message({ type: "mycellios:browser-x-status", granted: true, ready: true }, EXTENSION, {})).toBeNull();
    expect(message({ type: "other", granted: true })).toBeNull();
    expect(message({ type: "mycellios:browser-x-status", granted: "yes" })).toBeNull();
    expect(message("mycellios:browser-x-status")).toBeNull();
  });
});
