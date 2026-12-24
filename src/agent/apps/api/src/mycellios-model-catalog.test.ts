import { describe, expect, it, vi } from "vitest";
import { readMycelliosChatModels } from "./mycellios-model-catalog.js";

describe("Mycellios account chat catalog", () => {
  it("refreshes expired owned metadata once and rereads enabled models without admitting inventory", async () => {
    const pricing = { currency: "credits", unit: "token", serviceFeeBasisPoints: 400, input: "0.000001", output: "0.000002" };
    const model = { id: "mycellios/managed/antseed/gpt-4o-mini", modality: "text", processing: "external", pricing };
    const transport = vi.fn()
      .mockResolvedValueOnce(Response.json({ data: [{ ...model, available: false, reason: "ready" }] }))
      .mockResolvedValueOnce(Response.json({ data: [{ id: "must-not-admit-inventory", available: true }] }))
      .mockResolvedValueOnce(Response.json({ data: [{ ...model, available: true }] }));
    const result = await readMycelliosChatModels("owned-key", { fetch: transport, credentialId: "owned" });
    expect(result.map(m => m.id)).toEqual([model.id]);
    expect(result[0]?.credentialIds).toEqual(["owned"]);
    expect(transport.mock.calls.map(([url]) => String(url))).toEqual([
      "https://www.mycellios.com/v1/models", "https://www.mycellios.com/v1/managed/catalog", "https://www.mycellios.com/v1/models",
    ]);
    for (const [, init] of transport.mock.calls) {
      expect(init).toMatchObject({ method: "GET", redirect: "error", cache: "no-store" });
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer owned-key");
    }
  });
  it("keeps native capacity and refuses expired external prices when metadata refresh fails", async () => {
    const transport = vi.fn().mockResolvedValueOnce(Response.json({ data: [
      { id: "native-chat", processing: "network", x_replicas: 1, x_pipelines: 0 },
      { id: "mycellios/managed/antseed/expired", processing: "external", available: false, reason: "ready" },
    ] })).mockResolvedValueOnce(new Response("unavailable", { status: 503 }));
    expect((await readMycelliosChatModels("owned-key", { fetch: transport })).map(m => m.id)).toEqual(["native-chat"]);
    expect(transport).toHaveBeenCalledTimes(2);
  });
  it("leaves out decision services and windows too small for a Mico turn", async () => {
    const transport = vi.fn(async () => Response.json({ data: [
      { id: "jev", processing: "network", task: "decision", supports_tools: false, context_length: 256, x_replicas: 0, x_pipelines: 1 },
      { id: "tiny-chat", processing: "network", context_length: 4096, x_replicas: 1, x_pipelines: 0 },
      { id: "legacy-jev", processing: "network", x_replicas: 1, x_pipelines: 0, context_length: 256 },
      { id: "native-chat", processing: "network", context_length: 32768, x_replicas: 1, x_pipelines: 0 },
    ] }));
    expect((await readMycelliosChatModels("owned-key", { fetch: transport })).map(m => m.id)).toEqual(["native-chat"]);
  });
  it("reports the coordinator's context window only when it is a usable figure", async () => {
    const transport = vi.fn(async () => Response.json({ data: [
      { id: "small-chat", processing: "network", context_length: 16384, x_replicas: 1, x_pipelines: 0 },
      { id: "roomy-chat", processing: "network", context_length: 131072, x_replicas: 1, x_pipelines: 0 },
      { id: "silent-chat", processing: "network", x_replicas: 1, x_pipelines: 0 },
      { id: "odd-chat", processing: "network", context_length: 12345.5, x_replicas: 1, x_pipelines: 0 },
    ] }));
    const byId = new Map((await readMycelliosChatModels("owned-key", { fetch: transport })).map(m => [m.id, m]));
    expect(byId.get("small-chat")?.contextWindow).toBe(16384);
    expect(byId.get("roomy-chat")?.contextWindow).toBe(131072);
    expect(byId.get("silent-chat")).not.toHaveProperty("contextWindow");
    expect(byId.get("odd-chat")).not.toHaveProperty("contextWindow");
  });
  it("does not refresh or enable services excluded by their cost contract", async () => {
    const transport = vi.fn(async () => Response.json({ data: [
      { id: "mycellios/managed/antseed/unqualified", processing: "external", available: false, reason: "cost_contract_not_qualified" },
    ] }));
    expect(await readMycelliosChatModels("owned-key", { fetch: transport })).toEqual([]);
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it("puts available distributed models before AntSeed, regardless of the upstream order", async () => {
    const entries = await readMycelliosChatModels("fixture", { fetch: vi.fn(async () => Response.json({ data: [
      { id: "mycellios/managed/antseed/deepseek-v4-flash", name: "DeepSeek", modality: "text", processing: "external", task: "chat",
        pricing: { currency: "credits", unit: "token", serviceFeeBasisPoints: 400, input: "0.000001", output: "0.000002" } },
      { id: "network-chat", name: "Network chat", processing: "network", x_replicas: 1, x_pipelines: 0 },
    ] })) });
    expect(entries.map(entry => entry.id)).toEqual(["network-chat", "mycellios/managed/antseed/deepseek-v4-flash"]);
  });
  it("excludes tool-less browser demos while retaining available managed agent models", async () => {
    const entries = await readMycelliosChatModels("fixture", { fetch: vi.fn(async () => Response.json({ data: [
      { id: "gpt2", name: "GPT-2 · 124M · Browser", task: "chat", supports_tools: false, available: true },
      { id: "mycellios/managed/antseed/deepseek-v4-flash", modality: "text", processing: "external", task: "chat", supports_tools: true,
        pricing: { currency: "credits", unit: "token", serviceFeeBasisPoints: 400, input: "0.000001", output: "0.000002" } },
    ] })) });
    expect(entries.map(entry => entry.id)).toEqual(["mycellios/managed/antseed/deepseek-v4-flash"]);
  });
  it("shows zero Credits only for all-zero prices, keeps fixed fees visible and excludes unqualified services",async()=>{
    const pricing={currency:"credits",unit:"token",serviceFeeBasisPoints:400,input:"0",output:"0",request:"0"};
    const entries=await readMycelliosChatModels("fixture",{fetch:vi.fn(async()=>Response.json({data:[
      {id:"mycellios/managed/vendor/free",modality:"text",processing:"external",pricing},
      {id:"mycellios/managed/vendor/request",modality:"text",processing:"external",pricing:{...pricing,request:"0.21944"}},
      {id:"mycellios/managed/vendor/unqualified",modality:"text",processing:"external",pricing,available:false},
      {id:"mycellios/managed/vendor/embedding",modality:"embeddings",processing:"external",pricing},
    ]}))});
    expect(entries).toHaveLength(2);expect(entries[0]?.billing).toContain("0 Credits");
    expect(entries[1]?.billing).toContain("0.21944 Credits / request");expect(entries[1]?.billing).not.toContain("0 Credits");
    expect(entries[1]?.mycelliosPricing?.request).toBe("0.21944");
  });
  it("shows the full combined catalog under Mycellios and trusts explicit chat metadata instead of name guesses",async()=>{
    const pricing={currency:"credits",unit:"token",serviceFeeBasisPoints:400,input:"0.00000104",output:"0.00000208"};
    const rows=Array.from({length:160},(_,i)=>({id:`mycellios/managed/vendor/model-${i}`,name:`Model ${i}`,modality:"text",processing:"external",task:"chat",pricing}));
    const entries=await readMycelliosChatModels("fixture",{credentialId:"owned",fetch:vi.fn(async()=>Response.json({data:[
      {id:"native-chat",processing:"network",x_replicas:1,x_pipelines:0},...rows,
      {id:"mycellios/managed/vendor/audio-research",name:"Research",modality:"text",processing:"external",task:"chat",pricing},
      {id:"mycellios/managed/vendor/mixed",modality:"image",processing:"external",task:"chat",pricing},
    ]}))});
    expect(entries).toHaveLength(162);expect(entries.every(m=>m.providerName==="Mycellios")).toBe(true);
    expect(entries.some(m=>m.label==="Research")).toBe(true);expect(entries.some(m=>m.id.endsWith("/mixed"))).toBe(false);
    expect(entries.every(m=>m.credentialIds?.includes("owned"))).toBe(true);
  });
  it("lists live chat models under Credit funding without inference or credential creation", async () => {
    const transport = vi.fn(async () =>
      Response.json({
        data: [
          { id: "qwen3-8b", name: "Qwen3 8B", recommended: true, x_replicas: 0, x_pipelines: 1 },
          { id: "qwen3-8b" },
          { id: "qwen3-14b", available: false },
          { id: "qwen3-32b", creditEligible: false },
          { id: "qwen3-4b", x_replicas: 0, x_pipelines: 0 },
          { id: "qwen3-embedding-4b" },
          { id: "kokoro" },
            { id: "mycellios-whisper-small", task: "transcription" },
          { id: "ltx-video" },
          { id: "unrelated", task: "speech" },
        ],
      }),
    );
    const result = await readMycelliosChatModels("account-key", {
      fetch: transport,
      credentialId: "owned",
    });
    expect(result).toEqual([
      {
        provider: "openai-compatible",
        providerName: "Mycellios",
        id: "qwen3-8b",
        label: "Qwen3 8B",
        live: true,
        billing: "Uses your Mycellios credits",
        recommended: true,
        credentialIds: ["owned"],
      },
    ]);
    expect(transport).toHaveBeenCalledTimes(1);
    const [url, init] = transport.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toBe("https://www.mycellios.com/v1/models");
    expect(init).toMatchObject({ method: "GET", redirect: "error", cache: "no-store" });
    expect(new Headers(init.headers).get("x-mycellios-funding")).toBe("contribution-credits");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer account-key");
  });
  it.each([401, 403, 429, 503])("fails closed for an unavailable catalog (%s)", async (status) => {
    await expect(
      readMycelliosChatModels("private", {
        fetch: vi.fn(async () => new Response("private upstream", { status })),
      }),
    ).rejects.toThrow("temporarily unavailable");
  });
  it("accepts an empty catalog without inventing a default", async () => {
    expect(
      await readMycelliosChatModels("key", {
        fetch: vi.fn(async () => Response.json({ data: [] })),
      }),
    ).toEqual([]);
  });
  it("shows managed models as Mycellios with final prices, while preserving external processing", async () => {
    const pricing = { currency: "credits", unit: "token", serviceFeeBasisPoints: 400, input: "0.00000104", output: "0.00000208" };
    const entries = await readMycelliosChatModels("account", { fetch: vi.fn(async () => Response.json({ data: [
      { id: "mycellios/managed/vendor/text", name: "Text model", processing: "external", pricing, x_replicas: 0, x_pipelines: 0 },
      { id: "mycellios/managed/vendor/unpriced", processing: "external" },
      { id: "mycellios/managed/vendor/video", processing: "external", pricing, task: "video" },
    ] })) });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ providerName: "Mycellios", label: "Text model", mycelliosProcessing: "external", mycelliosPricing: pricing,
      billing: "Credits / 1M tokens · Input 1.04 · Output 2.08 · 4% included" });
    expect(JSON.stringify(entries)).not.toContain("OpenRouter");
  });
  it("never rounds a nonzero managed catalog price down to free", async () => {
    const entries = await readMycelliosChatModels("account", { fetch: vi.fn(async () => Response.json({ data: [
      { id: "mycellios/managed/vendor/tiny", processing: "external", pricing: {
        currency: "credits", unit: "token", serviceFeeBasisPoints: 400, input: "0.000000000000000001", output: "0" } },
    ] })) });
    expect(entries[0]?.billing).toContain("Input 0.000000000001");
  });
  it("shows a native price bound without applying the external service markup", async () => {
    const entries = await readMycelliosChatModels("account", { fetch: vi.fn(async () => Response.json({ data: [
      { id: "native-text", processing: "network", x_replicas: 1, x_pipelines: 0, pricing: {
        currency: "credits", unit: "token", estimate: "maximum", serviceFeeBasisPoints: 0, input: "0.000001", output: "0.000002" } },
    ] })) });
    expect(entries[0]).toMatchObject({ mycelliosProcessing: "network", billing: "Credits / 1M tokens · Input up to 1 · Output up to 2" });
    expect(entries[0]?.billing).not.toContain("4%");
  });
  it("does not invent an external service fee for native fixed pricing", async () => {
    const entries = await readMycelliosChatModels("account", { fetch: vi.fn(async () => Response.json({ data: [
      { id: "native-text", processing: "network", pricing: {
        currency: "credits", unit: "token", serviceFeeBasisPoints: 0, input: "0", output: "0", request: "0.01" } },
    ] })) });
    expect(entries[0]?.billing).toBe("0.01 Credits / request");
  });
});

it("allows only the exact zero-cost managed free route for Dev credentials", async () => {
  const pricing = { currency: "credits", unit: "token", serviceFeeBasisPoints: 400, input: "0", output: "0" };
  const free = { id: "mycellios/managed/free", processing: "external", modality: "text", creditEligible: true, pricing };
  const fetch = vi.fn(async () => Response.json({ data: [
    { ...free, id: "mycellios/managed/other" }, { ...free, pricing: { ...pricing, request: "0.0000001" } },
    { ...free, pricing: null }, { ...free, processing: "network" }, { ...free, creditEligible: false },
    { ...free, name: "Only this" },
  ] }));
  const result = await readMycelliosChatModels("myc_dev_fixture", { fetch });
  expect(result.map(row => row.label)).toEqual(["Only this"]);
});
