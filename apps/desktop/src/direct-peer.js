// Hidden direct-peer window (specs/direct-device-channel/spec.md): Electron's own WebRTC
// answers a client's offer and passes the four data channels' bytes to Desktop main. No
// authentication happens here and nothing is interpreted; main owns the session.

const LABELS = ["control", "rpc", "events", "files"];
const OPEN_TIMEOUT_MS = 30_000;
const peers = new Map();
const bridge = window.directPeer;

function emit(id, event) {
  bridge.emit({ id, ...event });
}

function close(id) {
  const entry = peers.get(id);
  if (!entry) return;
  peers.delete(id);
  clearTimeout(entry.timer);
  for (const channel of entry.channels.values()) {
    try {
      channel.close();
    } catch {
      /* Already closed. */
    }
  }
  try {
    entry.pc.close();
  } catch {
    /* Already closed. */
  }
  emit(id, { type: "closed" });
}

function checkOpen(id) {
  const entry = peers.get(id);
  if (!entry || entry.opened) return;
  if (LABELS.every((label) => entry.channels.get(label)?.readyState === "open")) {
    entry.opened = true;
    clearTimeout(entry.timer);
    emit(id, { type: "open" });
  }
}

function answer(command) {
  const { id } = command;
  if (peers.has(id)) return;
  const pc = new RTCPeerConnection({
    iceServers: command.iceServers,
    iceTransportPolicy: "all",
    bundlePolicy: "max-bundle",
  });
  const entry = {
    pc,
    channels: new Map(),
    opened: false,
    timer: setTimeout(() => close(id), OPEN_TIMEOUT_MS),
  };
  peers.set(id, entry);
  pc.onicecandidate = (event) => {
    if (event.candidate)
      emit(id, { type: "candidate", candidate: JSON.stringify(event.candidate.toJSON()) });
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "failed" || pc.connectionState === "closed") close(id);
  };
  pc.ondatachannel = ({ channel }) => {
    const reliable =
      channel.ordered && channel.maxRetransmits === null && channel.maxPacketLifeTime === null;
    if (!LABELS.includes(channel.label) || entry.channels.has(channel.label) || !reliable) {
      channel.close();
      return close(id);
    }
    const { label } = channel;
    channel.binaryType = "arraybuffer";
    channel.bufferedAmountLowThreshold = 256 * 1024;
    entry.channels.set(label, channel);
    channel.onopen = () => checkOpen(id);
    channel.onclose = () => close(id);
    channel.onbufferedamountlow = () =>
      emit(id, { type: "buffered", label, amount: channel.bufferedAmount });
    channel.onmessage = (event) => {
      const data = typeof event.data === "string" ? event.data : new Uint8Array(event.data);
      emit(id, { type: "message", label, data });
    };
    if (channel.readyState === "open") checkOpen(id);
  };
  pc.setRemoteDescription({ type: "offer", sdp: command.offer })
    .then(() => pc.createAnswer())
    .then((description) => pc.setLocalDescription(description))
    .then(() => emit(id, { type: "answer", sdp: pc.localDescription.sdp }))
    .catch(() => close(id));
}

bridge.onCommand((command) => {
  if (!command || typeof command.id !== "string") return;
  const entry = peers.get(command.id);
  switch (command.op) {
    case "answer":
      return answer(command);
    case "candidate": {
      if (!entry) return;
      let init;
      try {
        init = JSON.parse(command.candidate);
      } catch {
        return;
      }
      entry.pc.addIceCandidate(init).catch(() => undefined);
      return;
    }
    case "send": {
      const channel = entry?.channels.get(command.label);
      if (!channel || channel.readyState !== "open") return;
      try {
        channel.send(command.data);
        emit(command.id, {
          type: "buffered",
          label: command.label,
          amount: channel.bufferedAmount,
        });
      } catch {
        close(command.id);
      }
      return;
    }
    case "close":
      return close(command.id);
  }
});
