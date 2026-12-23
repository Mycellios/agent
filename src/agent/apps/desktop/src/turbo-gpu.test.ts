import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { TurboGpu } from "./turbo-gpu.js";
import type { TurboGpuStatus } from "@mycellios/contracts";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), "turbo-"));
  dirs.push(dir);
  const file = path.join(dir, "record.json");
  const current = { state: "available" as TurboGpuStatus["state"], bootId: "first", activationBoot: "first" };
  const host = {
    probe: async () => ({ ...current }),
    change: vi.fn(async (action: string) => { current.state = action === "disable" ? "available" : "pending"; }),
    prepare: vi.fn(async () => {}),
    measure: vi.fn(async () => ({ device: "card", ms: 2 })),
  };
  const confirm = vi.fn(async () => true);
  const create = () => new TurboGpu(file, host);
  const gpu = create();
  return { current, host, create, confirm, run: (action: string, trusted = () => true) => gpu.run(action, trusted, confirm) };
}

it("never changes settings on read, untrusted requests, cancellation or navigation", async () => {
  const { run, host, confirm } = await fixture();
  await expect(run("status", () => false)).rejects.toThrow();
  await expect(run("other")).rejects.toThrow();
  expect(await run("status")).toEqual({ state: "available" });
  expect(confirm).not.toHaveBeenCalled();
  confirm.mockResolvedValueOnce(false);
  await run("enable");
  let trusted = true;
  confirm.mockImplementationOnce(async () => { trusted = false; return true; });
  await run("enable", () => trusted);
  expect(host.prepare).not.toHaveBeenCalled();
  expect(host.measure).not.toHaveBeenCalled();
  expect(host.change).not.toHaveBeenCalled();
});

it("requires a valid baseline and permits cancellation before reboot", async () => {
  const { run, host } = await fixture();
  host.measure.mockResolvedValueOnce({ device: "card", ms: NaN });
  expect(await run("enable")).toMatchObject({ error: "measurement" });
  expect(host.change).not.toHaveBeenCalled();
  expect(await run("enable")).toEqual({ state: "pending", beforeMs: 2 });
  expect(await run("disable")).toEqual({ state: "available" });
  expect(host.change.mock.calls).toEqual([["enable"], ["disable"]]);
});

it("compares the same device only after another verified boot and persists even slower results", async () => {
  const { run, host, current, create } = await fixture();
  await run("enable");
  current.state = "active";
  expect(await run("status")).toMatchObject({ state: "pending" });
  await run("measure");
  expect(host.measure).toHaveBeenCalledTimes(1);
  current.bootId = "second";
  host.measure.mockResolvedValueOnce({ device: "other", ms: 1 });
  expect(await run("measure")).toEqual({ state: "active", beforeMs: 2, error: "measurement" });
  host.measure.mockResolvedValueOnce({ device: "card", ms: 3 });
  await run("measure");
  expect(await create().run("status", () => true, async () => false)).toEqual({ state: "active", beforeMs: 2, afterMs: 3 });
  current.state = "failed";
  expect(await run("status")).toEqual({ state: "failed" });
  expect(host.prepare).toHaveBeenCalledTimes(3); // activation and two approved comparisons
  host.prepare.mockClear();
  expect(await run("disable")).toEqual({ state: "available" });
  expect(host.prepare).not.toHaveBeenCalled();
});

it("runs the consented comparison only once after a matching verified reboot", async () => {
  const { run, host, current, create } = await fixture();
  await run("enable");
  await create().compareOnStartup();
  current.state = "active";
  current.bootId = "second";
  current.activationBoot = "unrelated";
  await create().compareOnStartup();
  expect(host.measure).toHaveBeenCalledTimes(1);
  current.activationBoot = "first";
  await create().compareOnStartup();
  await create().compareOnStartup();
  expect(host.prepare).toHaveBeenCalledTimes(1);
  expect(host.measure).toHaveBeenCalledTimes(2);
  expect(await run("status")).toEqual({ state: "active", beforeMs: 2, afterMs: 2 });
});

it("only installs after explicit installation consent and a valid baseline, and allows retry", async () => {
  const { run, host, current, confirm } = await fixture();
  current.state = "installable";
  expect(await run("status")).toEqual({ state: "installable" });
  await expect(run("install-enable")).rejects.toThrow();
  await run("disable");
  expect(confirm).not.toHaveBeenCalled();
  confirm.mockResolvedValueOnce(false);
  await run("enable");
  expect(confirm).toHaveBeenCalledWith("install-enable");
  expect(host.prepare).not.toHaveBeenCalled();
  expect(host.measure).not.toHaveBeenCalled();
  host.measure.mockResolvedValueOnce({ device: "card", ms: 0 });
  expect(await run("enable")).toMatchObject({ error: "measurement" });
  expect(host.change).not.toHaveBeenCalled();
  host.change.mockRejectedValueOnce(new Error("pkexec denied"));
  expect(await run("enable")).toEqual({ state: "installable", error: "change" });
  expect(await run("enable")).toEqual({ state: "pending", beforeMs: 2 });
  expect(host.change.mock.calls).toEqual([["install-enable"], ["install-enable"]]);
});

it("never upgrades ordinary consent to installation when the state changes during measurement", async () => {
  const { run, host, current, confirm } = await fixture();
  host.measure.mockImplementationOnce(async () => {
    current.state = "installable";
    return { device: "card", ms: 2 };
  });
  await run("enable");
  expect(confirm).toHaveBeenCalledWith("enable");
  expect(host.change).not.toHaveBeenCalled();
});

it.each(["available", "installable"] as const)("prepares only after consent and allows retry from %s", async state => {
  const { run, host, current, confirm } = await fixture();
  current.state = state;
  host.prepare.mockRejectedValueOnce(new Error("no space"));
  expect(await run("enable")).toEqual({ state, error: "preparation" });
  expect(confirm).toHaveBeenCalledBefore(host.prepare);
  expect(host.measure).not.toHaveBeenCalled();
  expect(host.change).not.toHaveBeenCalled();
  expect(await run("enable")).toEqual({ state: "pending", beforeMs: 2 });
  expect(host.prepare).toHaveBeenCalledTimes(2);
  expect(host.prepare.mock.invocationCallOrder[1]).toBeLessThan(host.measure.mock.invocationCallOrder[0]!);
  expect(host.measure).toHaveBeenCalledBefore(host.change);
});

it("stops before the baseline if navigation occurs during preparation", async () => {
  const { run, host } = await fixture();
  let trusted = true;
  host.prepare.mockImplementationOnce(async () => { trusted = false; });
  await run("enable", () => trusted);
  expect(host.measure).not.toHaveBeenCalled();
  expect(host.change).not.toHaveBeenCalled();
});

it("repairs an unavailable environment only on an explicitly approved remeasurement", async () => {
  const { run, host, current, create, confirm } = await fixture();
  await run("enable");
  current.state = "active";
  current.bootId = "second";
  host.measure.mockRejectedValueOnce(new Error("Python upgraded"));
  await create().compareOnStartup();
  expect(host.prepare).toHaveBeenCalledTimes(1);
  confirm.mockResolvedValueOnce(false);
  await run("measure");
  expect(host.prepare).toHaveBeenCalledTimes(1);
  expect(await run("measure")).toMatchObject({ state: "active", afterMs: 2 });
  expect(host.prepare).toHaveBeenCalledTimes(2);
});
