import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ContributionRuntime, developmentContributionOrigin, developmentContributionResources, INSTALL_TIMEOUT_MS, mayManageContribution } from "./contribution-runtime.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const bundle = () => ({ schema: "mycellios-node-enrollment-bundle/1", coordinatorUrl: "https://www.mycellios.com", enrollmentId: "4b5e61db-9e21-4268-b1a3-50dd0e818660", enrollmentToken: "t".repeat(43), nonce: "n".repeat(32), expiresAt: "2030-01-01T00:00:00.000Z" });
async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), "mycellios-contribution-")); roots.push(root);
  const service = { registered: false };
  const options = { platform: "win32" as const, serviceRegistered: async () => service.registered, resources: path.join(root, "resources"), userData: path.join(root, "user"), programFiles: path.join(root, "programs"), programData: path.join(root, "data") };
  const resource = path.join(options.resources, "contribution"); await mkdir(resource, { recursive: true });
  const bytes = Buffer.from("disposable test payload, not a real MSI");
  await writeFile(path.join(resource, "mycellios-runtime.msi"), bytes);
  await writeFile(path.join(resource, "runtime.json"), JSON.stringify({ schema: "mycellios-desktop-runtime/1", file: "mycellios-runtime.msi", sha256: createHash("sha256").update(bytes).digest("hex") }));
  const config = path.join(options.programData, "Mycellios", "Configuration", "node.json");
  const provision = async () => {
    service.registered = true;
    await mkdir(path.dirname(config), { recursive: true });
    await writeFile(config, JSON.stringify({ nodeId: "existing-node" }));
    const executable = path.join(options.programFiles, "Mycellios", "bin", "node.exe");
    await mkdir(path.dirname(executable), { recursive: true }); await writeFile(executable, "fixture");
    await writeFile(path.join(options.programFiles, "Mycellios", "package.json"), JSON.stringify({ version: "0.2.95" }));
  };
  const run = vi.fn(async (_exe: string, args: string[]) => {
    const file = args[args.indexOf("-Enrollment") + 1]!;
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(bundle());
    await provision(); return 0;
  });
  return { root, options, config, resource, run, provision, service, manager: new ContributionRuntime({ ...options, run, now: () => Date.parse("2026-10-30T00:00:00Z") }) };
}

it.each([
  ["https://www.mycellios.com/agent/app/bot", true, true],
  ["https://www.mycellios.com/dashboard?view=contribute", true, true],
  ["https://www.mycellios.com.evil.example/agent", true, false],
  ["http://www.mycellios.com/agent", true, false],
  ["https://www.mycellios.com/oauth/consent", true, false],
  ["https://www.mycellios.com/agent/app/bot", false, false],
])("guards native runtime calls from %s", (url, main, expected) => {
  expect(mayManageContribution(url, main)).toBe(expected);
});
it("lets only a development build opt one loopback preview page in", () => {
  expect(developmentContributionOrigin(true, "http://localhost:5191")).toBeUndefined();
  expect(developmentContributionOrigin(false, undefined)).toBeUndefined();
  for (const value of ["https://evil.example", "http://192.168.1.4:5191", "http://user@localhost:5191", "http://localhost:5191/agent", "not a url"])
    expect(developmentContributionOrigin(false, value)).toBeUndefined();
  const origin = developmentContributionOrigin(false, "http://localhost:5191");
  expect(origin).toBe("http://localhost:5191");
  expect(mayManageContribution("http://localhost:5191/app", true, origin)).toBe(true);
  expect(mayManageContribution("http://localhost:5191/app", false, origin)).toBe(false);
  expect(mayManageContribution("http://localhost:5192/app", true, origin)).toBe(false);
  expect(mayManageContribution("http://localhost:5191/app", true)).toBe(false);
});
it("installs only the bundled verified payload and removes the transient account grant", async () => {
  const f = await fixture(); expect(await f.manager.status()).toMatchObject({ installed: false, enrolled: false });
  expect(await f.manager.enroll(bundle())).toMatchObject({ installed: true, enrolled: true, nodeId: "existing-node", version: "0.2.95", installing: false });
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.run.mock.calls[0]![1]).not.toContain(bundle().enrollmentToken);
  await expect(readFile(path.join(f.options.userData, "runtime-pairing", `${bundle().enrollmentId}.json`))).rejects.toMatchObject({ code: "ENOENT" });
});
it("adopts detection of an existing identity without installing or overwriting it", async () => {
  const f = await fixture(); await f.provision(); const before = await readFile(f.config, "utf8");
  await expect(f.manager.enroll(bundle())).rejects.toThrow("already has a runtime identity");
  expect(f.run).not.toHaveBeenCalled(); expect(await readFile(f.config, "utf8")).toBe(before);
});
it("repairs a kept identity whose program is gone, resuming it instead of creating another", async () => {
  const f = await fixture();
  // Only the identity is left: no program files.
  await mkdir(path.dirname(f.config), { recursive: true }); await writeFile(f.config, JSON.stringify({ nodeId: "existing-node" }));
  expect(await f.manager.status()).toMatchObject({ installed: false, enrolled: true });
  await expect(f.manager.enroll(bundle())).rejects.toThrow("already has a runtime identity");
  expect(await f.manager.repair(bundle())).toMatchObject({ installed: true, enrolled: true, nodeId: "existing-node" });
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.run.mock.calls[0]![1]).toContain("-Resume");
  await expect(readFile(path.join(f.options.userData, "runtime-pairing", `${bundle().enrollmentId}.json`))).rejects.toMatchObject({ code: "ENOENT" });
  // A working installation has nothing to repair; a fresh PC must enroll instead.
  await expect(f.manager.repair(bundle())).rejects.toThrow("no runtime to repair");
  const fresh = await fixture();
  await expect(fresh.manager.repair(bundle())).rejects.toThrow("no runtime to repair");
  expect(fresh.run).not.toHaveBeenCalled();
});
it("repairs again after a repair that installed the program but registered no service", async () => {
  const f = await fixture(); await f.provision(); f.service.registered = false;
  expect(await f.manager.status()).toMatchObject({ installed: true, enrolled: true, repairable: true });
  expect(await f.manager.repair(bundle())).toMatchObject({ installed: true, enrolled: true, repairable: false });
  expect(f.run.mock.calls[0]![1]).toContain("-Resume");
});
it("reports the installer's fixed failure code without leaving it behind", async () => {
  const f = await fixture();
  await mkdir(path.dirname(f.config), { recursive: true }); await writeFile(f.config, JSON.stringify({ nodeId: "existing-node" }));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  f.run.mockImplementationOnce(async (_exe: string, args: string[]) => {
    await writeFile(`${args[args.indexOf("-Enrollment") + 1]!}.result`, "node_install_resume_manifest_mismatch:serviceName\r\n");
    return 1;
  });
  await expect(f.manager.repair(bundle())).rejects.toThrow("did not complete");
  expect(warn).toHaveBeenCalledWith("Contribution setup failed", { code: 1, reason: "node_install_resume_manifest_mismatch:serviceName" });
  const pairing = path.join(f.options.userData, "runtime-pairing", `${bundle().enrollmentId}.json`);
  await expect(readFile(`${pairing}.result`)).rejects.toMatchObject({ code: "ENOENT" });
  warn.mockRestore();
});
it("offers repair only on Windows", async () => {
  const f = await fixture();
  const mac = new ContributionRuntime({ ...f.options, platform: "darwin", run: f.run });
  await expect(mac.repair(bundle())).rejects.toThrow("not available on this platform");
});
it("detects the installed runtime version from a full package manifest", async () => {
  const f = await fixture(); await f.provision();
  // The public 0.2.95 MSI includes an 11 KB manifest, not a minimal version stub.
  await writeFile(path.join(f.options.programFiles, "Mycellios", "package.json"), JSON.stringify({version: "0.2.95", scripts: {build: "x".repeat(12_000)}}));
  expect((await f.manager.status()).version).toBe("0.2.95");
  expect(f.run).not.toHaveBeenCalled();
});
it("rejects changed payloads before starting an installer", async () => {
  const f = await fixture(); await writeFile(path.join(f.resource, "mycellios-runtime.msi"), "changed");
  await expect(f.manager.enroll(bundle())).rejects.toThrow("verified"); expect(f.run).not.toHaveBeenCalled();
});
it.each([
  { coordinatorUrl: "http://www.mycellios.com" },
  { coordinatorUrl: "https://other.example" },
  { expiresAt: "2020-01-01T00:00:00.000Z" },
  { enrollmentToken: "short" },
])("refuses expired or wrong-authority grants", async extra => {
  const f = await fixture(); await expect(f.manager.enroll({ ...bundle(), ...extra })).rejects.toThrow(); expect(f.run).not.toHaveBeenCalled();
});
it("reports cancelled elevation without leaving a reusable grant", async () => {
  const f = await fixture(); const manager = new ContributionRuntime({ ...f.options, run: async () => 1223 });
  await expect(manager.enroll(bundle())).rejects.toThrow("cancelled");
  expect((await manager.status()).installing).toBe(false);
  await expect(readFile(path.join(f.options.userData, "runtime-pairing", `${bundle().enrollmentId}.json`))).rejects.toMatchObject({ code: "ENOENT" });
});

it("uses the Linux DEB through polkit with a private grant and retains the shared identity", async () => {
  const f = await fixture();
  const linuxRoot = path.join(f.root, "opt"), linuxConfig = path.join(f.root, "etc/node.json");
  const bytes = Buffer.from("disposable Linux test payload");
  await writeFile(path.join(f.resource, "mycellios-runtime.deb"), bytes);
  await writeFile(path.join(f.resource, "runtime.json"), JSON.stringify({ schema: "mycellios-desktop-runtime/1", file: "mycellios-runtime.deb", sha256: createHash("sha256").update(bytes).digest("hex") }));
  const run = vi.fn(async (executable: string, args: string[]) => {
    expect(executable).toBe("pkexec");
    expect(args[0]).toMatch(/install-runtime\.sh$/);
    expect(JSON.parse(await readFile(args[3]!, "utf8"))).toEqual(bundle());
    await mkdir(path.dirname(linuxConfig), { recursive: true }); await writeFile(linuxConfig, JSON.stringify({ nodeId: "linux-node" }));
    await mkdir(path.join(linuxRoot, "bin"), { recursive: true }); await writeFile(path.join(linuxRoot, "bin/node"), "fixture");
    await mkdir(path.join(linuxRoot, "app"), { recursive: true }); await writeFile(path.join(linuxRoot, "app/manifest.json"), JSON.stringify({ version: "0.2.108" }));
    return 0;
  });
  const manager = new ContributionRuntime({ ...f.options, platform: "linux", linuxRoot, linuxConfig, run });
  expect(await manager.enroll(bundle())).toMatchObject({ supported: true, installed: true, nodeId: "linux-node", version: "0.2.108" });
  await expect(manager.enroll(bundle())).rejects.toThrow("already has a runtime identity");
  expect(run).toHaveBeenCalledOnce();
  await expect(readFile(path.join(f.options.userData, "runtime-pairing", `${bundle().enrollmentId}.json`))).rejects.toMatchObject({ code: "ENOENT" });
});

it("pairs an Apple Silicon PKG through the native administrator prompt without exposing its grant", async () => {
  const f=await fixture();const macRoot=path.join(f.root,"Mac Product"),macConfig=path.join(f.root,"Mac Configuration/node.json");
  const bytes=Buffer.from("synthetic macOS PKG");await writeFile(path.join(f.resource,"mycellios-runtime.pkg"),bytes);
  await writeFile(path.join(f.resource,"runtime.json"),JSON.stringify({schema:"mycellios-desktop-runtime/1",file:"mycellios-runtime.pkg",sha256:createHash("sha256").update(bytes).digest("hex")}));
  const run=vi.fn(async(executable:string,args:string[])=>{
    expect(executable).toBe("/usr/bin/osascript");expect(args[0]).toBe("-e");expect(args[1]).toContain("with administrator privileges");expect(args[1]).toContain("install-runtime-macos.sh");expect(args[1]).not.toContain(bundle().enrollmentToken);
    const grant=path.join(f.options.userData,"runtime-pairing",`${bundle().enrollmentId}.json`);expect(JSON.parse(await readFile(grant,"utf8"))).toEqual(bundle());
    await mkdir(path.dirname(macConfig),{recursive:true});await writeFile(macConfig,JSON.stringify({nodeId:"mac-existing-identity"}));
    await mkdir(path.join(macRoot,"bin"),{recursive:true});await writeFile(path.join(macRoot,"bin/node"),"fixture");
    await mkdir(path.join(macRoot,"app"),{recursive:true});await writeFile(path.join(macRoot,"app/manifest.json"),JSON.stringify({version:"0.2.95"}));return 0;
  });
  const manager=new ContributionRuntime({...f.options,platform:"darwin",arch:"arm64",macRoot,macConfig,run});
  expect(await manager.enroll(bundle())).toMatchObject({supported:true,installed:true,enrolled:true,nodeId:"mac-existing-identity",version:"0.2.95"});
  await expect(manager.enroll(bundle())).rejects.toThrow("already has a runtime identity");expect(run).toHaveBeenCalledOnce();
  await expect(readFile(path.join(f.options.userData,"runtime-pairing",`${bundle().enrollmentId}.json`))).rejects.toMatchObject({code:"ENOENT"});
});

it("keeps Mac identity lookup separate from enrollment and never installs an unverified PKG",async()=>{
 const f=await fixture();const run=vi.fn(async()=>0);const manager=new ContributionRuntime({...f.options,platform:"darwin",arch:"arm64",macRoot:path.join(f.root,"none"),macConfig:path.join(f.root,"absent.json"),run});
 expect((await manager.identify()).installed).toBe(false);expect(run).not.toHaveBeenCalled();
 await expect(manager.enroll(bundle())).rejects.toThrow("verified");expect(run).not.toHaveBeenCalled();
});

it("blocks Intel Mac ARM contribution before installing or reading identity",async()=>{
 const f=await fixture(),run=vi.fn(async()=>0);
 const runtime=new ContributionRuntime({...f.options,platform:"darwin",arch:"x64",run});
 expect((await runtime.status()).supported).toBe(false);
 await expect(runtime.enroll(bundle())).rejects.toThrow("not available");
 await expect(runtime.identify()).rejects.toThrow("not available");
 expect(run).not.toHaveBeenCalled();
});


it("fetches an optional runtime only on explicit enrollment and keeps the existing privileged flow", async () => {
  const f=await fixture();
  const bytes=Buffer.from("optional MSI fixture"),sha256=createHash("sha256").update(bytes).digest("hex");
  const c={schema:"mycellios-desktop-runtime/2",file:"mycellios-runtime.msi",sha256,bytes:bytes.length,
    url:`https://github.com/Mycellios/mycellios/releases/download/desktop-runtime-${sha256}/mycellios-runtime.msi`};
  await rm(path.join(f.resource,c.file));await writeFile(path.join(f.resource,"runtime.json"),JSON.stringify(c));
  const fetcher=vi.fn<typeof fetch>(async()=>new Response(bytes));
  const manager=new ContributionRuntime({...f.options,run:f.run,fetch:fetcher});
  await manager.status();expect(fetcher).not.toHaveBeenCalled();
  expect(await manager.enroll(bundle())).toMatchObject({installed:true,enrolled:true});
  expect(fetcher).toHaveBeenCalledOnce();expect(f.run).toHaveBeenCalledOnce();
  const args=f.run.mock.calls[0]![1];expect(await readFile(args[args.indexOf("-Msi")+1]!)).toEqual(bytes);
});
it("does not invoke the installer if pairing expires during the component download",async()=>{
  const f=await fixture();const bytes=Buffer.from("component"),sha256=createHash("sha256").update(bytes).digest("hex");
  await writeFile(path.join(f.resource,"runtime.json"),JSON.stringify({schema:"mycellios-desktop-runtime/2",file:"mycellios-runtime.msi",sha256,bytes:bytes.length,
    url:`https://github.com/Mycellios/mycellios/releases/download/desktop-runtime-${sha256}/mycellios-runtime.msi`}));
  let now=Date.parse("2029-01-01T00:00:00Z");
  const manager=new ContributionRuntime({...f.options,run:f.run,now:()=>now,fetch:vi.fn(async()=>{now=Date.parse("2031-01-01T00:00:00Z");return new Response(bytes);})});
  await expect(manager.enroll(bundle())).rejects.toThrow(/expired/);expect(f.run).not.toHaveBeenCalled();
});

it("offers the one-time runtime upgrade only to an enrolled runtime without the update trust anchor", async () => {
  const f = await fixture(); await f.provision();
  const trust = path.join(f.options.programFiles, "Mycellios", "app", "component-update-trust.json");
  const run = vi.fn(async (_exe: string, args: string[]) => {
    expect(args).toContain(path.join(f.resource, "upgrade-runtime.ps1"));
    expect(args).not.toContain("-Enrollment");
    expect(await readFile(args[args.indexOf("-Msi") + 1]!)).toEqual(Buffer.from("disposable test payload, not a real MSI"));
    await mkdir(path.dirname(trust), { recursive: true }); await writeFile(trust, "{}"); return 0;
  });
  const manager = new ContributionRuntime({ ...f.options, run });
  expect(await manager.status()).toMatchObject({ enrolled: true, nodeId: "existing-node", upgradeAvailable: true });
  expect(await manager.upgrade()).toMatchObject({ enrolled: true, nodeId: "existing-node", upgradeAvailable: false, installing: false });
  expect(run).toHaveBeenCalledOnce();
  expect(await manager.upgrade()).toMatchObject({ upgradeAvailable: false });
  expect(run).toHaveBeenCalledOnce();
});
it("never offers the legacy pinned runtime or an unenrolled computer as an upgrade", async () => {
  const f = await fixture(); const run = vi.fn(async () => 0);
  const manager = new ContributionRuntime({ ...f.options, run });
  expect((await manager.status()).upgradeAvailable).toBe(false);
  await f.provision();
  await writeFile(path.join(f.resource, "runtime.json"), JSON.stringify({ schema: "mycellios-desktop-runtime/1", file: "mycellios-runtime.msi", sha256: "c0972d061e9f0cebea428e65536bc7e8c6013135f176a0c530181aa12a6734fc" }));
  expect((await manager.status()).upgradeAvailable).toBe(false);
  expect(await manager.upgrade()).toMatchObject({ upgradeAvailable: false });
  expect(run).not.toHaveBeenCalled();
});
it("keeps the previous runtime when the upgrade is cancelled or fails", async () => {
  const f = await fixture(); await f.provision();
  for (const [code, message] of [[1223, "cancelled"], [25, "previous runtime was kept"]] as const) {
    const manager = new ContributionRuntime({ ...f.options, run: async () => code });
    await expect(manager.upgrade()).rejects.toThrow(message);
    expect(await manager.status()).toMatchObject({ enrolled: true, upgradeAvailable: true, installing: false });
  }
  const unconfirmed = new ContributionRuntime({ ...f.options, run: async () => 0 });
  await expect(unconfirmed.upgrade()).rejects.toThrow("not been confirmed");
});

it("reports the elevated installer's validated stages while setup runs, then removes them", async () => {
  const f = await fixture();
  const seen: unknown[] = [];
  let manager!: ContributionRuntime;
  const run = vi.fn(async (_exe: string, args: string[]) => {
    const progress = `${args[args.indexOf("-Enrollment") + 1]!}.progress`;
    // Before the elevated script writes anything, Desktop shows the prompt it is waiting on.
    seen.push((await manager.status()).setup);
    await writeFile(progress, JSON.stringify({ schema: "mycellios-desktop-setup-progress/1", stage: "downloading-gpu", percent: 42 }));
    seen.push((await manager.status()).setup);
    // A foreign, oversized or malformed record never reaches the page.
    await writeFile(progress, JSON.stringify({ stage: "pairing", path: "C:\\Users\\someone" }));
    seen.push((await manager.status()).setup);
    await writeFile(progress, JSON.stringify({ stage: "pairing", note: "x".repeat(600) }));
    seen.push((await manager.status()).setup);
    await writeFile(`${progress}.123-abc.tmp`, "partial");
    expect(await manager.status()).toMatchObject({ installing: true, installed: false, enrolled: false });
    await f.provision(); return 0;
  });
  manager = new ContributionRuntime({ ...f.options, run, now: () => Date.parse("2026-10-30T00:00:00Z") });
  expect((await manager.status()).setup).toBeUndefined();
  expect(await manager.enroll(bundle())).toMatchObject({ installed: true, enrolled: true, installing: false });
  expect(seen).toEqual([{ stage: "awaiting-approval" }, { stage: "downloading-gpu", percent: 42 }, { stage: "awaiting-approval" }, { stage: "awaiting-approval" }]);
  expect((await manager.status()).setup).toBeUndefined();
  const { readdir } = await import("node:fs/promises");
  expect(await readdir(path.join(f.options.userData, "runtime-pairing"))).toEqual([]);
});
it("reports a measured download percent for a fetched runtime component", async () => {
  const f = await fixture();
  const bytes = Buffer.from("optional MSI fixture with some length"), sha256 = createHash("sha256").update(bytes).digest("hex");
  await rm(path.join(f.resource, "mycellios-runtime.msi"));
  await writeFile(path.join(f.resource, "runtime.json"), JSON.stringify({ schema: "mycellios-desktop-runtime/2", file: "mycellios-runtime.msi", sha256, bytes: bytes.length,
    url: `https://github.com/Mycellios/mycellios/releases/download/desktop-runtime-${sha256}/mycellios-runtime.msi` }));
  const stages: unknown[] = [];
  let manager!: ContributionRuntime;
  const fetcher = vi.fn<typeof fetch>(async () => new Response(new ReadableStream({
    async start(controller) {
      controller.enqueue(bytes.subarray(0, 10));
      await new Promise(resolve => setTimeout(resolve, 5));
      stages.push((await manager.status()).setup);
      controller.enqueue(bytes.subarray(10)); controller.close();
    },
  })));
  manager = new ContributionRuntime({ ...f.options, run: f.run, fetch: fetcher, now: () => Date.parse("2026-10-30T00:00:00Z") });
  await manager.enroll(bundle());
  expect(stages).toEqual([{ stage: "downloading-runtime", percent: Math.floor((10 / bytes.length) * 100) }]);
});
it("lifts a retained runtime without signed updates inside the one setup prompt", async () => {
  const f = await fixture();
  await f.manager.enroll(bundle());
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.run.mock.calls[0]![1]).toContain("-UpgradeLegacy");
  // A repair of a kept identity takes the same single run.
  const kept = await fixture(); await kept.provision(); kept.service.registered = false;
  await kept.manager.repair(bundle());
  expect(kept.run).toHaveBeenCalledOnce();
  expect(kept.run.mock.calls[0]![1]).toEqual(expect.arrayContaining(["-Resume", "-UpgradeLegacy"]));
  expect(await kept.manager.status()).toMatchObject({ repairable: false });
});
it("keeps every elevated step of setup and repair inside one script run", async () => {
  const { readFile: read } = await import("node:fs/promises");
  const scripts = path.join(import.meta.dirname, "..", "scripts");
  const windows = await read(path.join(scripts, "install-runtime.ps1"), "utf8");
  // One RunAs relaunch; the MSI, upgrade, node installer and descriptor run inside it.
  expect(windows.match(/-Verb RunAs/g)).toHaveLength(1);
  expect(windows).toContain("UpgradeLegacy");
  expect(windows).toContain("--progress $progress");
  expect(windows).not.toMatch(/upgrade-runtime\.ps1/);
  const mac = await read(path.join(scripts, "install-runtime-macos.sh"), "utf8");
  expect(mac).not.toMatch(/osascript|sudo /);
  expect(mac).toContain('--progress "$progress"');
  for (const source of [windows, mac]) {
    // A failed run after the identity exists still publishes the public node ID, so reading it needs no second prompt.
    expect(source).toMatch(/Describe|describe >\/dev\/null/);
    expect(source).not.toMatch(/enrollmentToken|nonce/);
  }
});

it("bounds one privileged setup run at 45 minutes now that runtime upgrades are incremental", () => {
  // An old remove-then-reinstall upgrade took ~30 minutes; incremental ones write only changed files.
  expect(INSTALL_TIMEOUT_MS).toBe(45 * 60_000);
});

it("lets only a development build borrow a runtime descriptor, with this tree's scripts when it has none", () => {
  const files = new Set<string>();
  const exists = (file: string) => files.has(file);
  const installed = path.resolve("/Applications/Mycellios Desktop.app/Contents/Resources");
  const scripts = path.resolve("/dev/mycellios/src/agent/apps/desktop/scripts");
  const base = { platform: "darwin" as const, sourceScripts: scripts, exists };
  files.add(path.join(installed, "contribution", "runtime.json")); files.add(path.join(installed, "contribution", "install-runtime-macos.sh"));
  expect(developmentContributionResources({ ...base, packaged: true, value: installed })).toBeUndefined();
  expect(developmentContributionResources({ ...base, packaged: false, value: undefined })).toBeUndefined();
  expect(developmentContributionResources({ ...base, packaged: false, value: "relative/resources" })).toBeUndefined();
  // An installed Desktop's resources carry their own scripts.
  expect(developmentContributionResources({ ...base, packaged: false, value: installed })).toEqual({ resources: installed });
  // A bare PKG component descriptor runs through this source tree's own scripts.
  const component = path.resolve("/dev/out/runtime-component");
  files.add(path.join(component, "runtime.json"));
  expect(developmentContributionResources({ ...base, packaged: false, value: component })).toBeUndefined();
  files.add(path.join(scripts, "install-runtime-macos.sh"));
  expect(developmentContributionResources({ ...base, packaged: false, value: component }))
    .toEqual({ resources: component, manifest: path.join(component, "runtime.json"), scripts });
  expect(developmentContributionResources({ ...base, packaged: false, value: path.join(component, "runtime.json") }))
    .toEqual({ resources: component, manifest: path.join(component, "runtime.json"), scripts });
  // Windows needs its own script next to a bare descriptor too.
  expect(developmentContributionResources({ ...base, platform: "win32", packaged: false, value: component })).toBeUndefined();
});

it("installs from a borrowed PKG component descriptor through the given scripts", async () => {
  const f = await fixture();
  const bytes = Buffer.from("optional PKG fixture"), sha256 = createHash("sha256").update(bytes).digest("hex");
  const descriptor = path.join(f.root, "runtime-component");
  await mkdir(descriptor, { recursive: true });
  await writeFile(path.join(descriptor, "runtime.json"), JSON.stringify({ schema: "mycellios-desktop-runtime/2", file: "mycellios-runtime.pkg", sha256, bytes: bytes.length,
    url: `https://github.com/Mycellios/mycellios/releases/download/desktop-runtime-${sha256}/mycellios-runtime.pkg` }));
  const scripts = path.join(f.root, "source-scripts");
  const macRoot = path.join(f.root, "Mac Product"), macConfig = path.join(f.root, "Mac Configuration/node.json");
  const run = vi.fn(async (_executable: string, args: string[]) => {
    expect(args[1]).toMatch(/source-scripts[\\/]+install-runtime-macos\.sh/);
    await mkdir(path.dirname(macConfig), { recursive: true }); await writeFile(macConfig, JSON.stringify({ nodeId: "mac-dev-node" }));
    await mkdir(path.join(macRoot, "bin"), { recursive: true }); await writeFile(path.join(macRoot, "bin/node"), "fixture");
    return 0;
  });
  const fetcher = vi.fn<typeof fetch>(async () => new Response(bytes));
  const manager = new ContributionRuntime({ ...f.options, platform: "darwin", arch: "arm64", resources: descriptor, manifest: path.join(descriptor, "runtime.json"),
    scripts, macRoot, macConfig, run, fetch: fetcher, now: () => Date.parse("2026-10-30T00:00:00Z") });
  expect(await manager.enroll(bundle())).toMatchObject({ installed: true, enrolled: true, nodeId: "mac-dev-node" });
  expect(fetcher).toHaveBeenCalledOnce();
});

it("repairs a Mac that kept its identity but lost the program or its daemon, never on Linux", async () => {
  const f = await fixture();
  const bytes = Buffer.from("synthetic macOS PKG"); await writeFile(path.join(f.resource, "mycellios-runtime.pkg"), bytes);
  await writeFile(path.join(f.resource, "runtime.json"), JSON.stringify({ schema: "mycellios-desktop-runtime/1", file: "mycellios-runtime.pkg", sha256: createHash("sha256").update(bytes).digest("hex") }));
  const macRoot = path.join(f.root, "Mac Product"), macConfig = path.join(f.root, "Mac Configuration/node.json");
  await mkdir(path.dirname(macConfig), { recursive: true }); await writeFile(macConfig, JSON.stringify({ nodeId: "kept-mac-identity" }));
  const daemon = { loaded: false };
  const run = vi.fn(async (_executable: string, args: string[]) => {
    // The resume flag travels as its own quoted argument after the pairing file.
    expect(args[1]).toContain("'--resume'");
    await mkdir(path.join(macRoot, "bin"), { recursive: true }); await writeFile(path.join(macRoot, "bin/node"), "fixture");
    daemon.loaded = true; return 0;
  });
  const manager = new ContributionRuntime({ ...f.options, platform: "darwin", arch: "arm64", macRoot, macConfig, run, serviceRegistered: async () => daemon.loaded });
  expect(await manager.status()).toMatchObject({ enrolled: true, installed: false, repairable: true });
  await expect(manager.enroll(bundle())).rejects.toThrow("already has a runtime identity");
  expect(await manager.repair(bundle())).toMatchObject({ installed: true, enrolled: true, nodeId: "kept-mac-identity", repairable: false });
  expect(run).toHaveBeenCalledOnce();
  await expect(manager.repair(bundle())).rejects.toThrow("no runtime to repair");
  const linux = new ContributionRuntime({ ...f.options, platform: "linux", linuxRoot: macRoot, linuxConfig: macConfig, run, serviceRegistered: async () => false });
  expect((await linux.status()).repairable).toBe(false);
  await expect(linux.repair(bundle())).rejects.toThrow("not available");
});
