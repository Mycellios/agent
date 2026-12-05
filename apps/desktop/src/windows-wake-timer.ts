import { createRequire } from "node:module";
import type { WakeTimer } from "./routine-wake.js";

/** Milliseconds between the FILETIME epoch (1601) and the Unix epoch. */
const FILETIME_EPOCH_OFFSET_MS = 11_644_473_600_000n;

type Kernel32 = {
  create: (attributes: null, manualReset: number, name: null) => unknown;
  set: (timer: unknown, dueTime: Buffer, period: number, routine: null, argument: null, resume: number) => number;
  cancel: (timer: unknown) => number;
  close: (handle: unknown) => number;
};

/** An absolute due time for SetWaitableTimer: a positive FILETIME in 100 ns units. */
export function windowsDueTime(at: number): Buffer {
  const due = Buffer.alloc(8);
  due.writeBigInt64LE((BigInt(Math.floor(at)) + FILETIME_EPOCH_OFFSET_MS) * 10_000n);
  return due;
}

function loadKernel32(): Kernel32 {
  const koffi = createRequire(import.meta.url)("koffi");
  const kernel32 = koffi.load("kernel32.dll");
  return {
    create: kernel32.func("void * __stdcall CreateWaitableTimerW(void *attributes, int manualReset, const char16_t *name)"),
    set: kernel32.func("int __stdcall SetWaitableTimer(void *timer, const void *dueTime, int32_t period, void *routine, void *argument, int resume)"),
    cancel: kernel32.func("int __stdcall CancelWaitableTimer(void *timer)"),
    close: kernel32.func("int __stdcall CloseHandle(void *handle)"),
  };
}

/**
 * A wake-capable waitable timer of this process (specs/pc-away-work/spec.md §7). Windows wakes a
 * sleeping PC for it when the power plan's "Allow wake timers" permits; the handle lives with
 * the app, so a closed Desktop sets nothing. Undefined where the native call is unavailable.
 */
export function windowsWakeTimer(load: () => Kernel32 = loadKernel32): WakeTimer | undefined {
  let api: Kernel32;
  let handle: unknown;
  try {
    api = load();
    handle = api.create(null, 1, null);
  } catch {
    return undefined;
  }
  if (!handle) return undefined;
  let open = true;
  return {
    set(at) {
      if (!open) return false;
      try {
        return api.set(handle, windowsDueTime(at), 0, null, null, 1) !== 0;
      } catch {
        return false;
      }
    },
    cancel() {
      if (!open) return;
      try { api.cancel(handle); } catch { /* the timer ends with the process */ }
    },
    close() {
      if (!open) return;
      open = false;
      try { api.cancel(handle); api.close(handle); } catch { /* the handle ends with the process */ }
    },
  };
}
