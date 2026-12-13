import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { desktopInstanceId, instanceRecord, savedInstanceId } from "./account-computer.js";

const profile = "11111111-1111-4111-8111-111111111111";
const otherProfile = "22222222-2222-4222-8222-222222222222";
const installed =
  "C:\\Program Files\\Mycellios Agent\\Mycellios Agent.exe\0C:\\Users\\Dani\\AppData\\Roaming\\Mycellios Agent";
const worktree = "C:\\work\\electron.exe\0C:\\work\\user-data";

const folders: string[] = [];
afterEach(async () => {
  vi.resetModules();
  vi.unstubAllGlobals();
  await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true })));
});

it("gives every Desktop installation a stable id that is not the machine id", () => {
  const prod = desktopInstanceId(profile, installed);
  const dev = desktopInstanceId(profile, worktree);
  expect(prod).toBe(desktopInstanceId(profile, installed));
  expect(prod).not.toBe(dev);
  expect(prod).not.toBe(profile);
  expect(desktopInstanceId(otherProfile, installed)).not.toBe(prod);
  expect(prod).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-a[a-f0-9]{3}-[a-f0-9]{12}$/);
  expect(dev).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-a[a-f0-9]{3}-[a-f0-9]{12}$/);
});

it("reads a frozen id only for the profile folder it was saved for", () => {
  const folder = path.resolve("profile-a");
  const id = desktopInstanceId(profile, installed);
  expect(savedInstanceId(instanceRecord(folder, id), folder)).toBe(id);
  // A profile copied to another path computes its own id.
  expect(savedInstanceId(instanceRecord(folder, id), path.resolve("profile-b"))).toBeUndefined();
  expect(savedInstanceId(JSON.stringify({ v: 1, profile: folder, id: profile }), folder)).toBeUndefined();
  expect(savedInstanceId("{not json", folder)).toBeUndefined();
  expect(savedInstanceId(null, folder)).toBeUndefined();
});

async function loadId(folder: string, execPath: string) {
  vi.resetModules();
  const original = process.execPath;
  Object.defineProperty(process, "execPath", { value: execPath, configurable: true });
  try {
    const { desktopDeviceId } = await import("./account-computer.js");
    return await desktopDeviceId(folder);
  } finally {
    Object.defineProperty(process, "execPath", { value: original, configurable: true });
  }
}

it("keeps the same id when the app runs from another folder", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "mycellios-instance-"));
  folders.push(folder);
  const first = await loadId(folder, "/Users/someone/Downloads/Mycellios Agent.app/Contents/MacOS/Mycellios Agent");
  const moved = await loadId(folder, "/Applications/Mycellios Agent.app/Contents/MacOS/Mycellios Agent");
  expect(moved).toBe(first);
  expect(JSON.parse(await readFile(path.join(folder, "desktop-instance-id"), "utf8"))).toMatchObject({ v: 1, id: first });
});

it("keeps the id an older Desktop computed for the first executable it saw", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "mycellios-instance-"));
  folders.push(folder);
  await writeFile(path.join(folder, "desktop-device-id"), profile);
  const exe = "C:\\Program Files\\Mycellios Agent\\Mycellios Agent.exe";
  // Upgrading from a release without the frozen file reproduces its id exactly.
  expect(await loadId(folder, exe)).toBe(desktopInstanceId(profile, `${exe}\0${path.resolve(folder)}`));
});
