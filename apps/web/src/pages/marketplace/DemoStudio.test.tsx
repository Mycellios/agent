// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (parts: TemplateStringsArray | { message: string }, ...values: unknown[]) =>
      "raw" in parts ? String.raw(parts, ...values) : parts.message,
    i18n: { locale: "en" },
  }),
}));
const { demo, media } = vi.hoisted(() => ({ demo: vi.fn(), media: vi.fn() }));
vi.mock("../../lib/rpc", () => ({ rpc: { models: { mycelliosDemoVideo: demo, mycelliosMedia: media } } }));
import { DemoStudio } from "./DemoStudio";

let root: ReturnType<typeof createRoot>;
let node: HTMLDivElement;
const onBack = vi.fn();
const INFO = { viewer: "alice", maxSeconds: 180, serviceFeeBasisPoints: 400 };
const VIDEO = { data: btoa("mp4-bytes"), mediaType: "video/mp4" };
const actions = () => demo.mock.calls.map(([value]) => value.action as string);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:demo"), revokeObjectURL: vi.fn() }));
});
afterEach(() => {
  if (root) act(() => root.unmount());
  node?.remove(); demo.mockReset(); media.mockReset(); onBack.mockReset(); sessionStorage.clear(); vi.useRealTimers();
});
async function mount() {
  node = document.createElement("div"); document.body.append(node); root = createRoot(node);
  await act(async () => root.render(<DemoStudio onBack={onBack} />));
}
const button = (text: string) => [...node.querySelectorAll("button")].find(item => item.textContent === text)!;
const click = (text: string) => act(async () => button(text).click());
async function fill(label: string, value: string, index = 0) {
  await act(async () => {
    const field = [...node.querySelectorAll("label")].filter(item => item.textContent?.startsWith(label))[index]!.querySelector("input,textarea")! as HTMLInputElement;
    const proto = field.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function fillValid() { await fill("Site to record", "https://example.com"); await fill("Caption", "Welcome"); }
const SAVED = "11111111-2222-3333-4444-555555555555";
const stored = () => JSON.parse(sessionStorage.getItem("demo-studio-alice") ?? "null");
const INPUT = { url: "https://example.com", format: "16x9", voice: false, scenes: [{ caption: "Welcome" }] };
/** A purchase as the page saves it before execute: the exact input and quote token under one key. */
function savePurchase(over: Partial<{ expiresAt: number; savedAt: number }> = {}) {
  sessionStorage.setItem("demo-studio-alice", JSON.stringify({ key: SAVED, input: INPUT, quoteToken: "signed-quote", expiresAt: Date.now() - 1000, savedAt: Date.now() - 600_000, ...over }));
}
const completed = { status: "completed", response: { formats: ["16x9"], seconds: 12, mycellios: { creditsMicrounits: 62400 } } };

function service(overrides: Partial<Record<string, unknown>> = {}) {
  demo.mockImplementation(async ({ action }) => {
    if (action in overrides) { const value = overrides[action]; if (value instanceof Error) throw value; return typeof value === "function" ? (value as () => unknown)() : value; }
    if (action === "info") return INFO;
    if (action === "quote") return { maximumMicrounits: 624000, token: "signed-quote" };
    if (action === "execute") return { status: "submitted" };
    if (action === "status") return completed;
    if (action === "content") return VIDEO;
    if (action === "done") return { status: "done" };
    throw new Error("unexpected " + action);
  });
}

it("quotes, shows the fee-inclusive ceiling, executes once under a saved key, polls and shows the video without calling done", async () => {
  vi.useFakeTimers();
  let status = 0; let savedAtExecute: string | null = null;
  service({
    execute: () => { savedAtExecute = stored()?.key; return { status: "running" }; },
    status: () => (++status < 2 ? { status: "running" } : completed),
  });
  await mount(); await fillValid();
  expect(node.textContent).toContain("English only");
  await click("See price");
  expect(node.textContent).toContain("Up to 0.624 Credits");
  expect(node.textContent).toContain("Includes the 4% Mycellios service fee");
  expect(actions()).toEqual(["info", "quote"]);
  const quoted = JSON.parse(demo.mock.calls[1]![0].payload);
  expect(quoted).toMatchObject({ url: "https://example.com", format: "16x9", voice: false, scenes: [{ caption: "Welcome" }] });
  await click("Create and use Credits");
  const execute = demo.mock.calls.find(([value]) => value.action === "execute")![0];
  expect(execute.key).toMatch(/^[a-f0-9-]{36}$/); expect(savedAtExecute).toBe(execute.key);
  expect(JSON.parse(execute.payload)).toEqual({ input: quoted, quoteToken: "signed-quote" });
  expect(node.textContent).toContain("being recorded");
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(node.querySelector("video")).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(node.querySelector("video")?.getAttribute("src")).toBe("blob:demo");
  expect(node.querySelector("a[download]")).not.toBeNull();
  expect(node.textContent).toContain("0.0624 Credits used");
  expect(actions().filter(action => action === "execute")).toHaveLength(1);
  expect(actions()).not.toContain("done");
  expect(stored()).toMatchObject({ key: execute.key, quoteToken: "signed-quote", input: quoted });
});

it("recovers a purchase after a reload from status reads only, never a second execute", async () => {
  const saved = SAVED; savePurchase();
  service(); await mount();
  expect(actions()).toEqual(["info", "status", "content"]);
  expect(JSON.parse(demo.mock.calls[1]![0].payload)).toEqual({ idempotencyKey: saved });
  expect(node.querySelector("video")).not.toBeNull();
  expect(actions()).not.toContain("execute"); expect(actions()).not.toContain("quote");
});

it("does not replay execute when its answer is lost; it reads the same key's status", async () => {
  vi.useFakeTimers();
  service({ execute: new Error("socket closed"), status: { status: "running" } });
  await mount(); await fillValid(); await click("See price"); await click("Create and use Credits");
  expect(node.textContent).toContain("There is no need to send it again");
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(actions().filter(action => action === "execute")).toHaveLength(1);
  expect(actions()).toContain("status");
  expect(stored().key).toMatch(/^[a-f0-9-]{36}$/);
});

it("explains a refused price with the specific reason and no charge", async () => {
  service({ quote: { status: "refused", code: "demo_video_too_long" } });
  await mount(); await fillValid(); await click("See price");
  expect(node.textContent).toContain("longer than the 180 second limit");
  expect(node.textContent).toContain("No Credits were charged");
  expect(node.textContent).not.toContain("Create and use Credits");
});

it("keeps validation on the page and names what to fix without asking the service", async () => {
  service(); await mount();
  await fill("Site to record", "http://localhost:3000");
  await click("See price");
  expect(node.querySelector('[role="alert"]')?.textContent).toContain("public https address");
  expect(node.querySelector('[role="alert"]')?.textContent).toContain("Scene 1: add a page, caption, voiceover or action.");
  await fill("Site to record", "https://10.0.0.1");
  await click("See price");
  expect(node.textContent).toContain("Use a public website");
  await fill("Page on the site", "//evil.example");
  await fill("Site to record", "https://example.com");
  await click("See price");
  expect(node.textContent).toContain("Scene 1: the page must be a path on the same site");
  expect(actions()).toEqual(["info"]);
});

it("calls done only after the person downloads the video or presses Finish", async () => {
  const saved = SAVED; savePurchase();
  service(); await mount();
  expect(actions()).not.toContain("done");
  const link = node.querySelector("a[download]") as HTMLAnchorElement;
  link.addEventListener("click", event => event.preventDefault());
  await act(async () => link.click());
  expect(actions().filter(action => action === "done")).toHaveLength(1);
  expect(JSON.parse(demo.mock.calls.find(([value]) => value.action === "done")![0].payload)).toEqual({ idempotencyKey: saved });
  expect(sessionStorage.getItem("demo-studio-alice")).toBeNull();
  expect(node.textContent).toContain("Create another demo");
});

it("finishes without downloading when asked", async () => {
  savePurchase();
  service(); await mount(); await click("Finish");
  expect(actions().filter(action => action === "done")).toHaveLength(1);
});

it("explains a recording that never started once the grace window is long over: nothing was charged", async () => {
  savePurchase({ expiresAt: Date.now() - 400_000 });
  service({ status: { status: "not_submitted" } }); await mount();
  expect(node.textContent).toContain("No Credits were charged");
  expect(sessionStorage.getItem("demo-studio-alice")).toBeNull();
  expect(actions()).not.toContain("execute"); expect(actions()).not.toContain("content");
});

it("reports a failed render as uncharged", async () => {
  savePurchase();
  service({ status: { status: "failed" } }); await mount();
  expect(node.textContent).toContain("The recording could not be completed.");
  expect(node.textContent).toContain("No Credits were charged");
});

it("guards Back while there is unsaved work", async () => {
  service(); await mount();
  await click("Add a scene");
  await act(async () => (node.querySelector('button[aria-label="Remove scene 2"]') as HTMLButtonElement).click());
  await act(async () => (node.querySelector('button[aria-label="Volver a Hifa Store"]') as HTMLButtonElement).click());
  expect(onBack).toHaveBeenCalledTimes(1);
  onBack.mockReset();
  await fill("Caption", "Work in progress");
  const back = () => act(async () => (node.querySelector('button[aria-label="Volver a Hifa Store"]') as HTMLButtonElement).click());
  await back();
  expect(onBack).not.toHaveBeenCalled();
  expect(node.querySelector('[role="alertdialog"]')).not.toBeNull();
  await click("Stay"); expect(node.querySelector('[role="alertdialog"]')).toBeNull();
  await back(); await click("Leave"); expect(onBack).toHaveBeenCalledTimes(1);
});

it("round-trips the screenplay through the JSON editor and keeps actions the form cannot show", async () => {
  service(); await mount(); await fillValid();
  await click("Advanced: edit JSON");
  const area = node.querySelector("textarea") as HTMLTextAreaElement;
  const first = JSON.parse(area.value);
  expect(first).toMatchObject({ url: "https://example.com", format: "16x9", voice: false, scenes: [{ caption: "Welcome" }] });
  const edited = { ...first, format: "9x16", voice: true, scenes: [{ url: "/pricing", caption: "Plans", zoom: 2, actions: [{ hover: "#a" }, { click: "#b" }] }, { caption: "Two", actions: [{ click: "#buy" }] }] };
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, JSON.stringify(edited));
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Back to the form");
  expect((node.querySelector("select") as HTMLSelectElement).value).toBe("9x16");
  expect(node.textContent).toContain("This scene has advanced actions");
  await click("See price");
  expect(JSON.parse(demo.mock.calls.find(([value]) => value.action === "quote")![0].payload)).toEqual(edited);
});

it("rejects invalid JSON without losing the form", async () => {
  service(); await mount(); await fillValid(); await click("Advanced: edit JSON");
  const area = node.querySelector("textarea") as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "{ nope");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(node.textContent).toContain("This is not valid JSON.");
  expect(button("Back to the form").disabled).toBe(true);
  expect(button("See price").disabled).toBe(true);
});

it("shows only the disabled state, no form, price or top-up, when the service is off", async () => {
  demo.mockRejectedValue(Object.assign(new Error("off"), { code: "PRECONDITION_FAILED" }));
  await mount();
  expect(node.textContent).toContain("Demo Studio is not active yet");
  expect(node.textContent).toContain("No Credits have been spent");
  expect(node.querySelector("input")).toBeNull();
  expect(node.textContent).not.toContain("Add 5 Credits");
  expect(node.querySelector('[role="alert"]')).toBeNull();
  expect(actions()).toEqual(["info"]);
});

it("offers a top-up only once the service answered", async () => {
  service(); media.mockResolvedValue({ url: "https://checkout.stripe.com/c/x" });
  await mount(); await click("Add 5 Credits · 5 USD");
  expect(media.mock.calls[0]![0]).toMatchObject({ action: "checkout", expectedUserId: "alice" });
  expect(node.querySelector('a[href^="https://checkout.stripe.com/"]')).not.toBeNull();
});

it("after a reload with an execute still in flight, re-sends the same purchase once and resumes polling", async () => {
  vi.useFakeTimers();
  savePurchase({ expiresAt: Date.now() + 30_000, savedAt: Date.now() - 5000 });
  let reads = 0;
  service({ status: () => (++reads === 1 ? { status: "not_submitted" } : reads < 4 ? { status: "running" } : completed), execute: { status: "running" } });
  await mount();
  const executes = demo.mock.calls.filter(([value]) => value.action === "execute");
  expect(executes).toHaveLength(1);
  expect(executes[0]![0].key).toBe(SAVED);
  expect(JSON.parse(executes[0]![0].payload)).toEqual({ input: INPUT, quoteToken: "signed-quote" });
  expect(stored().key).toBe(SAVED);
  expect(node.textContent).not.toContain("No Credits were charged");
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
  expect(node.querySelector("video")).not.toBeNull();
  // One purchase only: the saved key, no new quote and no second execute.
  expect(actions().filter(action => action === "execute")).toHaveLength(1);
  expect(actions()).not.toContain("quote");
  expect(new Set(demo.mock.calls.map(([value]) => value.key).filter(Boolean))).toEqual(new Set([SAVED]));
});

it("with an expired quote keeps reading status for the grace window before calling it not submitted", async () => {
  vi.useFakeTimers();
  savePurchase({ expiresAt: Date.now() - 1000, savedAt: Date.now() - 61_000 });
  service({ status: { status: "not_submitted" } });
  await mount();
  expect(actions()).not.toContain("execute");
  expect(node.textContent).not.toContain("No Credits were charged");
  expect(stored().key).toBe(SAVED);
  for (let elapsed = 0; elapsed < 150_000; elapsed += 15_000) await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(node.textContent).not.toContain("No Credits were charged");
  expect(stored().key).toBe(SAVED);
  const readsBefore = actions().filter(action => action === "status").length;
  expect(readsBefore).toBeGreaterThan(5);
  for (let elapsed = 0; elapsed < 60_000; elapsed += 15_000) await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(node.textContent).toContain("The recording was not started.");
  expect(node.textContent).toContain("No Credits were charged");
  expect(sessionStorage.getItem("demo-studio-alice")).toBeNull();
  expect(actions()).not.toContain("execute"); expect(actions()).not.toContain("quote"); expect(actions()).not.toContain("content");
});

it("settles into the purchase when status turns up during the grace window", async () => {
  vi.useFakeTimers();
  savePurchase({ expiresAt: Date.now() - 1000, savedAt: Date.now() - 61_000 });
  let reads = 0;
  service({ status: () => (++reads < 3 ? { status: "not_submitted" } : completed) });
  await mount();
  await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
  expect(node.querySelector("video")).not.toBeNull();
  expect(actions()).not.toContain("execute");
});

it("a re-sent execute that answers not_submitted inside the grace window keeps the key and keeps polling", async () => {
  vi.useFakeTimers();
  savePurchase({ expiresAt: Date.now() + 5000, savedAt: Date.now() - 5000 });
  let reads = 0;
  service({
    execute: { status: "not_submitted", code: "managed_quote_expired_or_changed" },
    status: () => (++reads < 6 ? { status: "not_submitted" } : completed),
  });
  await mount();
  expect(actions().filter(action => action === "execute")).toHaveLength(1);
  expect(stored().key).toBe(SAVED);
  expect(node.textContent).not.toContain("No Credits were charged");
  expect(node.textContent).not.toContain("price changed");
  for (let elapsed = 0; elapsed < 40_000; elapsed += 5000) await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(node.querySelector("video")).not.toBeNull();
  expect(actions().filter(action => action === "execute")).toHaveLength(1);
  expect(new Set(demo.mock.calls.map(([value]) => value.key).filter(Boolean))).toEqual(new Set([SAVED]));
});

it("shows the recorder's reason when a status read says failed", async () => {
  savePurchase();
  service({ status: { status: "failed", code: "demo_video_failed", message: "The page never finished loading" } });
  await mount();
  expect(node.textContent).toContain("The recording failed: The page never finished loading");
  expect(node.textContent).toContain("No Credits were charged");
  expect(sessionStorage.getItem("demo-studio-alice")).toBeNull();
});

it("never reuses a finished purchase key for the next demo, and startOver clears stale errors and prompts", async () => {
  savePurchase();
  service({ content: Object.assign(new Error("gone"), { code: "NOT_FOUND" }), quote: { maximumMicrounits: 500_000, token: "new-quote", expiresAt: Date.now() + 60_000 } });
  await mount();
  expect(node.textContent).toContain("no longer available");
  expect(sessionStorage.getItem("demo-studio-alice")).toBeNull();
  await click("Create another demo");
  await fillValid(); await click("See price"); await click("Create and use Credits");
  const execute = demo.mock.calls.find(([value]) => value.action === "execute")![0];
  expect(execute.key).toMatch(/^[a-f0-9-]{36}$/);
  expect(execute.key).not.toBe(SAVED);
  expect(stored().key).toBe(execute.key);
});

it("startOver after Finish uses a fresh key and clears the leave prompt and errors", async () => {
  savePurchase();
  service({ quote: { maximumMicrounits: 500_000, token: "new-quote", expiresAt: Date.now() + 60_000 } });
  await mount(); await click("Finish");
  expect(sessionStorage.getItem("demo-studio-alice")).toBeNull();
  await click("Create another demo");
  expect(node.querySelector('[role="alertdialog"]')).toBeNull(); expect(node.querySelector('[role="alert"]')).toBeNull();
  await fillValid(); await click("See price"); await click("Create and use Credits");
  expect(demo.mock.calls.find(([value]) => value.action === "execute")![0].key).not.toBe(SAVED);
});

async function editJsonText(text: string) {
  const area = node.querySelector("textarea") as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
it("any JSON edit, even an invalid one, removes the price card so a stale price cannot be used", async () => {
  service(); await mount(); await fillValid(); await click("See price");
  expect(button("Create and use Credits")).toBeDefined();
  await click("Advanced: edit JSON");
  expect(button("Create and use Credits")).toBeDefined();
  await editJsonText('{"url": "https://other.example"');
  expect(button("Create and use Credits")).toBeUndefined();
  await editJsonText(JSON.stringify({ url: "https://other.example", scenes: [{ caption: "x" }] }));
  expect(button("Create and use Credits")).toBeUndefined();
  expect(actions()).not.toContain("execute");
});

it("the price card never comes back after a failed or uncertain purchase", async () => {
  vi.useFakeTimers();
  service({ execute: new Error("socket closed"), status: { status: "failed" } });
  await mount(); await fillValid(); await click("See price"); await click("Create and use Credits");
  expect(button("Create and use Credits")).toBeUndefined();
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(button("Create and use Credits")).toBeUndefined();
  expect(node.textContent).toContain("The recording could not be completed.");
});

it("the price card is gone after the API refuses before anything was sent", async () => {
  service({ execute: Object.assign(new Error("bad"), { code: "BAD_REQUEST" }) });
  await mount(); await fillValid(); await click("See price"); await click("Create and use Credits");
  expect(button("Create and use Credits")).toBeUndefined();
  expect(node.textContent).toContain("Nothing was sent and no Credits were charged");
  expect(sessionStorage.getItem("demo-studio-alice")).toBeNull();
});

it("says a rejected screenplay is invalid and that nothing was charged when the price check fails", async () => {
  service({ quote: Object.assign(new Error("This demo is not valid."), { code: "BAD_REQUEST" }) });
  await mount(); await fillValid(); await click("See price");
  expect(node.querySelector('[role="alert"]')?.textContent).toContain("cannot use this screenplay");
  expect(node.querySelector('[role="alert"]')?.textContent).toContain("No Credits were charged");
});

it("finishing is not dropped by a top-up in flight, and saved is only set once done succeeded", async () => {
  savePurchase();
  let release!: (value: unknown) => void;
  media.mockImplementation(() => new Promise(resolve => { release = resolve; }));
  let failDone = true;
  service({ done: () => { if (failDone) throw new Error("offline"); return { status: "done" }; } });
  await mount();
  act(() => { button("Add 5 Credits · 5 USD")!.click(); });
  const link = node.querySelector("a[download]") as HTMLAnchorElement;
  link.addEventListener("click", event => event.preventDefault());
  await act(async () => link.click());
  expect(actions().filter(action => action === "done")).toHaveLength(1);
  expect(node.textContent).toContain("Press Finish to try again");
  expect(stored().key).toBe(SAVED);
  failDone = false;
  await click("Finish");
  expect(actions().filter(action => action === "done")).toHaveLength(2);
  expect(sessionStorage.getItem("demo-studio-alice")).toBeNull();
  expect(node.textContent).not.toContain("Press Finish to try again");
  await act(async () => { release({ url: "https://checkout.stripe.com/c/1" }); });
});

it("hides Load video while the video is being fetched", async () => {
  savePurchase();
  let release!: (value: unknown) => void;
  service({ content: () => new Promise(resolve => { release = resolve; }) });
  await mount();
  expect(button("Load video")).toBeUndefined();
  expect(node.textContent).toContain("Loading your video");
  await act(async () => { release(VIDEO); });
  expect(node.querySelector("video")).not.toBeNull();
});
