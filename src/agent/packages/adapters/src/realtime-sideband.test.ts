import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import type WebSocket from "ws";
import {
  addRealtimeUsage,
  DEFAULT_REALTIME_MINI_PRICES,
  EMPTY_REALTIME_USAGE,
  hangUpRealtimeCall,
  openRealtimeSideband,
  realtimeCallIdFromLocation,
} from "./realtime-sideband.js";

describe("realtime call usage", () => {
  it("prices a response at list price, cached input at its own rate", () => {
    const totals = addRealtimeUsage(
      EMPTY_REALTIME_USAGE,
      {
        type: "response.done",
        response: {
          usage: {
            input_tokens: 1_600,
            output_tokens: 1_200,
            input_token_details: {
              text_tokens: 600,
              audio_tokens: 1_000,
              cached_tokens: 500,
              cached_tokens_details: { text_tokens: 500, audio_tokens: 0 },
            },
            output_token_details: { text_tokens: 200, audio_tokens: 1_000 },
          },
        },
      },
      DEFAULT_REALTIME_MINI_PRICES,
    );
    // 100 text × 0.6 + 500 cached × 0.06 + 1000 audio × 10 + 200 × 2.4 + 1000 × 20, per million.
    expect(totals.costUsd).toBeCloseTo((60 + 30 + 10_000 + 480 + 20_000) / 1_000_000, 10);
    expect(totals).toMatchObject({ inputTokens: 1_600, outputTokens: 1_200, cachedTokens: 500, reports: 1 });
  });

  it("prices tokens a report does not break down, such as reasoning, as text", () => {
    const totals = addRealtimeUsage(
      EMPTY_REALTIME_USAGE,
      {
        type: "response.done",
        response: {
          usage: {
            input_tokens: 1_100,
            output_tokens: 1_500,
            input_token_details: { text_tokens: 0, audio_tokens: 1_000 },
            output_token_details: { text_tokens: 0, audio_tokens: 1_000 },
          },
        },
      },
      DEFAULT_REALTIME_MINI_PRICES,
    );
    // 100 other input × 0.6 + 1000 audio × 10 + 500 other output × 2.4 + 1000 × 20, per million.
    expect(totals.costUsd).toBeCloseTo((60 + 10_000 + 1_200 + 20_000) / 1_000_000, 10);
  });

  it("adds input transcription and ignores other events", () => {
    const after = addRealtimeUsage(
      EMPTY_REALTIME_USAGE,
      {
        type: "conversation.item.input_audio_transcription.completed",
        usage: { type: "tokens", input_tokens: 100, output_tokens: 20, input_token_details: { audio_tokens: 100, text_tokens: 0 } },
      },
      DEFAULT_REALTIME_MINI_PRICES,
    );
    expect(after.costUsd).toBeCloseTo((100 * 3 + 20 * 5) / 1_000_000, 10);
    expect(addRealtimeUsage(after, { type: "response.audio.delta" }, DEFAULT_REALTIME_MINI_PRICES)).toBe(after);
    expect(addRealtimeUsage(after, { type: "response.done", response: {} }, DEFAULT_REALTIME_MINI_PRICES)).toBe(after);
  });

  it("reads the call id from the Location header and refuses anything else", () => {
    expect(realtimeCallIdFromLocation("/v1/realtime/calls/rtc_abc123")).toBe("rtc_abc123");
    expect(realtimeCallIdFromLocation("/v1/realtime/calls/../x?y")).toBeUndefined();
    expect(realtimeCallIdFromLocation(null)).toBeUndefined();
  });

  it("hangs up through the call's own endpoint and accepts an ended call", async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 404 }));
    await expect(hangUpRealtimeCall("key", "rtc_1", fetchImpl as unknown as typeof fetch)).resolves.toBe(true);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.openai.com/v1/realtime/calls/rtc_1/hangup",
      expect.objectContaining({ method: "POST", headers: { authorization: "Bearer key" } }),
    );
    await expect(hangUpRealtimeCall("key", "bad/id", fetchImpl as unknown as typeof fetch)).resolves.toBe(false);
  });

  it("reports whether the control socket opened and whether it broke", () => {
    const socket = Object.assign(new EventEmitter(), { close: vi.fn(), terminate: vi.fn() });
    const events: unknown[] = [];
    const onClose = vi.fn();
    openRealtimeSideband({
      apiKey: "key",
      callId: "rtc_1",
      onEvent: (event) => events.push(event),
      onClose,
      connect: (url, headers) => {
        expect(url).toBe("wss://api.openai.com/v1/realtime?call_id=rtc_1");
        expect(headers).toEqual({ authorization: "Bearer key" });
        return socket as unknown as WebSocket;
      },
    });
    socket.emit("open");
    socket.emit("message", Buffer.from(JSON.stringify({ type: "response.done" })));
    socket.emit("message", Buffer.from("not json"));
    socket.emit("error", new Error("reset"));
    socket.emit("close");
    expect(events).toEqual([{ type: "response.done" }]);
    expect(onClose).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledWith({ opened: true, failed: true });
  });
});
