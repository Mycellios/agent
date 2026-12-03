import { describe, expect, it } from "vitest";
import { RendererInterception, keepsRendererInterception } from "./renderer-interception.js";

const ORIGIN = "https://www.mycellios.com";

function harness(basePath = "/agent") {
  const calls: string[] = [];
  const interception = new RendererInterception({
    handle: () => calls.push("handle"),
    unhandle: () => calls.push("unhandle"),
  }, ORIGIN, basePath);
  return { calls, interception };
}

describe("keepsRendererInterception", () => {
  it("keeps renderer pages and leaves sign-in and other sites to the network", () => {
    expect(keepsRendererInterception(`${ORIGIN}/agent`, ORIGIN, "/agent")).toBe(true);
    expect(keepsRendererInterception(`${ORIGIN}/agent/app?x=1`, ORIGIN, "/agent")).toBe(true);
    expect(keepsRendererInterception(`${ORIGIN}/oauth/consent?authorization_id=a`, ORIGIN, "/agent")).toBe(false);
    expect(keepsRendererInterception(`${ORIGIN}/agentx`, ORIGIN, "/agent")).toBe(false);
    expect(keepsRendererInterception("https://accounts.google.com/o/oauth2/auth", ORIGIN, "/agent")).toBe(false);
  });

  it("ignores pages without a network origin", () => {
    expect(keepsRendererInterception("about:blank", ORIGIN, "/agent")).toBe(true);
    expect(keepsRendererInterception("not a url", ORIGIN, "/agent")).toBe(true);
  });

  it("keeps every same-origin page when the renderer owns the whole origin", () => {
    expect(keepsRendererInterception("http://127.0.0.1:4000/login", "http://127.0.0.1:4000", "")).toBe(true);
    expect(keepsRendererInterception("https://accounts.google.com/", "http://127.0.0.1:4000", "")).toBe(false);
  });
});

describe("RendererInterception", () => {
  it("suspends during sign-in and resumes back in the renderer", () => {
    const { calls, interception } = harness();
    interception.observe(1, `${ORIGIN}/agent/app`);
    expect(calls).toEqual([]);
    interception.observe(1, `${ORIGIN}/oauth/consent`);
    interception.observe(1, `${ORIGIN}/oauth/consent?step=2`);
    expect(calls).toEqual(["unhandle"]);
    expect(interception.active).toBe(false);
    interception.observe(1, `${ORIGIN}/agent/auth/callback`);
    expect(calls).toEqual(["unhandle", "handle"]);
    expect(interception.active).toBe(true);
  });

  it("stays suspended while any tracked page is outside", () => {
    const { calls, interception } = harness();
    interception.observe(1, `${ORIGIN}/oauth/consent`);
    interception.observe(2, `${ORIGIN}/agent/app`);
    expect(calls).toEqual(["unhandle"]);
    interception.forget(1);
    expect(calls).toEqual(["unhandle", "handle"]);
  });

  it("never resumes after the cloud renderer recovery disabled it", () => {
    const { calls, interception } = harness();
    interception.disable();
    interception.observe(1, `${ORIGIN}/oauth/consent`);
    interception.observe(1, `${ORIGIN}/agent/app`);
    expect(calls).toEqual(["unhandle"]);
    expect(interception.active).toBe(false);
  });
});
