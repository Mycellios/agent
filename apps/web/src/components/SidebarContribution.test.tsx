// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ status: vi.fn(), control: vi.fn(), power: vi.fn(), autoUpdate: vi.fn(), enrollment: vi.fn(), native: vi.fn(), enroll: vi.fn(), identify: vi.fn(), bridge: vi.fn(), capabilities: vi.fn() }));
vi.mock("../lib/rpc", () => ({ rpc: { models: { contributionStatus: f.status, contributionControl: f.control, contributionPower: f.power, contributionAutoUpdate: f.autoUpdate, contributionEnrollment: f.enrollment } } }));
vi.mock("../lib/auth-capabilities", () => ({ fetchAuthCapabilities: f.capabilities }));
vi.mock("../lib/desktop", () => ({ desktopBridge: f.bridge }));
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: (s: TemplateStringsArray) => s.join(""), i18n: { locale: "en" } }) }));
vi.mock("@mycellios/ui-web", () => ({ Button: (props: object) => <button {...props} />, buttonVariants: () => "",
  Switch: ({ checked, onCheckedChange, size: _size, ...props }: { checked: boolean; onCheckedChange: (value: boolean) => void; size?: string }) =>
    <button type="button" role="switch" aria-checked={checked} onClick={() => onCheckedChange(!checked)} {...props} /> }));
vi.mock("./BrowserContributionControl", () => ({ BrowserContributionControl: () => <button data-testid="browser-contribution-control" title="Contribute">Contribute</button> }));
import { SidebarContribution } from "./SidebarContribution";
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const mock of Object.values(f)) mock.mockReset();
  f.capabilities.mockResolvedValue({ sso: { name: "Mycellios", availability: "available" } });
  f.bridge.mockReturnValue({ runtime: { status: f.native, enroll: f.enroll, identify: f.identify } });
  f.native.mockResolvedValue({ supported: true, enrolled: true, installed: true, nodeId: "same-node" });
  f.status.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: false, pending: null, rejected: false });
  f.control.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: false, pending: "resume", rejected: false });
});
async function rendered(check: (host: HTMLDivElement) => Promise<void> | void, mini = false, expanded = false) {
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try { await act(async () => root.render(<SidebarContribution mini={mini} expanded={expanded} activationLabel={expanded ? "Activate contribution" : undefined} />)); await check(host); }
  finally { await act(async () => root.unmount()); host.remove(); }
}
it("does not start compute on mount; starts the existing identity only after a click", async () => {
  await rendered(async host => {
    expect(f.control).not.toHaveBeenCalled(); expect(f.enrollment).not.toHaveBeenCalled();
    await act(async () => host.querySelector("button")!.click());
    expect(f.control).toHaveBeenCalledExactlyOnceWith({ nodeId: "same-node", action: "resume" });
    expect(host.textContent).toContain("Connecting…");
    expect(host.querySelector("button")!.disabled).toBe(true);
  });
});

it("keeps unavailable browser contribution inline without starting compute or opening pages", async () => {
  f.bridge.mockReturnValue(undefined);
  await rendered(async host => {
    const contribute = host.querySelector<HTMLButtonElement>('[data-testid="browser-contribution-control"]')!;
    expect(contribute.disabled).toBe(false);
    expect(host.querySelector("a")).toBeNull();
    expect(f.control).not.toHaveBeenCalled(); expect(f.enrollment).not.toHaveBeenCalled();
    expect(f.native).not.toHaveBeenCalled();
  });
});

it("explains unavailable contribution in the collapsed sidebar", async () => {
  f.bridge.mockReturnValue(undefined);
  await rendered(async host => {
    expect(host.querySelectorAll("a")).toHaveLength(0);
    expect(host.querySelector('[data-testid="browser-contribution-control"]')?.getAttribute("title")).toBe("Contribute");
  }, true);
});

it("does not offer a Desktop download inside the native app", async () => {
  await rendered(async host => { expect(host.querySelector('[aria-label="Get Mycellios Desktop"]')).toBeNull(); });
});
it("pauses confirmed contribution without inventing an earned balance", async () => {
  f.status.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: true, pending: null, rejected: false });
  await rendered(async host => {
    expect(host.textContent).toContain("Pause");
    await act(async () => host.querySelector("button")!.click());
    expect(f.control).toHaveBeenCalledExactlyOnceWith({ nodeId: "same-node", action: "pause" });
  });
});
it("does not issue a second command while the first acknowledgement is pending", async () => {
  f.status.mockResolvedValue({ nodeId: "same-node", connected: false, enabled: false, pending: "resume", rejected: false });
  await rendered(async host => { await act(async () => host.querySelector("button")!.click()); expect(f.control).not.toHaveBeenCalled(); });
});
it("never overwrites an existing unreadable identity", async () => {
  f.native.mockResolvedValue({ supported: true, enrolled: true, installed: true, nodeId: null });
  f.identify.mockRejectedValue(new Error("Verification cancelled"));
  await rendered(async host => {
    expect(host.textContent).toContain("Verify this computer");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(f.identify).not.toHaveBeenCalled();
    await act(async () => host.querySelector("button")!.click());
    expect(f.identify).toHaveBeenCalledOnce();
    expect(f.enrollment).not.toHaveBeenCalled(); expect(f.enroll).not.toHaveBeenCalled(); expect(f.control).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
  });
});

it("verifies the existing installation before offering a separate start action", async () => {
  f.native.mockResolvedValue({ supported: true, enrolled: true, installed: true, nodeId: null });
  f.identify.mockResolvedValue({ supported: true, enrolled: true, installed: true, nodeId: "same-node" });
  await rendered(async host => {
    expect(f.status).not.toHaveBeenCalled();
    await act(async () => host.querySelector("button")!.click());
    expect(f.identify).toHaveBeenCalledOnce();
    expect(f.enrollment).not.toHaveBeenCalled();
    expect(f.enroll).not.toHaveBeenCalled();
    expect(f.control).not.toHaveBeenCalled();
    expect(host.querySelector('[aria-label="Earn credits"]')?.textContent).toBe("Earn creditsShare computing power with the network");
    f.native.mockResolvedValue({ supported: true, enrolled: true, installed: true, nodeId: "same-node" });
    await act(async () => host.querySelector("button")!.click());
    expect(f.control).toHaveBeenCalledExactlyOnceWith({ nodeId: "same-node", action: "resume" });
  });
});

it("keeps verification read-only when another process has already repaired the identity", async () => {
  f.native.mockResolvedValueOnce({ supported: true, enrolled: true, installed: true, nodeId: null });
  await rendered(async host => {
    expect(host.textContent).toContain("Verify this computer");
    await act(async () => host.querySelector("button")!.click());
    expect(f.identify).not.toHaveBeenCalled();
    expect(f.control).not.toHaveBeenCalled();
    expect(host.querySelector('[aria-label="Earn credits"]')?.textContent).toBe("Earn creditsShare computing power with the network");
  });
});

it("offers browser contribution when the protected installation is missing its runtime", async () => {
  f.native.mockResolvedValue({ supported: true, enrolled: true, installed: false, nodeId: null });
  await rendered(async host => {
    expect(host.querySelector<HTMLButtonElement>("button")?.disabled).toBe(false);
    expect(host.querySelector('[data-testid="browser-contribution-control"]')).not.toBeNull();
    expect(host.querySelector("a")).toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(f.status).not.toHaveBeenCalled();
    expect(f.identify).not.toHaveBeenCalled();
    expect(f.enrollment).not.toHaveBeenCalled();
    expect(f.control).not.toHaveBeenCalled();
  });
});

it("retries a failed observation without starting or enrolling compute", async () => {
  f.status.mockRejectedValueOnce(new Error("Offline"));
  await rendered(async host => {
    expect(host.querySelector("button")!.textContent).toContain("Retry");
    await act(async () => host.querySelector("button")!.click());
    expect(f.status).toHaveBeenCalledTimes(2);
    expect(f.control).not.toHaveBeenCalled();
    expect(f.identify).not.toHaveBeenCalled();
    expect(f.enrollment).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
});

it("refreshes a rejected command instead of replaying its effect", async () => {
  f.status.mockResolvedValueOnce({ nodeId: "same-node", connected: true, enabled: false, pending: null, rejected: true });
  await rendered(async host => {
    expect(host.querySelector("button")!.textContent).toContain("Retry");
    await act(async () => host.querySelector("button")!.click());
    expect(f.control).not.toHaveBeenCalled();
    expect(host.querySelector('[aria-label="Earn credits"]')?.textContent).toBe("Earn creditsShare computing power with the network");
  });
});
it("still pauses a running contributor after a rejected command", async () => {
  f.status.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: true, pending: null, rejected: true });
  f.control.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: true, pending: "pause", rejected: false });
  await rendered(async host => {
    expect(host.querySelector("button")!.textContent).toContain("Pause");
    await act(async () => host.querySelector("button")!.click());
    expect(f.control).toHaveBeenCalledExactlyOnceWith({ nodeId: "same-node", action: "pause" });
  });
});
it("still pauses a running contributor after a failed status read", async () => {
  vi.useFakeTimers();
  f.status.mockResolvedValueOnce({ nodeId: "same-node", connected: true, enabled: true, pending: null, rejected: false })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ nodeId: "same-node", connected: true, enabled: true, pending: null, rejected: false });
  f.control.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: true, pending: "pause", rejected: false });
  try {
    await rendered(async host => {
      await act(async () => vi.advanceTimersByTimeAsync(10000));
      expect(host.querySelector('[role="alert"]')).not.toBeNull();
      expect(host.querySelector("button")!.textContent).toContain("Pause");
      await act(async () => host.querySelector("button")!.click());
      expect(f.control).toHaveBeenCalledExactlyOnceWith({ nodeId: "same-node", action: "pause" });
    });
  } finally { vi.useRealTimers(); }
});
it("keeps a newly enrolled contributor running instead of immediately pausing it", async () => {
  f.native.mockResolvedValue({ supported: true, enrolled: false, installed: false, nodeId: null });
  f.enrollment.mockResolvedValue({ fixture: "grant" });
  f.enroll.mockResolvedValue({ supported: true, enrolled: true, installed: true, nodeId: "same-node" });
  f.status.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: true, pending: null, rejected: false });
  await rendered(async host => {
    expect(f.enroll).not.toHaveBeenCalled();
    await act(async () => host.querySelector("button")!.click());
    expect(f.enrollment).toHaveBeenCalledOnce(); expect(f.enroll).toHaveBeenCalledOnce();
    expect(f.control).not.toHaveBeenCalled(); expect(host.textContent).toContain("Pause");
  });
});
it("honors a click during a slow refresh and ignores its later stale result", async () => {
  let finish!: (value: object) => void;
  f.status.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await rendered(async host => {
    await act(async () => host.querySelector("button")!.click());
    expect(f.control).toHaveBeenCalledExactlyOnceWith({ nodeId: "same-node", action: "resume" });
    await act(async () => finish({ nodeId: "same-node", connected: true, enabled: true, pending: null, rejected: false }));
    expect(host.textContent).toContain("Connecting…");
  });
});

it("does not pause an already active contributor when its first status read is slow", async () => {
  let finish!: (value: object) => void;
  f.status.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  f.status.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: true, pending: null, rejected: false });
  await rendered(async host => {
    await act(async () => host.querySelector("button")!.click());
    expect(f.control).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Pause");
    await act(async () => finish({ nodeId: "same-node", connected: true, enabled: false, pending: null, rejected: false }));
    expect(host.textContent).toContain("Pause");
  });
});

it("can request resume before the first worker observation instead of requiring a second click", async () => {
  f.native.mockResolvedValue({ supported: true, enrolled: false, installed: false, nodeId: null });
  f.enrollment.mockResolvedValue({ fixture: "grant" });
  f.enroll.mockResolvedValue({ supported: true, enrolled: true, installed: true, nodeId: "same-node" });
  f.status.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: null, pending: null, rejected: false });
  await rendered(async host => {
    await act(async () => host.querySelector("button")!.click());
    expect(f.control).toHaveBeenCalledExactlyOnceWith({ nodeId: "same-node", action: "resume" });
    expect(host.textContent).toContain("Connecting…");
  });
});

it("never resumes a node when the user requested pause and it is already paused", async () => {
  f.status.mockResolvedValueOnce({ nodeId: "same-node", connected: true, enabled: true, pending: null, rejected: false });
  f.status.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: false, pending: null, rejected: false });
  await rendered(async host => {
    await act(async () => host.querySelector("button")!.click());
    expect(f.control).not.toHaveBeenCalled();
    expect(host.querySelector('[aria-label="Earn credits"]')?.textContent).toBe("Earn creditsShare computing power with the network");
  });
});

it("offers the browser path without polling or controlling a native node on a password-only Dev server", async () => {
  f.capabilities.mockResolvedValue({ sso: null, mycelliosAccount: false });
  await rendered(async host => {
    expect(f.native).not.toHaveBeenCalled();
    expect(f.status).not.toHaveBeenCalled();
    expect(f.control).not.toHaveBeenCalled();
    expect(f.enrollment).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[data-testid="browser-contribution-control"]')).not.toBeNull();
    expect(host.querySelector<HTMLButtonElement>("button")?.disabled).toBe(false);
    expect(host.querySelector("a")).toBeNull();
  });
});

it("offers the browser path instead of an endless retry when Desktop refuses a page that is not the official app", async () => {
  f.native.mockRejectedValue(new Error("Error invoking remote method 'desktop.runtime.status': Error: Contribution requires the Mycellios application."));
  await rendered(async host => {
    expect(f.native).toHaveBeenCalled();
    expect(f.status).not.toHaveBeenCalled();
    expect(f.control).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[data-testid="browser-contribution-control"]')).not.toBeNull();
  });
});
it("exposes one direct contribution control without a disclosure", async () => {
 f.capabilities.mockResolvedValue({ sso: null });
 await rendered(host => {
   expect(host.querySelector("details")).toBeNull();
   expect(host.querySelector<HTMLButtonElement>("button")?.disabled).toBe(false);
   expect(host.querySelector("a")).toBeNull();
   expect(f.control).not.toHaveBeenCalled();
 });
});

it("offers explicit activation in voice without a second disclosure or automatic compute", async () => {
 await rendered(async host => {
   expect(host.querySelector("details")).toBeNull();
   expect(host.querySelector('button[aria-label="Activate contribution"]')).not.toBeNull();
   expect(f.control).not.toHaveBeenCalled(); expect(f.enrollment).not.toHaveBeenCalled();
   await act(async()=>host.querySelector<HTMLButtonElement>("button")!.click());
   expect(f.control).toHaveBeenCalledExactlyOnceWith({nodeId:"same-node",action:"resume"});
 }, false, true);
});

it("shows the warm activity indicator only for a connected, confirmed contributor", async () => {
 await rendered(async host => {
  expect(document.body.dataset.mycelliosContributing).not.toBe("true");
  await act(async()=>host.querySelector<HTMLButtonElement>("button")!.click());
  expect(document.body.dataset.mycelliosContributing).not.toBe("true");
 });
 f.status.mockResolvedValue({nodeId:"same-node",connected:true,enabled:true,pending:null,rejected:false});
 await rendered(host=>{expect(host.querySelector('[data-active="true"]')).not.toBeNull(); expect(document.body.dataset.mycelliosContributing).toBe("true");});
 expect(document.body.dataset.mycelliosContributing).toBe("false");
 f.status.mockResolvedValue({nodeId:"same-node",connected:false,enabled:true,pending:null,rejected:false});
 await rendered(()=>expect(document.body.dataset.mycelliosContributing).not.toBe("true"));
});

it("clears the activity indicator when a previously active node cannot be verified", async () => {
 vi.useFakeTimers(); f.status.mockResolvedValueOnce({nodeId:"same-node",connected:true,enabled:true,pending:null,rejected:false}).mockRejectedValue(Error("offline"));
 try {await rendered(async()=>{
  expect(document.body.dataset.mycelliosContributing).toBe("true");
  await act(async()=>vi.advanceTimersByTimeAsync(10000));
  expect(document.body.dataset.mycelliosContributing).toBe("false");
 });}finally{vi.useRealTimers();}
});

it("offers the one-time runtime update only when Desktop reports it and never starts compute with it", async () => {
  const upgrade = vi.fn().mockResolvedValue({ supported: true, enrolled: true, installed: true, nodeId: "same-node", upgradeAvailable: false });
  f.bridge.mockReturnValue({ runtime: { status: f.native, enroll: f.enroll, identify: f.identify, upgrade } });
  f.native.mockResolvedValue({ supported: true, enrolled: true, installed: true, nodeId: "same-node", upgradeAvailable: true });
  await rendered(async host => {
    const button = [...host.querySelectorAll("button")].find(b => b.textContent?.includes("Update this computer"))!;
    expect(button).toBeDefined();
    await act(async () => button.click());
    expect(upgrade).toHaveBeenCalledOnce();
    expect(f.control).not.toHaveBeenCalled(); expect(f.enroll).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("Update this computer");
  });
});
it("keeps the update offer and explains a failed runtime update", async () => {
  const upgrade = vi.fn().mockRejectedValue(new Error("The runtime update did not complete."));
  f.bridge.mockReturnValue({ runtime: { status: f.native, enroll: f.enroll, identify: f.identify, upgrade } });
  f.native.mockResolvedValue({ supported: true, enrolled: true, installed: true, nodeId: "same-node", upgradeAvailable: true });
  await rendered(async host => {
    const button = [...host.querySelectorAll("button")].find(b => b.textContent?.includes("Update this computer"))!;
    await act(async () => button.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("keeps its current version");
    expect(host.textContent).toContain("Update this computer");
  });
});
it("shows the level asked for while a power change is on its way, then the node's report", async () => {
  const checked = (host: HTMLElement) => host.querySelector('[role="radio"][aria-checked="true"]')?.getAttribute("aria-label")?.split(".")[0];
  const base = { nodeId: "same-node", connected: true, enabled: true, pending: null, rejected: false };
  f.status.mockResolvedValue({ ...base, power: "max", powerTarget: null, powerPending: false });
  f.power.mockResolvedValue({ ...base, power: "max", powerTarget: "light", powerPending: true });
  await rendered(async host => {
    expect(checked(host)).toBe("High power");
    await act(async () => host.querySelector<HTMLButtonElement>('[role="radio"][aria-label^="Low power"]')!.click());
    expect(f.power).toHaveBeenCalledExactlyOnceWith({ nodeId: "same-node", level: "light" });
    // The node still reports its old limits until it restarts with the new ones.
    expect(checked(host)).toBe("Low power");
    expect(host.textContent).toContain("Applying…");
    expect(host.querySelector<HTMLButtonElement>('[role="radio"]')!.disabled).toBe(true);
  });
});

it("returns to the observed level and says so when the node refused the power change", async () => {
  const checked = (host: HTMLElement) => host.querySelector('[role="radio"][aria-checked="true"]')?.getAttribute("aria-label")?.split(".")[0];
  f.status.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: true, pending: null, rejected: false,
    power: "balanced", powerTarget: "max", powerPending: false, powerRejected: true });
  await rendered(host => {
    expect(checked(host)).toBe("Medium power");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("could not be changed");
    expect(host.querySelector<HTMLButtonElement>('[role="radio"]')!.disabled).toBe(false);
  });
});

it("hides the runtime update when an older Desktop has no upgrade bridge", async () => {
  f.native.mockResolvedValue({ supported: true, enrolled: true, installed: true, nodeId: "same-node", upgradeAvailable: true });
  await rendered(host => { expect(host.textContent).not.toContain("Update this computer"); });
});

const readyUpdates = { runtime: "ready", automatic: false, available: true, updating: false, failed: false } as const;
it("lets the owner turn on verified updates for a computer that carries the updater, never on its own", async () => {
  f.status.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: true, pending: null, rejected: false, power: "balanced", updates: readyUpdates });
  f.autoUpdate.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: true, pending: null, rejected: false, power: "balanced",
    updates: { ...readyUpdates, automatic: true } });
  await rendered(async host => {
    const toggle = host.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(f.autoUpdate).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Applies to all your computers.");
    await act(async () => toggle.click());
    expect(f.autoUpdate).toHaveBeenCalledExactlyOnceWith({ nodeId: "same-node", enabled: true });
    expect(host.querySelector('[role="switch"]')!.getAttribute("aria-checked")).toBe("true");
    expect(host.textContent).toContain("Signed updates install when this computer is idle.");
    // Consent is not a contribution command.
    expect(f.control).not.toHaveBeenCalled();
  });
});
it("replaces the one-time package update with verified updates once the updater is present", async () => {
  const upgrade = vi.fn();
  f.bridge.mockReturnValue({ runtime: { status: f.native, enroll: f.enroll, identify: f.identify, upgrade } });
  f.native.mockResolvedValue({ supported: true, enrolled: true, installed: true, nodeId: "same-node", upgradeAvailable: true });
  f.status.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: true, pending: null, rejected: false, updates: readyUpdates });
  await rendered(host => {
    expect(host.textContent).not.toContain("Update this computer");
    expect(host.querySelector('[data-testid="contribution-updates"]')).not.toBeNull();
  });
  // An older runtime keeps the explicit one-time update and offers no consent it could not use.
  f.status.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: true, pending: null, rejected: false,
    updates: { ...readyUpdates, runtime: "manual", automatic: null } });
  await rendered(host => {
    expect(host.textContent).toContain("Update this computer");
    expect(host.querySelector('[data-testid="contribution-updates"]')).toBeNull();
  });
  expect(upgrade).not.toHaveBeenCalled();
});
it("explains an unreadable consent, a running update and a failed change", async () => {
  f.status.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: true, pending: null, rejected: false, updates: { ...readyUpdates, automatic: null } });
  await rendered(host => {
    expect(host.querySelector<HTMLButtonElement>('[role="switch"]')!.disabled).toBe(true);
    expect(host.textContent).toContain("not available right now");
  });
  f.status.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: true, pending: null, rejected: false, updates: { ...readyUpdates, automatic: true, updating: true } });
  await rendered(host => { expect(host.textContent).toContain("Installing a verified update…"); });
  f.status.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: true, pending: null, rejected: false, updates: readyUpdates });
  f.autoUpdate.mockRejectedValue(new Error("unavailable"));
  await rendered(async host => {
    await act(async () => host.querySelector<HTMLButtonElement>('[role="switch"]')!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("could not be changed");
    expect(host.querySelector('[role="switch"]')!.getAttribute("aria-checked")).toBe("false");
  });
});

const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); };
it("shows the setup stage Desktop reports, with a percent only when it was measured", async () => {
  f.native.mockResolvedValue({ supported: true, enrolled: false, installed: false, nodeId: null });
  f.enrollment.mockResolvedValue({ fixture: "grant" });
  let finish!: (value: unknown) => void;
  f.enroll.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  f.status.mockResolvedValue({ nodeId: "same-node", connected: true, enabled: true, pending: null, rejected: false });
  await rendered(async host => {
    // Reading stages never starts a setup; only the click does.
    expect(f.enroll).not.toHaveBeenCalled();
    const stage = () => host.querySelector('[data-testid="contribution-setup-stage"]');
    expect(stage()).toBeNull();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      f.native.mockResolvedValue({ supported: true, enrolled: false, installed: false, nodeId: null, installing: true, setup: { stage: "awaiting-approval" } });
      await act(async () => host.querySelector("button")!.click());
      await settle();
      expect(f.enroll).toHaveBeenCalledOnce();
      expect(stage()?.getAttribute("data-stage")).toBe("awaiting-approval");
      expect(host.textContent).toContain("Waiting for your approval");
      expect(host.textContent).toContain("Setup asks for it only once.");
      expect(host.querySelector('[role="progressbar"]')).toBeNull();
      f.native.mockResolvedValue({ supported: true, enrolled: false, installed: false, nodeId: null, installing: true, setup: { stage: "downloading-gpu", percent: 42 } });
      await act(async () => { vi.advanceTimersByTime(1_500); });
      await settle();
      expect(host.textContent).toContain("Downloading GPU support");
      expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("42");
      expect(host.textContent).toContain("42%");
      // A stage without a measurement shows no bar and no number.
      f.native.mockResolvedValue({ supported: true, enrolled: false, installed: false, nodeId: null, installing: true, setup: { stage: "checking-gpu" } });
      await act(async () => { vi.advanceTimersByTime(1_500); });
      await settle();
      expect(host.textContent).toContain("Testing the GPU");
      expect(host.querySelector('[role="progressbar"]')).toBeNull();
      expect(host.textContent).not.toMatch(/\d\s?%/);
    } finally { vi.useRealTimers(); }
    await act(async () => { finish({ supported: true, enrolled: true, installed: true, nodeId: "same-node" }); });
    await settle();
    expect(stage()).toBeNull();
    expect(f.enroll).toHaveBeenCalledOnce();
    expect(f.control).not.toHaveBeenCalled();
  });
});
it("keeps the plain installing message for an older Desktop that reports no stage", async () => {
  f.native.mockResolvedValue({ supported: true, enrolled: false, installed: false, nodeId: null });
  f.enrollment.mockResolvedValue({ fixture: "grant" });
  let finish!: (value: unknown) => void;
  f.enroll.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await rendered(async host => {
    await act(async () => host.querySelector("button")!.click());
    await settle();
    expect(host.querySelector('[data-testid="contribution-setup-stage"]')).toBeNull();
    expect(host.textContent).toContain("Accept the Windows prompt if it appears.");
    await act(async () => { finish({ supported: true, enrolled: true, installed: true, nodeId: "same-node" }); });
  });
});
