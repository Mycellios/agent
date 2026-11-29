import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startHostComputerServer } from "./host-computer-server.js";
import { commandSandboxNetworkControl } from "./command-sandbox.js";

const token = "a".repeat(64);

describe("host computer command sandbox setting", () => {
  const cleanup: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    vi.unstubAllEnvs();
    for (const step of cleanup.splice(0).reverse()) await step();
  });
  async function start(commandSandbox?: { enabled: boolean; network: "allow" | "deny" }) {
    const root = mkdtempSync(path.join(tmpdir(), "mycellios-host-sandbox-"));
    const server = await startHostComputerServer({ root, token, hostname: "127.0.0.1", ...(commandSandbox ? { commandSandbox } : {}) });
    cleanup.push(() => rmSync(root, { recursive: true, force: true }), () => server.close());
    return server;
  }

  it("is unavailable and stays off without the qualification flag, even if a choice was stored", async () => {
    vi.stubEnv("MYCELLIOS_COMMAND_SANDBOX", "");
    const server = await start({ enabled: true, network: "deny" });
    const networkControl = commandSandboxNetworkControl();
    expect(server.commandSandbox()).toEqual({ available: false, enabled: false, network: "deny", networkControl });
    await expect(server.setCommandSandbox({ enabled: true, network: "allow" })).rejects.toThrow("not available");
    await server.setCommandSandbox({ enabled: false, network: "allow" });
    expect(server.commandSandbox()).toEqual({ available: false, enabled: false, network: "allow", networkControl });
  });

  it("follows the owner's choice behind the flag", async () => {
    vi.stubEnv("MYCELLIOS_COMMAND_SANDBOX", "1");
    const server = await start();
    const networkControl = commandSandboxNetworkControl();
    expect(server.commandSandbox()).toEqual({ available: true, enabled: false, network: "allow", networkControl });
    await server.setCommandSandbox({ enabled: true, network: "allow" });
    expect(server.commandSandbox()).toEqual({ available: true, enabled: true, network: "allow", networkControl });
    if (networkControl) {
      await server.setCommandSandbox({ enabled: true, network: "deny" });
      expect(server.commandSandbox().network).toBe("deny");
    } else {
      // A block this PC cannot enforce is refused rather than saved and ignored.
      await expect(server.setCommandSandbox({ enabled: true, network: "deny" })).rejects.toThrow("cannot block network");
      expect(server.commandSandbox().network).toBe("allow");
    }
    await server.setCommandSandbox({ enabled: false, network: "allow" });
    expect(server.commandSandbox().enabled).toBe(false);
  });

  it("lets a stored network block that this PC cannot enforce be turned off", async () => {
    vi.stubEnv("MYCELLIOS_COMMAND_SANDBOX", "1");
    const server = await start({ enabled: true, network: "deny" });
    expect(server.commandSandbox()).toMatchObject({ enabled: true, network: "deny" });
    await server.setCommandSandbox({ enabled: true, network: "allow" });
    expect(server.commandSandbox()).toMatchObject({ enabled: true, network: "allow" });
  });
});
