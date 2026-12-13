/**
 * Browser <-> Agent API protocol v1 for live transcription of a voice turn.
 * Constants and types only: the API relays PCM to the provider and the web client reads
 * the same shapes. The provider key never leaves the server.
 */

export const LIVE_TRANSCRIPTION_PATH = "/api/voice/live-transcription";
export const LIVE_TRANSCRIPTION_STATUS_PATH = "/api/voice/live-transcription/status";
export const LIVE_TRANSCRIPTION_PROTOCOL_VERSION = 1;

/** The audio the client sends: signed 16-bit little-endian mono PCM at this rate. */
export const LIVE_AUDIO_SAMPLE_RATE_HZ = 16_000;

export type LiveTranscriptionStatus = {
  enabled: boolean;
  provider: "gemini" | null;
  connected: boolean;
};

export type LiveErrorCode =
  | "key_rejected"
  | "quota"
  | "config_rejected"
  | "upstream_unavailable"
  | "upstream_closed"
  | "upstream_slow"
  | "session_limit"
  | "protocol"
  | "idle"
  | "frame_too_large"
  | "rate_exceeded"
  | "server_restart";

/** Client -> server text frame. Audio goes as binary frames. */
export type LiveClientMessage = { type: "end" };

export type LiveServerMessage =
  | { type: "ready"; v: 1; maxSessionMs: number }
  | { type: "partial"; turn: number; text: string }
  | { type: "final"; turn: number; text: string; language?: string }
  | { type: "error"; code: LiveErrorCode }
  | { type: "keepalive" };

/** WebSocket close codes the server uses. 1000 is a normal close. */
export const LIVE_CLOSE = {
  normal: 1000,
  serverRestart: 1012,
  sessionLimit: 4000,
  protocol: 4400,
  idle: 4408,
  frameTooLarge: 4413,
  rate: 4429,
  upstream: 4502,
} as const;

export const LIVE_LIMITS = {
  minFrameBytes: 2,
  maxFrameBytes: 16_384,
  maxTextFrameBytes: 256,
  maxTextFramesPerSecond: 5,
  rateCapacityBytes: 384_000,
  rateRefillBytesPerSecond: 48_000,
  idleMs: 15_000,
  maxSessionMs: 570_000,
  keepaliveMs: 25_000,
  maxConcurrentPerUser: 2,
  maxConcurrentPerProcess: 100,
  maxTextChars: 4_000,
  partialIntervalMs: 100,
  /** What the client may buffer before the server is ready: 10 s of audio. */
  clientBufferBytes: 320_000,
} as const;
