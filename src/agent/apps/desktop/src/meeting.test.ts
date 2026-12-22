import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { registerMeeting } from "./meeting.js";

const electron = vi.hoisted(() => ({
  handle: vi.fn(),
  execute: vi.fn(),
  destroy: vi.fn(),
}));
vi.mock("electron", () => ({
  ipcMain: { handle: electron.handle },
  session: {
    fromPartition: () =>
      Object.assign(new EventEmitter(), {
        setPermissionCheckHandler() {},
        setPermissionRequestHandler() {},
        setDisplayMediaRequestHandler() {},
        clearStorageData: async () => {},
      }),
  },
  BrowserWindow: class extends EventEmitter {
    id = 42;
    webContents = Object.assign(new EventEmitter(), {
      setAudioMuted() {},
      setWindowOpenHandler() {},
      getURL: () => "https://meet.google.com/abc-defg-hij",
      executeJavaScript: electron.execute,
    });
    async loadURL() {}
    isDestroyed() {
      return electron.destroy.mock.calls.length > 0;
    }
    destroy() {
      electron.destroy();
      this.emit("closed");
    }
  },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function setup() {
  vi.useFakeTimers();
  const cookies = new EventEmitter();
  const sender = Object.assign(new EventEmitter(), { session: { cookies } });
  const scope = { userId: "u", spaceId: "s", botId: "b", threadId: "t" };
  let session = "current";
  const stop = vi.fn();
  const transcribe = vi.fn(async (_id: number, pcm: Float32Array) => ({
    text: String(pcm[0]),
  }));
  registerMeeting(
    {
      stop,
      transcribe,
      run: async () => ({ samples: new Float32Array(1), sampleRate: 16000 }),
    } as never,
    async () => ({ scope, session }),
  );
  const invoke = electron.handle.mock.calls[0]![1];
  const request = (command: string) =>
    invoke(
      { sender },
      {
        ...scope,
        command,
        consent: true,
        guest: "Mico",
        language: "es",
        url: "https://meet.google.com/abc-defg-hij",
      },
    );
  electron.execute.mockImplementation(async (code: string) => {
    if (code.endsWith(".take()")) return Float32Array.of(0);
    if (code.endsWith(".finish()"))
      return [1, 2, 3].map((n) => Float32Array.of(n));
    return true;
  });
  await request("open");
  await request("start");
  return {
    request,
    transcribe,
    stop,
    sender,
    invalidate() {
      session = "other";
      cookies.emit("changed", {}, { name: "better-auth.session_token" });
    },
  };
}

it.each([1, 3])(
  "recovers ordered audio after %i middle failures",
  async (failures) => {
    const { request, transcribe } = await setup();
    let remaining = failures;
    transcribe.mockImplementation(async (_, pcm) => {
      if (pcm[0] === 2 && remaining-- > 0) throw new Error("busy");
      return { text: String(pcm[0]) };
    });
    const result = expect(request("finish")).resolves.toEqual(
      failures === 1 ? "1\n2\n3" : { text: "1\n3", skipped: true },
    );
    await vi.advanceTimersByTimeAsync(3000);
    await result;
    expect(transcribe.mock.calls.map(([, pcm]) => pcm[0])).toEqual(
      failures === 1 ? [1, 2, 2, 3] : [1, 2, 2, 2, 3],
    );
  },
);

it("counts failed polls towards the retry limit", async () => {
  const { request, transcribe } = await setup();
  transcribe
    .mockRejectedValueOnce(Error())
    .mockRejectedValueOnce(Error())
    .mockRejectedValueOnce(Error());
  await expect(request("poll")).rejects.toThrow(/retry/);
  await expect(request("poll")).rejects.toThrow(/retry/);
  const result = expect(request("finish")).resolves.toEqual({
    text: "1\n2\n3",
    skipped: true,
  });
  await vi.advanceTimersByTimeAsync(3000);
  await result;
  expect(transcribe).toHaveBeenCalledTimes(6);
});

it("keeps recognizing after disconnect past the live deadline then restores cleanup", async () => {
  const { request, transcribe, stop } = await setup();
  transcribe.mockImplementation(async (_, pcm) => {
    await new Promise((resolve) => setTimeout(resolve, 16000));
    return { text: String(pcm[0]) };
  });
  await vi.advanceTimersByTimeAsync(3000);
  const result = expect(request("finish")).resolves.toBe("1\n2\n3");
  await vi.advanceTimersByTimeAsync(48000);
  await result;
  await vi.advanceTimersByTimeAsync(55000);
  expect(stop).toHaveBeenLastCalledWith(42);
});

it.each(["leave", "destroy", "invalidate"])(
  "cancels pending retries on %s",
  async (reason) => {
    const { request, transcribe, sender, invalidate, stop } = await setup();
    transcribe.mockRejectedValueOnce(Error("busy"));
    const result = expect(request("finish")).rejects.toThrow("Meeting closed");
    await vi.advanceTimersByTimeAsync(10);
    if (reason === "leave") await request("leave");
    else if (reason === "destroy") sender.emit("destroyed");
    else invalidate();
    await vi.advanceTimersByTimeAsync(3000);
    await result;
    expect(stop).toHaveBeenLastCalledWith(42);
    expect(transcribe).toHaveBeenCalledTimes(1);
  },
);

it("cleans up after failure to extract audio", async () => {
  const { request, stop } = await setup();
  electron.execute.mockRejectedValueOnce(Error("failed"));
  await expect(request("finish")).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(55000);
  expect(stop).toHaveBeenLastCalledWith(42);
  expect(electron.destroy).toHaveBeenCalledOnce();
});
