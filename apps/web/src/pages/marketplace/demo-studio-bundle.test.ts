// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Drives the externally kept Demo Studio bundle against a fake host; skipped when the folder is absent. */
const here = dirname(fileURLToPath(import.meta.url));
const folder = process.env.HIFA_DEMO_STUDIO_DIR ?? resolve(here, "../../../../../../../../hifa-apps/demo-studio");
const ID = "11111111-2222-4333-8444-555555555555";

describe.skipIf(!existsSync(join(folder, "index.html")))("Demo Studio bundle behaviour (external folder)", () => {
  const video = {
    quote: vi.fn(), record: vi.fn(), status: vi.fn(), file: vi.fn(), list: vi.fn(), release: vi.fn(),
  };
  const downloads = { save: vi.fn() };
  const storage = { get: vi.fn(), set: vi.fn(), delete: vi.fn() };
  const grant = (name: string) => (name === "video" ? video : name === "downloads" ? downloads : name === "storage" ? storage : null);
  const byId = (id: string) => document.getElementById(id) as HTMLElement & { value: string; disabled: boolean };
  const settle = async () => {
    for (let i = 0; i < 12; i++) await vi.advanceTimersByTimeAsync(400);
  };
  async function boot(use: (name: string) => unknown = grant) {
    const html = readFileSync(join(folder, "index.html"), "utf8");
    document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>")).replace(/<script[\s\S]*?<\/script>/g, "");
    (window as unknown as { mycellios: unknown }).mycellios = { use: async (name: string) => use(name) };
    URL.createObjectURL = vi.fn(() => "blob:fake");
    URL.revokeObjectURL = vi.fn();
    window.eval(readFileSync(join(folder, "app.js"), "utf8"));
    await settle();
  }
  beforeEach(() => {
    vi.useFakeTimers();
    for (const fn of [...Object.values(video), ...Object.values(storage), downloads.save]) fn.mockReset();
    video.list.mockResolvedValue([]);
    storage.get.mockResolvedValue(null);
    storage.set.mockResolvedValue(undefined);
  });
  afterEach(() => vi.useRealTimers());

  it("says so, and offers nothing to record, when the host does not grant video", async () => {
    await boot((name) => (name === "video" ? null : grant(name)));
    expect(byId("unavailable").hidden).toBe(false);
    expect(byId("editor").hidden).toBe(true);
  });

  it("refuses a private site before asking the host for a price", async () => {
    await boot();
    byId("f-url").value = "https://10.0.0.5/";
    byId("f-url").dispatchEvent(new Event("input"));
    byId("scenes").querySelector("input")!.value = "/x";
    byId("see-price").click();
    await settle();
    expect(byId("issues").hidden).toBe(false);
    expect(byId("issues").textContent).toMatch(/public website/);
    expect(video.quote).not.toHaveBeenCalled();
  });

  it("quotes, records, waits, shows the video, downloads it and releases it", async () => {
    video.quote.mockResolvedValue({ maximumCredits: 0.52, seconds: 180 });
    video.record.mockResolvedValue({ id: ID });
    video.status.mockResolvedValueOnce({ status: "recording" }).mockResolvedValue({ status: "ready", seconds: 20, credits: 0.104 });
    video.file.mockResolvedValue(new Blob(["mp4"], { type: "video/mp4" }));
    video.release.mockResolvedValue(true);
    await boot();
    byId("f-url").value = "https://example.com";
    byId("f-url").dispatchEvent(new Event("input"));
    const caption = byId("scenes").querySelectorAll("input")[1]!;
    caption.value = "Welcome";
    caption.dispatchEvent(new Event("input"));
    byId("see-price").click();
    await settle();
    expect(video.quote).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://example.com", scenes: [{ caption: "Welcome" }] }),
    );
    expect(byId("price").hidden).toBe(false);
    expect(byId("price-line").textContent).toBe("Up to 0.52 Credits");
    // The page never offers a key: record() takes the screenplay and nothing else.
    byId("record").click();
    await settle();
    expect(video.record).toHaveBeenCalledOnce();
    expect(video.record.mock.calls[0]).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(video.status).toHaveBeenCalledWith(ID);
    expect(byId("result").hidden).toBe(false);
    expect(video.file).toHaveBeenCalledWith(ID);
    expect((byId("player") as unknown as HTMLVideoElement).src).toContain("blob:fake");
    expect(byId("result-cost").textContent).toContain("0.104 Credits used");
    // Nothing is released until the person has the file.
    expect(video.release).not.toHaveBeenCalled();
    byId("download").click();
    await settle();
    expect(downloads.save).toHaveBeenCalledWith("demo-16x9.mp4", expect.any(Blob), "video/mp4");
    expect(video.release).toHaveBeenCalledExactlyOnceWith(ID);
    expect(byId("again").hidden).toBe(false);
  });

  it("does not send anything when the viewer declines the host's price card", async () => {
    video.quote.mockResolvedValue({ maximumCredits: 0.52, seconds: 180 });
    video.record.mockRejectedValue(Object.assign(new Error("declined"), { code: "refused" }));
    await boot();
    byId("f-url").value = "https://example.com";
    byId("f-url").dispatchEvent(new Event("input"));
    byId("scenes").querySelectorAll("input")[1]!.value = "Hi";
    byId("scenes").querySelectorAll("input")[1]!.dispatchEvent(new Event("input"));
    byId("see-price").click();
    await settle();
    byId("record").click();
    await settle();
    expect(byId("notice").textContent).toMatch(/no Credits were charged/);
    expect(byId("editor").hidden).toBe(false);
    expect(video.status).not.toHaveBeenCalled();
  });

  it("after a reload picks up a recording in progress from the host without recording again", async () => {
    video.list.mockResolvedValue([{ id: ID, startedAt: 1, format: "16x9" }]);
    video.status.mockResolvedValue({ status: "recording" });
    await boot();
    await vi.advanceTimersByTimeAsync(1000);
    expect(video.status).toHaveBeenCalledWith(ID);
    expect(video.record).not.toHaveBeenCalled();
    expect(byId("progress").hidden).toBe(false);
    expect(byId("editor").hidden).toBe(true);
  });

  it("after a lost answer finds the recording through the host's list instead of recording again", async () => {
    video.quote.mockResolvedValue({ maximumCredits: 0.52, seconds: 180 });
    // The recording exists only once record() was sent; an older one must never be mistaken for it.
    video.record.mockImplementation(async () => {
      video.list.mockResolvedValue([{ id: "99999999-2222-4333-8444-555555555555", startedAt: 0, format: "16x9" }, { id: ID, startedAt: 1, format: "16x9" }]);
      throw Object.assign(new Error("no answer"), { code: "timeout" });
    });
    video.status.mockResolvedValue({ status: "recording" });
    await boot();
    byId("f-url").value = "https://example.com";
    byId("f-url").dispatchEvent(new Event("input"));
    byId("scenes").querySelectorAll("input")[1]!.value = "Hi";
    byId("scenes").querySelectorAll("input")[1]!.dispatchEvent(new Event("input"));
    byId("see-price").click();
    await settle();
    video.list.mockResolvedValue([{ id: "99999999-2222-4333-8444-555555555555", startedAt: 0, format: "16x9" }]);
    byId("record").click();
    await settle();
    expect(video.record).toHaveBeenCalledOnce();
    expect(video.status).toHaveBeenCalledWith(ID);
    expect(byId("progress").hidden).toBe(false);
  });
});
