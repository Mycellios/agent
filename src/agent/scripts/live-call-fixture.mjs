// Offline Omni simulator for verify-live-call.mjs. Only the provider, account
// and work data are simulated. Audio, acknowledgements and reconnects use the
// actual browser worklet, WebSocket client, CallLink and QwenCall.
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { CallLink, QwenCall } from "../apps/api/src/voice-qwen.ts";

const usage = {
  total_tokens: 15,
  input_tokens: 10,
  output_tokens: 5,
  input_tokens_details: { text_tokens: 9, audio_tokens: 1 },
  output_tokens_details: { text_tokens: 2, audio_tokens: 3 },
};

class Provider extends EventEmitter {
  bufferedAmount = 0;
  frames = 0;
  silent = 0;
  responses = 0;
  played = 0;
  startedAt = Date.now();
  maxFrameGap = 0;
  #lastFrame;
  resumes = 0;
  probes = 0;
  droppedProbes = 0;
  unresponsivePeer;
  lostClose;
  busyResumes = 0;
  receipts = [];
  spoken = [];
  finished = [];
  #report;
  #request;
  #tools;
  #turn = 0;

  constructor(socket) {
    super();
    this.link = new CallLink(socket, "home", () => this.call.close());
    this.call = new QwenCall(
      this,
      this.link,
      "Olivia",
      0.19,
      (cost, reports) => this.finished.push({ cost, reports }),
      undefined,
      "default",
      undefined,
      true,
      30,
      true,
    );
    this.attach(socket);
    this.event("session.created", { session: { id: "test" } });
    this.event("session.updated");
  }

  attach(socket, resume) {
    if (resume && this.link.attached("home", resume)) {
      this.busyResumes++;
      socket.close(1013);
      return;
    }
    this.peer = socket;
    if (resume) {
      assert.equal(this.link.resume(socket, "home", resume), true);
      this.call.reattached();
      socket.send('{"type":"resumed"}');
      this.resumes++;
    }
    socket.on("message", (bytes, binary) => {
      if (binary) {
        assert.equal(bytes.length, 1920);
        this.call.receive(
          bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
          socket,
        );
        return;
      }
      const message = JSON.parse(bytes.toString());
      if (message.type === "ping") {
        this.probes++;
        if (this.unresponsivePeer === socket) {
          this.droppedProbes++;
          return;
        }
      }
      if (message.type === "played") this.played++;
      this.call.receive(bytes.toString(), socket);
    });
    socket.on("close", (code) => {
      if (socket === this.lostClose || !this.link.owns(socket)) return;
      this.call.disconnected();
      this.link.detach(socket, code);
    });
  }

  event(type, data = {}) {
    this.emit("message", JSON.stringify({ type, ...data }));
  }

  send(raw) {
    const { type, audio, item, session } = JSON.parse(raw);
    if (type === "input_audio_buffer.append") {
      const data = Buffer.from(audio, "base64");
      assert.equal(data.length, 1280);
      const now = Date.now();
      if (this.#lastFrame) this.maxFrameGap = Math.max(this.maxFrameGap, now - this.#lastFrame);
      this.#lastFrame = now;
      this.frames++;
      if (data.every((sample) => !sample)) this.silent++;
    } else if (type === "session.update") {
      this.#tools = session.tool_choice;
    } else if (type === "conversation.item.create") {
      this.#report = item.output ?? item.content[0].text;
      this.receipts.push(this.#report);
    } else if (type === "response.create") {
      assert.equal(this.#tools, "none", "No actions while speaking a report");
      const text = this.#report.startsWith("In language")
        ? "Hola, ¿en qué te ayudo?"
        : this.#report.startsWith("STILL WORKING")
          ? this.#request.includes("reunión")
            ? "Voy a comprobar la fecha."
            : "Estoy consultando tus tareas."
          : this.#report.includes("La reunión es mañana.")
            ? "La reunión es mañana."
            : "Quedan dos tareas pendientes.";
      queueMicrotask(() => this.reply(text));
    }
  }

  speak(text) {
    this.#request = text;
    const item_id = "turn-" + ++this.#turn;
    this.event("input_audio_buffer.speech_started");
    this.event("input_audio_buffer.committed", { item_id });
    this.event("conversation.item.input_audio_transcription.completed", {
      item_id,
      transcript: text,
    });
  }

  reply(text, ms = 240) {
    const id = "response-" + ++this.responses;
    this.event("response.created", { response: { id } });
    if (text) {
      this.spoken.push(text);
      // Synthetic PCM, never a recording. Split long replies into real packets.
      for (let left = ms; left > 0; left -= 120) {
        const pcm = Buffer.alloc(48 * Math.min(left, 120), 5);
        this.event("response.audio.delta", { response_id: id, delta: pcm.toString("base64") });
      }
      this.event("response.audio_transcript.done", {
        response_id: id,
        item_id: id,
        transcript: text,
      });
    }
    const output = text
      ? []
      : [
          {
            type: "function_call",
            name: "ask_mico",
            call_id: "tool-" + id,
            arguments: JSON.stringify({ request: this.#request }),
          },
        ];
    this.event("response.done", { response: { id, status: "completed", output, usage } });
  }

  terminate() {
    this.removeAllListeners();
  }
}

export async function startRelay() {
  const sessions = [];
  const http = createServer((request, response) => {
    const status = request.url === "/api/voice/realtime/status";
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify(
        status
          ? { enabled: true, payer: "credits", qwen: true, omni: true, maxMinutes: 30 }
          : { enabled: false },
      ),
    );
  });
  const hub = new WebSocketServer({ server: http, path: "/api/voice/realtime/qwen" });
  hub.on("connection", (socket, request) => {
    const query = new URL(request.url, "http://127.0.0.1").searchParams;
    assert.equal(query.get("space"), "home");
    assert.equal(query.get("bot"), "mico-oliva");
    assert.equal(query.get("delivery"), "serial");
    const resume = query.get("resume");
    if (resume) sessions.at(-1).attach(socket, resume);
    else sessions.push(new Provider(socket));
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  return {
    sessions,
    url: "http://127.0.0.1:" + http.address().port,
    async close() {
      for (const session of sessions) session.call.close(1011);
      for (const socket of hub.clients) socket.terminate();
      hub.close();
      http.closeAllConnections();
      await new Promise((resolve) => http.close(resolve));
    },
  };
}
