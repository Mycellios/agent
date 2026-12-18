import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { spawn } from "node:child_process";
import { expect, it, vi } from "vitest";
import { runShortcut } from "./dive-keys.js";

vi.mock("node:child_process", async importOriginal => ({
  ...await importOriginal<typeof import("node:child_process")>(), spawn:vi.fn(),
}));

it.each(["darwin","win32"])("reuses the %s arrow host, rejects overlap and discards it on abort or idle",async platformName=>{
  const platform = process.platform;
  const host = () => Object.assign(new EventEmitter(), {
    stdin:new PassThrough(), stdout:new PassThrough(), kill:vi.fn(),
  });
  const first=host(), second=host();
  vi.mocked(spawn).mockReturnValueOnce(first as never).mockReturnValueOnce(second as never);
  vi.useFakeTimers();
  try {
    vi.mocked(spawn).mockClear();
    Object.defineProperty(process,"platform",{value:platformName});
    const controller = new AbortController();
    const move = runShortcut("arrow_up",controller.signal);
    expect(await runShortcut("arrow_down",controller.signal)).toBe("denied");
    expect(first.stdin.read().toString()).toBe("{UP}\n");
    first.stdout.write("sent\r\n");
    expect(await move).toBe("sent");
    const next = runShortcut("arrow_left",controller.signal);
    expect(spawn).toHaveBeenCalledTimes(1);
    controller.abort();
    expect(await next).toBe("denied");
    expect(first.kill).toHaveBeenCalledOnce();
    const retry=runShortcut("arrow_right",new AbortController().signal);
    first.stdout.write("sent\r\n");
    second.stdout.write("sent\r\n");
    expect(await retry).toBe("sent");
    vi.advanceTimersByTime(6000);
    expect(second.kill).toHaveBeenCalledOnce();
  } finally {
    Object.defineProperty(process,"platform",{value:platform});
    vi.useRealTimers();
  }
});
