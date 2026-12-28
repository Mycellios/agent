import { createHmac } from "node:crypto";
import { expect, it, vi } from "vitest";
import { reserveVoiceWallet } from "./voice-wallet.js";

it("signs the account and cost, caps settlement and reuses the call id on retry", async () => {
  const calls: {id:string;usd?:string}[] = [];
  const transport = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer fixture");
    expect(headers.get("x-voice-signature")).toBe(createHmac("sha256","server")
      .update("Bearer fixture\n" + init?.body).digest("hex"));
    calls.push(JSON.parse(String(init?.body)));
    if (calls.length === 2) throw new Error("disconnect");
    return Response.json({micros: 10000});
  });
  const wallet = await reserveVoiceWallet("server","fixture",transport);
  await expect(wallet!.settle(undefined)).rejects.toThrow();
  await wallet!.settle(0.2);
  expect(calls.map(c => c.usd)).toEqual([undefined,"0.01","0.01"]);
  expect(new Set(calls.map(c => c.id)).size).toBe(1);
});
it("refuses an unfunded call without trying a different payer", async () => {
  expect(await reserveVoiceWallet("server","fixture",async () => new Response(null,{status:402}))).toBeNull();
});

it.each([
  [0.00012345678901234567, "0.000123456789012346"],
  [0.000001, "0.000001"],
  [1e-20, "0.000000000000000001"],
  [0, "0"],
] as const)("signs %s within the coordinator's 18 decimal places", async (cost, expected) => {
  const transport = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const { usd } = JSON.parse(String(init?.body));
    if (usd !== undefined) expect(usd).toBe(expected);
    return Response.json({ micros: usd === undefined ? 100000 : 0 });
  });
  const wallet = await reserveVoiceWallet("server", "fixture", transport);
  await wallet!.settle(cost);
  expect(transport).toHaveBeenCalledTimes(2);
});

it("binds Omni to its own signed endpoint and caps the final amount including the fee", async () => {
  const transport = vi.fn(async (url: unknown, init?: RequestInit) => {
    expect(String(url)).toMatch(/\/managed\/omni$/);
    expect(new Headers(init?.headers).get("x-voice-signature")).toBe(createHmac("sha256","server")
      .update("omni-v1\nBearer fixture\n"+init?.body).digest("hex"));
    const { usd } = JSON.parse(String(init?.body));
    if (usd) expect(usd).toBe("0.192307");
    return Response.json({micros:usd ? 200000 : 192307});
  });
  const wallet = await reserveVoiceWallet("server","fixture",transport,"omni");
  await wallet!.settle(1);
  expect(transport).toHaveBeenCalledTimes(2);
});

it.each([30, undefined, -1, 31, "30", 2.5])("negotiates a bounded duration from the opening receipt (%s)", async advertised => {
  const wallet = await reserveVoiceWallet("server", "fixture", async () =>
    Response.json({ micros: 1000, maxMinutes: advertised }));
  expect(wallet?.maxMinutes).toBe(advertised === 30 ? 30 : 15);
});
