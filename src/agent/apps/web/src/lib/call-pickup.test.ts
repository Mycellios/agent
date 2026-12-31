import { afterEach, expect, it, vi } from "vitest";
import { pickUp } from "./call-pickup.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("stops ringing immediately on abort and releases a late microphone grant", async () => {
  vi.useFakeTimers();
  const stopTone = vi.fn();
  const close = vi.fn(async () => undefined);
  vi.stubGlobal(
    "AudioContext",
    class {
      currentTime = 0;
      destination = {};
      createOscillator() {
        return { frequency: { value: 0 }, connect: vi.fn(), start: vi.fn(), stop: stopTone };
      }
      createGain() {
        return { gain: { value: 0, setValueAtTime: vi.fn() }, connect: vi.fn() };
      }
      close = close;
    },
  );
  let grant!: (stream: MediaStream) => void;
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: () =>
        new Promise<MediaStream>((resolve) => {
          grant = resolve;
        }),
    },
  });
  const controller = new AbortController();
  const pending = pickUp(controller.signal);
  controller.abort();
  expect(stopTone).toHaveBeenCalledOnce();
  await pending;
  expect(vi.getTimerCount()).toBe(0);
  const stopTrack = vi.fn();
  grant({ getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream);
  await Promise.resolve();
  expect(stopTrack).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

it.each([true, false])("bounds an unanswered microphone probe and releases all late tracks (ring: %s)", async ring => {
  vi.useFakeTimers();
  let grant!: (stream: MediaStream) => void;
  vi.stubGlobal("navigator", {
    mediaDevices: { getUserMedia: () => new Promise<MediaStream>(resolve => { grant = resolve; }) },
  });
  const connected = vi.fn();
  const pending = pickUp(new AbortController().signal, { ring }).then(connected);
  await vi.advanceTimersByTimeAsync(7999);
  expect(connected).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await pending;
  expect(connected).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  const stop = vi.fn();
  grant({ getTracks: () => [{ stop }, { stop }] } as unknown as MediaStream);
  await Promise.resolve();
  expect(stop).toHaveBeenCalledTimes(2);
});

it.each(["NotAllowedError", "SecurityError"])(
  "returns a confirmed microphone refusal (%s)",
  async (name) => {
    const getUserMedia = vi.fn().mockRejectedValue(new DOMException("Blocked", name));
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    await expect(pickUp(new AbortController().signal, { ring: false })).resolves.toBe("denied");
    expect(getUserMedia).toHaveBeenCalledOnce();
  },
);

it("allows the selected transport to recover a temporary device fault", async () => {
  const getUserMedia = vi.fn().mockRejectedValue(new DOMException("In use", "NotReadableError"));
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  await expect(pickUp(new AbortController().signal, { ring: false })).resolves.toBeUndefined();
});
