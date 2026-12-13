// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

let host: typeof import("./android-host");
let share: typeof import("./android-share");
const ID = "3f2b0c9e-1d2a-4c5b-8e7f-0a1b2c3d4e5f";
const port = { postMessage: vi.fn(), onmessage: undefined as undefined | ((event: { data: string }) => void) };
const reply = (data: unknown) => port.onmessage!({ data: JSON.stringify(data) });
const sent = () => port.postMessage.mock.calls.map((call) => JSON.parse(call[0] as string));

beforeEach(async () => {
  vi.resetModules();
  port.postMessage.mockReset();
  port.onmessage = undefined;
  window.MycelliosNative = port;
  host = await import("./android-host");
  share = await import("./android-share");
  host.installAndroidHost();
});
afterEach(() => { delete window.MycelliosNative; });

function offer(meta: unknown) {
  const listener = vi.fn();
  window.addEventListener("mycellios:share", listener);
  reply({ type: "share", id: ID, text: JSON.stringify(meta) });
  window.removeEventListener("mycellios:share", listener);
  return listener;
}

it("pulls each shared file in bounded chunks and releases the native copy", async () => {
  const listener = offer({ title: "Trip", text: "Photos", files: [{ name: "a.txt", type: "text/plain", size: 5 }] });
  expect(listener).toHaveBeenCalledOnce();
  port.postMessage.mockImplementation((raw: string) => {
    const message = JSON.parse(raw);
    if (message.type !== "share-read") return;
    expect(message).toMatchObject({ share: ID, file: 0 });
    const chunk = message.offset === 0 ? "hel" : "lo";
    queueMicrotask(() => reply({ type: "share-data", id: message.id, text: btoa(chunk) }));
  });
  const result = await share.takeAndroidShare();
  expect(result?.failed).toEqual([]);
  expect(result?.content).toMatchObject({ title: "Trip", text: "Photos", url: "" });
  expect(result?.content.files[0]?.name).toBe("a.txt");
  expect(await result?.content.files[0]?.text()).toBe("hello");
  expect(sent().map((message) => message.type)).toEqual(["ready", "share-read", "share-read", "share-done"]);
  expect(sent().at(-1)).toEqual({ type: "share-done", share: ID });
  expect(await share.takeAndroidShare()).toBeNull();
});

it("reports a file the host cannot serve and keeps the rest of the share", async () => {
  offer({ text: "notes", files: [{ name: "gone.pdf", type: "application/pdf", size: 10 }] });
  port.postMessage.mockImplementation((raw: string) => {
    const message = JSON.parse(raw);
    if (message.type === "share-read") queueMicrotask(() => reply({ type: "error", id: message.id, error: "gone" }));
  });
  const result = await share.takeAndroidShare();
  expect(result?.failed).toEqual(["gone.pdf"]);
  expect(result?.content.text).toBe("notes");
  expect(result?.content.files).toEqual([]);
});

it("validates the host's metadata", () => {
  expect(share.parseAndroidShare("bad id", "{}")).toBeNull();
  expect(share.parseAndroidShare(ID, "not json")).toBeNull();
  expect(share.parseAndroidShare(ID, JSON.stringify({ text: "" }))).toBeNull();
  const meta = share.parseAndroidShare(ID, JSON.stringify({
    text: "y".repeat(40_000),
    files: [
      { name: "../a/b.png", type: "image/png", size: 3 },
      { name: "big.zip", type: "application/zip", size: 11 * 1024 * 1024 },
      { name: "odd", type: "not a type", size: 1 },
      { name: "neg", type: "text/plain", size: -1 },
      ...Array.from({ length: 30 }, (_, index) => ({ name: `f${index}`, type: "text/plain", size: 1 })),
    ],
  }));
  expect(meta?.text).toHaveLength(32_000);
  expect(meta?.files[0]?.name).toBe("..ab.png");
  expect(meta?.files.some((file) => file.name === "big.zip" || file.name === "neg")).toBe(false);
  expect(meta?.files.find((file) => file.name === "odd")?.type).toBe("");
  expect(meta?.files.length).toBeLessThanOrEqual(20);
});

it("has no share offer in an ordinary browser", async () => {
  delete window.MycelliosNative;
  expect(await share.takeAndroidShare()).toBeNull();
});
