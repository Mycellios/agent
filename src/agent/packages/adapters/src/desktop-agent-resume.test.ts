import { describe, expect, it, vi } from "vitest";
import { parseDesktopDiagnostic } from "@mycellios/contracts";
import { resumableAgentFrames, sendWhileResuming, transientRelayFailure, type DesktopAgentLink } from "./desktop-agent-resume.js";
import { ComputerUpdatingError } from "./computer-errors.js";

const OPERATION = "0b6f3c1e-8d2a-4f5b-9c7d-1e2f3a4b5c6d";
const numbered = (seq: number, text: string) => JSON.stringify({ seq, data: Buffer.from(text).toString("base64") }) + "\n";
/** An answer stream that delivers these lines and then either ends or breaks. */
function answer(lines: string[], end: "close" | "break" = "close", headers: Record<string, string> = { "x-mycellios-desktop-resume": "1" }) {
  const queue = [...lines];
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const line = queue.shift();
      if (line !== undefined) controller.enqueue(new TextEncoder().encode(line));
      else if (end === "close") controller.close(); else controller.error(new TypeError("terminated"));
    },
  });
  return new Response(body, { headers: { "x-mycellios-desktop-operation": OPERATION, ...headers } });
}
async function read(frames: AsyncIterable<unknown>) {
  const values: unknown[] = [];
  for await (const value of frames) values.push(value);
  return values;
}
const refusal = (status: number, code?: string) => new Response(JSON.stringify({ error: "x" }), { status, headers: code ? { "x-mycellios-desktop-error": code } : {} });

describe("resumable Desktop agent frames", () => {
  it("reattaches after a broken stream from the last frame read and applies a repeated frame once", async () => {
    const reopen = vi.fn(async () => answer([numbered(0, '{"value":1}\n'), numbered(1, '{"value":2}\n{"done":true}\n')]));
    const link: DesktopAgentLink = { resumable: false, finished: false };
    const values = await read(resumableAgentFrames(answer([numbered(0, '{"value":1}\n')], "break"), new AbortController().signal, { reopen, link, graceMs: 5_000 }));
    expect(values).toEqual([1, 2]);
    expect(reopen).toHaveBeenCalledExactlyOnceWith(1);
    expect(link).toEqual({ resumable: true, finished: true, operationId: OPERATION });
  });

  it("joins a line split across frames and reattaches when the relay hands the run over", async () => {
    const reopen = vi.fn(async () => answer([numbered(2, 'lue":2}\n{"done":true}\n')]));
    const values = await read(resumableAgentFrames(answer([numbered(0, '{"value":1}\n{"va'), numbered(1, ""), '{"detached":1}\n']), new AbortController().signal, { reopen, graceMs: 5_000 }));
    expect(values).toEqual([1, 2]);
    expect(reopen).toHaveBeenCalledExactlyOnceWith(2);
  });

  it("waits while the relay restarts or the PC reconnects", async () => {
    const reopen = vi.fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(refusal(503, "desktop_resume_pending"))
      .mockResolvedValueOnce(answer([numbered(0, '{"done":true}\n')]));
    const values = await read(resumableAgentFrames(answer([], "break"), new AbortController().signal, { reopen, graceMs: 10_000 }));
    expect(values).toEqual([]);
    expect(reopen).toHaveBeenCalledTimes(3);
  });

  it("fails as an interrupted transport when nobody comes back within the grace", async () => {
    const reopen = vi.fn(async () => refusal(503, "desktop_resume_pending"));
    const error = await read(resumableAgentFrames(answer([numbered(0, '{"value":1}\n')], "break"), new AbortController().signal, { reopen, graceMs: 700 })).catch(e => e as Error);
    expect(parseDesktopDiagnostic((error as Error).message)).toMatchObject({ code: "native_transport_interrupted", stage: "native_stream", operationId: OPERATION });
  });

  it("stops at once when the relay refuses the resume, and never skips a missing frame", async () => {
    const refused = await read(resumableAgentFrames(answer([], "break"), new AbortController().signal, { reopen: async () => refusal(409, "desktop_connection_changed"), graceMs: 5_000 })).catch(e => e as Error);
    expect(parseDesktopDiagnostic((refused as Error).message)?.code).toBe("desktop_connection_changed");
    const gap = await read(resumableAgentFrames(answer([numbered(0, '{"value":1}\n'), numbered(2, '{"done":true}\n')]), new AbortController().signal, { reopen: vi.fn(), graceMs: 5_000 })).catch(e => e as Error);
    expect(parseDesktopDiagnostic((gap as Error).message)?.code).toBe("invalid_frame");
  });

  it("ends with the relay's own failure, as before", async () => {
    const failed = await read(resumableAgentFrames(answer([numbered(0, '{"value":1}\n'), JSON.stringify({ error: "Desktop disconnected. Check results before retrying.", code: "desktop_disconnected", dispatched: true }) + "\n"]), new AbortController().signal, { reopen: vi.fn(), graceMs: 5_000 })).catch(e => e as Error);
    expect(parseDesktopDiagnostic((failed as Error).message)?.code).toBe("desktop_disconnected");
  });

  it("reads a plain answer from an older relay without resuming it", async () => {
    const reopen = vi.fn();
    const link: DesktopAgentLink = { resumable: false, finished: false };
    const plain = answer(['{"value":1}\n{"done":true}\n'], "close", {});
    expect(await read(resumableAgentFrames(plain, new AbortController().signal, { reopen, link }))).toEqual([1]);
    expect(link.resumable).toBe(false);
    const broken = await read(resumableAgentFrames(answer(['{"value":1}\n'], "break", {}), new AbortController().signal, { reopen })).catch(e => e as Error);
    expect(parseDesktopDiagnostic((broken as Error).message)?.code).toBe("native_transport_interrupted");
    expect(reopen).not.toHaveBeenCalled();
  });
});

describe("resending a resumable run's messages", () => {
  const resumable = (): DesktopAgentLink => ({ resumable: true, finished: false });
  it("sends again after a lost relay and stops at the first success", async () => {
    const send = vi.fn().mockRejectedValueOnce(new TypeError("fetch failed")).mockRejectedValueOnce(new ComputerUpdatingError(false)).mockResolvedValueOnce(undefined);
    await sendWhileResuming(send, resumable(), "run", new AbortController().signal, 10_000);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("keeps today's behaviour for runs that are not resumable and for refusals", async () => {
    const lost = new TypeError("fetch failed");
    await expect(sendWhileResuming(vi.fn().mockRejectedValue(lost), { resumable: false, finished: false }, "run", new AbortController().signal)).rejects.toBe(lost);
    const unknownMico = Error("Desktop execution interrupted; check existing results before retrying [desktop:relay_stream_failure:callback:dispatch:none]");
    expect(transientRelayFailure(unknownMico)).toBe(false);
    await expect(sendWhileResuming(vi.fn().mockRejectedValue(unknownMico), resumable(), "run", new AbortController().signal)).rejects.toBe(unknownMico);
    expect(transientRelayFailure(Error("Desktop execution interrupted; check existing results before retrying [desktop:relay_restarted:callback:native_stream:none]"))).toBe(true);
    expect(transientRelayFailure(Object.assign(Error("aborted"), { name: "AbortError" }))).toBe(false);
  });
});
