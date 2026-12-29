import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ComputerRef, SandboxProvider } from "@mycellios/adapter-kit";
import type { PrismaClient } from "@mycellios/db";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { ComputerBrowserProvider } from "./computer-browser.js";
import { ComputerUpdatingError, DesktopUnreachableError } from "./computer-errors.js";
import { DesktopSandboxProvider } from "./desktop-sandbox.js";
import { DockerSandboxProvider } from "./docker-sandbox.js";
import { FakeSandboxProvider } from "./fake-sandbox.js";
import { createRunSandbox, HostAwareSandbox, sandboxKindForBot } from "./host-aware-sandbox.js";
import { HostComputerSandbox } from "./host-computer-sandbox.js";

const ctx = {
  operationId: "1",
  traceId: "1",
  spaceId: "w",
  userId: "u",
  signal: new AbortController().signal,
};

describe("host-aware sandbox", () => {
  const hostRoot = mkdtempSync(path.join(tmpdir(), "rakazo-host-root-"));

  afterAll(() => {
    rmSync(hostRoot, { recursive: true, force: true });
  });

  afterEach(() => vi.restoreAllMocks());

  it("checks remote replacement admission without applying it to a local PC", async () => {
    const isolated: SandboxProvider = new FakeSandboxProvider();
    isolated.checkReplacement = vi.fn().mockRejectedValue(new Error("held"));
    const sandbox = new HostAwareSandbox(isolated, new FakeSandboxProvider(), async () => true);
    const ref = { id: "machine", providerRef: "machine", botId: "bot" };
    await sandbox.checkReplacement({ ...ref, kind: "desktop" }, ctx);
    await expect(sandbox.checkReplacement({ ...ref, kind: "boat" }, ctx)).rejects.toThrow("held");
    expect(isolated.checkReplacement).toHaveBeenCalledTimes(1);
  });

  it("keeps an explicitly isolated Mico off Desktop before and after reconnect", async () => {
    const isolated: SandboxProvider = new FakeSandboxProvider();
    isolated.isRunning = vi.fn(async () => true);
    const host = new FakeSandboxProvider();
    vi.spyOn(host, "describe").mockReturnValue({ ...host.describe(), id: "desktop" });
    const provisionHost = vi.spyOn(host, "provision").mockRejectedValue(new Error("Local PC must not be used"));
    let connected = false;
    const sandbox = new HostAwareSandbox(isolated, host, async () => connected);
    const pinned = { ...ctx, isolatedWorkspace: true };
    const first = await sandbox.provision({ botId: "iso-first", homePath: "/unused", providerKind: "fake" }, pinned);
    await sandbox.writeFile(first, { path: "notes.txt", content: new TextEncoder().encode("first only") }, pinned);
    connected = true;
    expect(await sandbox.provisionKind(pinned)).toBe("fake");
    expect(await sandbox.isRunning(first, pinned)).toBe(true);
    const resumed = await sandbox.provision({ botId: "iso-first", homePath: "/unused", providerKind: "fake", providerRef: first.providerRef }, pinned);
    expect(resumed.providerRef).toBe(first.providerRef);
    const second = await sandbox.provision({ botId: "iso-second", homePath: "/unused", providerKind: "fake" }, pinned);
    await expect(sandbox.readFile(second, "notes.txt", pinned)).rejects.toThrow("not found");
    expect(new TextDecoder().decode(await sandbox.readFile(first, "notes.txt", pinned))).toBe("first only");
    expect(provisionHost).not.toHaveBeenCalled();
    await expect(sandbox.provision({ botId: "legacy", homePath: "/unused" }, ctx)).rejects.toThrow("Local PC must not be used");
    expect(provisionHost).toHaveBeenCalledOnce();
  });

  it("never falls back to backend execution when the native connection is missing", async () => {
    const provision = vi.spyOn(DesktopSandboxProvider.prototype, "provision");
    const sandbox = createRunSandbox("docker", {
      prisma: {
        deploymentSettings: { findUnique: vi.fn(async () => ({ computerHost: "this-mac" })) },
      } as unknown as PrismaClient,
    });
    await expect(sandbox.provision({ botId: "host", homePath: "/unused" }, ctx)).rejects.toThrow(
      "requires the desktop app",
    );
    expect(provision).not.toHaveBeenCalled();
  });

  it("refuses an old host reference once the deployment switches back to Docker", async () => {
    const host = new DesktopSandboxProvider();
    const execute = vi.spyOn(host, "execute");
    const sandbox = new HostAwareSandbox(new FakeSandboxProvider(), host, async () => false);
    const computer: ComputerRef = {
      id: "old-host",
      botId: "host",
      kind: "desktop",
      providerRef: "old-host",
    };
    const attempt = async () => {
      for await (const _event of sandbox.execute(computer, { argv: ["echo", "no"] }, ctx)) {
      }
    };
    await expect(attempt()).rejects.toThrow("disabled");
    expect(execute).not.toHaveBeenCalled();
  });

  it("exposes and routes page commands through the production Docker wrapper", async () => {
    const result = {
      ok: true,
      url: "https://example.test",
      title: "Page",
      tree: "Page",
      elements: [],
    };
    const pageBrowser = vi
      .spyOn(DockerSandboxProvider.prototype, "pageBrowser")
      .mockResolvedValue(result);
    const sandbox = createRunSandbox("docker", {
      prisma: { deploymentSettings: { findUnique: vi.fn() } } as unknown as PrismaClient,
    });
    const browser = new ComputerBrowserProvider({ sandbox });
    const computer: ComputerRef = {
      id: "computer",
      providerRef: "computer",
      botId: "home",
      kind: "docker",
    };
    expect(browser.describe().capabilities.page).toBe(true);
    expect(await browser.snapshot(computer, {}, ctx)).toMatchObject({
      title: "Page",
      tree: "Page",
    });
    expect(pageBrowser).toHaveBeenCalledWith(computer, { command: "snapshot" }, ctx);

    pageBrowser.mockClear();
    const hostResult = await browser.snapshot({ ...computer, kind: "desktop" }, {}, ctx);
    expect(hostResult.fallback).toBe("computer_act");
    expect(pageBrowser).not.toHaveBeenCalled();
  });

  it("exposes the browser tab view through the production Docker wrapper", async () => {
    const connectTabView = vi
      .spyOn(DockerSandboxProvider.prototype, "connectTabView")
      .mockResolvedValue({ url: "http://10.0.0.5:6080/tab.html" });
    const sandbox = createRunSandbox("docker", {
      prisma: { deploymentSettings: { findUnique: vi.fn() } } as unknown as PrismaClient,
    });
    const computer: ComputerRef = { id: "computer", providerRef: "computer", botId: "home", kind: "docker" };
    // The API offers the tab view only when the composed sandbox has it.
    expect(sandbox.connectTabView).toBeTypeOf("function");
    await expect(sandbox.connectTabView!(computer, { controlToken: "lease" }, ctx)).resolves.toEqual({
      url: "http://10.0.0.5:6080/tab.html",
    });
    expect(connectTabView).toHaveBeenCalledWith(computer, { controlToken: "lease" }, ctx);

    connectTabView.mockClear();
    await expect(
      sandbox.connectTabView!({ ...computer, kind: "desktop" }, { controlToken: "lease" }, ctx),
    ).rejects.toThrow("tab view is unavailable");
    expect(connectTabView).not.toHaveBeenCalled();
  });

  it("routes billing capability by computer kind rather than the current host setting", () => {
    const isolated: SandboxProvider = new FakeSandboxProvider();
    isolated.billsWhileRunning = vi.fn(() => true);
    const sandbox = new HostAwareSandbox(isolated, new DesktopSandboxProvider(), async () => true);
    const computer: ComputerRef = {
      id: "computer",
      providerRef: "computer",
      botId: "home",
      kind: "fake",
    };
    expect(sandbox.billsWhileRunning(computer)).toBe(true);
    expect(isolated.billsWhileRunning).toHaveBeenCalledWith(computer);
    expect(sandbox.billsWhileRunning({ ...computer, kind: "desktop" })).toBe(false);
    expect(isolated.billsWhileRunning).toHaveBeenCalledOnce();
    expect(new DockerSandboxProvider("http://supervisor.test", "test-token")).not.toHaveProperty(
      "billsWhileRunning",
    );
  });

  it("does not expose page commands when neither provider supports them", () => {
    const sandbox = new HostAwareSandbox(
      new FakeSandboxProvider(),
      new DesktopSandboxProvider(),
      async () => false,
    );
    expect(sandbox.pageBrowser).toBeUndefined();
  });

  it("lets this-mac cwd run under a host root", async () => {
    const desktop = new DesktopSandboxProvider({ hostRoots: [hostRoot] });
    const computer = await desktop.provision({ botId: "host", homePath: "/tmp/host-home" }, ctx);
    let code = 1;
    for await (const event of desktop.execute(
      computer,
      { argv: [process.execPath, "-e", "console.log('ok')"], cwd: hostRoot },
      ctx,
    )) {
      if (event.type === "exit") code = event.code;
    }
    expect(code).toBe(0);
    await desktop.destroy(computer, ctx);
  });

  it("still refuses paths outside home and host roots", async () => {
    const desktop = new DesktopSandboxProvider({ hostRoots: [hostRoot] });
    const computer = await desktop.provision({ botId: "deny", homePath: "/tmp/deny" }, ctx);
    let stderr = "";
    let code = 0;
    for await (const event of desktop.execute(
      computer,
      { argv: ["echo", "nope"], cwd: "/etc" },
      ctx,
    )) {
      if (event.type === "stderr") stderr += event.data;
      if (event.type === "exit") code = event.code;
    }
    expect(code).toBe(1);
    expect(stderr).toMatch(/outside this computer's home/i);
    await desktop.destroy(computer, ctx);
  });

  it("provisions on the host provider when enabled", async () => {
    const isolated = new FakeSandboxProvider();
    const host = new DesktopSandboxProvider();
    const sandbox = new HostAwareSandbox(isolated, host, async () => true);
    const computer = await sandbox.provision({ botId: "switch", homePath: "/tmp/switch" }, ctx);
    expect(computer.kind).toBe("desktop");
    await sandbox.destroy(computer, ctx);
  });

  it.each([
    [true, "desktop"],
    [false, "fake"],
  ])(
    "reports the kind it would provision without starting one (this-mac: %s)",
    async (hostEnabled, kind) => {
      const isolated = new FakeSandboxProvider();
      const provision = vi.spyOn(isolated, "provision");
      const sandbox = new HostAwareSandbox(
        isolated,
        new DesktopSandboxProvider(),
        async () => hostEnabled,
      );
      await expect(sandbox.provisionKind()).resolves.toBe(kind);
      expect(provision).not.toHaveBeenCalled();
    },
  );

  it("provisions on the isolated provider when this-mac is off", async () => {
    const isolated = new FakeSandboxProvider();
    const host = new DesktopSandboxProvider();
    const sandbox = new HostAwareSandbox(isolated, host, async () => false);
    const computer = await sandbox.provision({ botId: "iso", homePath: "/tmp/iso" }, ctx);
    expect(computer.kind).toBe("fake");
    await sandbox.destroy(computer, ctx);
  });
  it("keeps server work going when the PC check gets no answer, but holds PC work", async () => {
    const isolated = new FakeSandboxProvider();
    const unanswered = async (): Promise<boolean> => {
      throw new DesktopUnreachableError();
    };
    const sandbox = new HostAwareSandbox(isolated, new DesktopSandboxProvider(), unanswered);
    const computer = await sandbox.provision({ botId: "server", homePath: "/tmp/server" }, ctx);
    expect(computer.kind).toBe("fake");
    await expect(sandbox.isRunning(computer, ctx)).resolves.toBe(false);
    await sandbox.destroy(computer, ctx);
    await expect(
      sandbox.provision({ botId: "pc", homePath: "", providerKind: "desktop" }, ctx),
    ).rejects.toBeInstanceOf(DesktopUnreachableError);
    await expect(
      sandbox.isRunning({ id: "pc", kind: "desktop" } as ComputerRef, ctx),
    ).rejects.toBeInstanceOf(DesktopUnreachableError);
  });
  it("keeps server work going while the relay hands its PCs to a new version, and pauses PC work", async () => {
    const isolated = new FakeSandboxProvider();
    const handingOff = async (): Promise<boolean> => {
      throw new ComputerUpdatingError(false);
    };
    const sandbox = new HostAwareSandbox(isolated, new DesktopSandboxProvider(), handingOff);
    const onComputerUpdate = vi.fn();
    const computer = await sandbox.provision({ botId: "server", homePath: "/tmp/server" }, { ...ctx, onComputerUpdate });
    expect(computer.kind).toBe("fake");
    expect(onComputerUpdate).not.toHaveBeenCalled();
    await sandbox.destroy(computer, ctx);
    await expect(
      sandbox.provision({ botId: "pc", homePath: "", providerKind: "desktop" }, { ...ctx, onComputerUpdate }),
    ).rejects.toBeInstanceOf(ComputerUpdatingError);
    // Nothing reached the PC, so the turn can pause and continue without uncertain results.
    expect(onComputerUpdate).toHaveBeenCalledExactlyOnceWith(false);
  });
  it("never replaces a disconnected local project with a cloud computer", async () => {
    const isolated = new FakeSandboxProvider();
    const provision = vi.spyOn(isolated, "provision");
    const sandbox = new HostAwareSandbox(isolated, new DesktopSandboxProvider(), async () => false);
    await expect(
      sandbox.provision({ botId: "project", homePath: "", providerKind: "desktop" }, ctx),
    ).rejects.toThrow("disconnected");
    expect(provision).not.toHaveBeenCalled();
  });

  it("maps the Linux bot home cwd onto the desktop home", async () => {
    const desktop = new DesktopSandboxProvider();
    const computer = await desktop.provision({ botId: "alias", homePath: "/tmp/alias" }, ctx);
    let code = 1;
    for await (const event of desktop.execute(
      computer,
      { argv: [process.execPath, "-e", "console.log('ok')"], cwd: "/home/rakazo" },
      ctx,
    )) {
      if (event.type === "exit") code = event.code;
    }
    expect(code).toBe(0);
    await desktop.destroy(computer, ctx);
  });

  it("never runs bot commands on a production backend host", () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      expect(() => createRunSandbox("desktop", {})).toThrow(
        "SANDBOX_PROVIDER=desktop runs bot commands directly on this host",
      );
      // The desktop app's backend reaches this computer only through the authenticated bridge.
      const bridged = new HostAwareSandbox(
        new FakeSandboxProvider(),
        new HostComputerSandbox("", ""),
        async () => true,
      );
      expect(bridged.describe().id).toBe("fake");
      expect(new HostComputerSandbox("", "").describe().id).toBe("desktop");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("only switches docker deployments onto this Mac", () => {
    expect(sandboxKindForBot("docker", "this-mac")).toBe("desktop");
    expect(sandboxKindForBot("docker", "docker")).toBe("docker");
    expect(sandboxKindForBot("e2b", "this-mac")).toBe("e2b");
    expect(sandboxKindForBot("fake", "this-mac")).toBe("fake");
  });

  it("forwards pageBrowser to the routed provider", async () => {
    const isolated: SandboxProvider = new FakeSandboxProvider();
    const calls: unknown[] = [];
    isolated.pageBrowser = async (computer, request, context) => {
      calls.push({ computerId: computer.id, request, aborted: context.signal.aborted });
      return { ok: true, url: "https://example.test", title: "Example", tree: "", elements: [] };
    };
    const host = new DesktopSandboxProvider();
    const sandbox = new HostAwareSandbox(isolated, host, async () => false);
    const computer = await sandbox.provision({ botId: "page", homePath: "/tmp/page" }, ctx);
    expect(typeof sandbox.pageBrowser).toBe("function");
    await expect(
      sandbox.pageBrowser!(computer, { command: "snapshot" }, ctx),
    ).resolves.toMatchObject({
      ok: true,
      url: "https://example.test",
    });
    expect(calls).toEqual([
      { computerId: computer.id, request: { command: "snapshot" }, aborted: false },
    ]);
    await sandbox.destroy(computer, ctx);
  });
});
