(() => {
  const RATE = 16000;
  const svg = (paths) =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const bridge = window.systemDictation;
  const $ = (id) => document.getElementById(id);
  $("mic").innerHTML = svg(
    '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M19 10v1a7 7 0 0 1-14 0v-1"/><path d="M12 18v4"/>',
  );
  $("finish").innerHTML = svg('<path d="m5 12 5 5L20 7"/>');
  $("cancel").innerHTML = svg('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>');
  for (const name of ["finish", "cancel"])
    $(name).addEventListener("click", () => bridge.action(name));

  let take = null;
  // The microphone closes as soon as a recording ends, so the OS indicator goes off with it.
  const close = (ended) => {
    if (!ended) return;
    if (take === ended) take = null;
    ended.closed = true;
    cancelAnimationFrame(ended.frame);
    if (ended.recorder && ended.recorder.state !== "inactive") ended.recorder.stop();
    for (const track of ended.stream?.getTracks() ?? []) track.stop();
    void ended.context?.close().catch(() => {});
    document.body.style.setProperty("--level", "0");
  };
  const start = async () => {
    close(take);
    const own = { chunks: [], closed: false, frame: 0 };
    take = own;
    try {
      own.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: false,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (own.closed) {
        for (const track of own.stream.getTracks()) track.stop();
        throw new Error("Cancelled");
      }
      own.recorder = new MediaRecorder(own.stream);
      own.recorder.addEventListener("dataavailable", (event) => {
        if (event.data.size) own.chunks.push(event.data);
      });
      own.recorder.start();
      own.context = new AudioContext();
      const analyser = own.context.createAnalyser();
      analyser.fftSize = 512;
      own.context.createMediaStreamSource(own.stream).connect(analyser);
      const values = new Float32Array(analyser.fftSize);
      const measure = () => {
        analyser.getFloatTimeDomainData(values);
        let sum = 0;
        for (const value of values) sum += value * value;
        document.body.style.setProperty(
          "--level",
          String(Math.min(1, Math.sqrt(sum / values.length) * 6)),
        );
        own.frame = requestAnimationFrame(measure);
      };
      measure();
    } catch (error) {
      close(own);
      throw error;
    }
  };
  const stop = async () => {
    const own = take;
    if (!own?.recorder) throw new Error("Not recording");
    const ended = new Promise((resolve) =>
      own.recorder.addEventListener("stop", resolve, { once: true }),
    );
    if (own.recorder.state !== "inactive") {
      own.recorder.stop();
      await ended;
    }
    close(own);
    const audio = await new Blob(own.chunks, { type: own.recorder.mimeType }).arrayBuffer();
    if (!audio.byteLength) return new Float32Array(0);
    // Decoding in a 16 kHz context resamples to the rate the local model expects.
    const decoded = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(audio);
    const mono = new Float32Array(decoded.length);
    for (let channel = 0; channel < decoded.numberOfChannels; channel++)
      decoded.getChannelData(channel).forEach((value, index) => {
        mono[index] += value / decoded.numberOfChannels;
      });
    return mono;
  };
  bridge.onCommand((command, id) => {
    if (command === "cancel") close(take);
    if (command === "start")
      start().then(
        () => bridge.answer(id, true),
        () => bridge.answer(id, false),
      );
    if (command === "stop")
      stop().then(
        (samples) => bridge.answer(id, samples),
        () => {
          close(take);
          bridge.answer(id, false);
        },
      );
  });
  bridge.onView((view) => {
    document.body.dataset.phase = view.phase;
    $("name").textContent = view.title;
    $("status").textContent = view.status;
    for (const name of ["finish", "cancel"]) $(name).title = $(name).ariaLabel = view[name];
    document.body.dataset.ready = "true";
  });
})();
