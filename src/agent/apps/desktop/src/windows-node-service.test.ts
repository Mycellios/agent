import { describe, expect, it, vi } from "vitest";
import { stopWindowsNodeService } from "./windows-node-service.js";

describe("Windows contribution service shutdown", () => {
  it("does not elevate when the service is absent or stopped", async () => {
    const run = vi.fn<(script: string, timeout: number) => Promise<number>>().mockResolvedValue(0);
    await stopWindowsNodeService(run);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toContain("Get-Service -Name 'MycelliosNode'");
    expect(run.mock.calls[0]![0]).not.toContain("RunAs");
  });

  it("waits for a verified stop of the fixed service", async () => {
    const run = vi.fn<(script: string, timeout: number) => Promise<number>>()
      .mockResolvedValueOnce(1).mockResolvedValueOnce(0).mockResolvedValueOnce(0);
    await stopWindowsNodeService(run);
    expect(run).toHaveBeenCalledTimes(3);
    const approval = run.mock.calls[1]![0];
    expect(approval).toContain("-Verb RunAs");
    const encoded = /-EncodedCommand ([A-Za-z0-9+/=]+)/.exec(approval)?.[1];
    expect(Buffer.from(encoded!, "base64").toString("utf16le")).toContain("Get-Service -Name 'MycelliosNode'");
    expect(run.mock.calls[2]![0]).toBe(run.mock.calls[0]![0]);
  });

  it("keeps Desktop's quit pending when approval is cancelled and the node is still active", async () => {
    const run = vi.fn<(script: string, timeout: number) => Promise<number>>()
      .mockResolvedValueOnce(1).mockRejectedValueOnce(new Error("cancelled")).mockResolvedValueOnce(1);
    await expect(stopWindowsNodeService(run)).rejects.toThrow("still running");
  });

  it("treats a failed initial query as unknown and avoids elevation", async () => {
    const run = vi.fn<(script: string, timeout: number) => Promise<number>>().mockResolvedValue(2);
    await expect(stopWindowsNodeService(run)).rejects.toThrow("status");
    expect(run).toHaveBeenCalledTimes(1);
  });
});
