// Opt-in paid probe only. Supply synthetic Spanish "Quiero un resumen de mi calendario"
// as raw 24 kHz mono PCM16. Never send a user's recordings or real calendar data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import WebSocket from "ws";
import { qwenInputPcm, qwenSession } from "../apps/api/src/voice-qwen.ts";

// Optional --direct expects a synthetic question about the capital of France.
const direct = process.argv[3] === "--direct";
const audio = readFileSync(process.argv[2]);
assert(audio.length > 0 && audio.length <= 480_000 && audio.length % 2 === 0);
const key = process.env.OPENROUTER_API_KEY;
assert(key, "OPENROUTER_API_KEY is required");
const socket = new WebSocket(
  "wss://openrouter.ai/api/alpha/realtime?model=qwen/qwen-audio-3.1-realtime-flash",
  { headers: { Authorization: `Bearer ${key}` }, handshakeTimeout: 10_000 },
);
const send = (type, body) => socket.send(JSON.stringify({ type, ...body }));
let stage = "connecting";
let timer;
let ended;
let firstAudio;
let spoken = "";
const deadline = setTimeout(() => socket.terminate(), 25_000);
socket.on("close", () => {
  clearTimeout(deadline);
  clearInterval(timer);
  assert.equal(stage, "verified", "Qwen did not complete the voice probe");
});
socket.on("message", (data) => {
  const event = JSON.parse(data.toString());
  assert.notEqual(event.type, "error", "Provider rejected the live request");
  switch (event.type) {
    case "session.created":
      stage = direct ? "direct" : "lookup";
      const session = qwenSession("Ada");
      session.instructions += "\nPrevious tasks were to call Ana and review the report. Speak Spanish.";
      send("session.update", { session });
      break;
    case "session.updated": {
      if (timer) break;
      let offset = 0;
      timer = setInterval(() => {
        const chunk = Buffer.alloc(1920);
        audio.copy(chunk, 0, Math.min(offset, audio.length), offset + chunk.length);
        send("input_audio_buffer.append", { audio: qwenInputPcm(chunk).toString("base64") });
        offset += chunk.length;
        if (offset >= audio.length) ended ??= performance.now();
        if (offset >= audio.length + 57_600) clearInterval(timer);
      }, 40);
      break;
    }
    case "response.output_audio.delta":
    case "response.audio.delta":
      assert.ok(stage === "speaking" || stage === "direct", "Audio arrived before the lookup completed");
      firstAudio ??= performance.now();
      break;
    case "response.output_audio_transcript.done":
    case "response.audio_transcript.done":
      spoken = event.transcript;
      break;
    case "response.done": {
      assert.equal(event.response.status, "completed");
      if (stage === "lookup") {
        const [call] = event.response.output;
        assert.equal(call?.name, "ask_mico");
        assert.match(JSON.parse(call.arguments).request, /calendario|agenda|calendar/i);
        send("conversation.item.create", { item: {
          type: "function_call_output", call_id: call.call_id,
          output: "REPLY: Reunión con Laura a las 10:30. Revisión de presupuesto a las 16:00.",
        } });
        // Qwen needs a session update. A response-only override left the reply silent.
        stage = "speaking";
        send("session.update", { session: { output_modalities: ["audio"], tool_choice: "none" } });
        send("response.create", {});
        break;
      }
      assert(firstAudio && ended && firstAudio > ended);
      if (direct) {
        assert.equal(event.response.output.some(item => item.type === "function_call"), false);
        assert.match(spoken, /Par[ií]s/i);
        console.log("Verified direct reply, first audio in ms:", Math.round(firstAudio - ended));
        stage = "verified";
        socket.close();
        break;
      }
      assert.match(spoken, /Laura/i);
      assert.match(spoken, /presupuesto/i);
      assert.doesNotMatch(spoken, /\bAna\b|informe/i);
      console.log("Verified calendar reply, first audio in ms:", Math.round(firstAudio - ended));
      stage = "verified";
      socket.close();
      break;
    }
  }
});
