import { describe, expect, it, vi } from "vitest";
import { probePairedAntseedCatalog } from "./paired-antseed-catalog.js";

describe("paired Desktop AntSeed catalog", () => {
  it("sends the key only to the fixed loopback catalog and returns bounded model metadata", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      data: [
        { id: "chat", type: "text", context_length: 65536 },
        { id: "image", type: "image" },
      ],
    }));

    await expect(probePairedAntseedCatalog("fixture-key", undefined, request))
      .resolves.toEqual([{ id: "chat", contextWindow: 65536 }]);
    expect(request).toHaveBeenCalledTimes(1);
    const [url, options] = request.mock.calls[0]!;
    expect(String(url)).toBe("http://127.0.0.1:8379/v1/models?type=text");
    expect(new Headers(options?.headers).get("authorization")).toBe("Bearer fixture-key");
    expect(options?.redirect).toBe("error");
  });

  it("returns a fixed authentication error without forwarding the gateway response", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response("private details", { status: 401 }));
    await expect(probePairedAntseedCatalog("fixture-key", undefined, request))
      .rejects.toThrow("AntSeed rejected the gateway key.");
  });

  it("refuses a malformed catalog containing an oversized model id", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
      data: [{ id: "x".repeat(4096), type: "text" }],
    }));
    await expect(probePairedAntseedCatalog("fixture-key", undefined, request))
      .rejects.toThrow("Could not read the AntSeed catalog on this Desktop.");
  });
});
