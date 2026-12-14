/*
 * AudioWorklet processor "pcm16-capture": turns the microphone into 16 kHz (24 kHz for voice calls) mono signed
 * 16-bit little-endian PCM for live transcription.
 *
 * Plain JavaScript with no imports: the file is served from this origin (script-src 'self'),
 * never inlined as a data: URL. The name carries the version; change it with the protocol.
 *
 * The audio context runs at the device rate (44.1 or 48 kHz). Each output sample is the
 * average of the input span it covers (a box filter with fractional edges), which both
 * lowpasses and resamples; the state carries across 128-frame render quanta so the stream is
 * continuous. A chunk of `chunkSamples` output samples (default 1600 = 100 ms) is posted as a
 * transferred ArrayBuffer.
 */
const TARGET_RATE = 16000;
const DEFAULT_CHUNK_SAMPLES = 1600;

class Pcm16Capture extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const requested = options && options.processorOptions && options.processorOptions.chunkSamples;
    this.chunkSamples = Number.isInteger(requested) && requested > 0 ? requested : DEFAULT_CHUNK_SAMPLES;
    // Input samples that make one output sample.
    this.ratio = sampleRate / (options?.processorOptions?.rate === 24000 ? 24000 : TARGET_RATE);
    this.sum = 0;
    this.remaining = this.ratio;
    this.out = new Int16Array(this.chunkSamples);
    this.filled = 0;
  }

  process(inputs) {
    const input = inputs[0];
    const channel = input && input[0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i++) {
      const x = channel[i];
      let weight = 1;
      while (weight > 1e-9) {
        const take = weight < this.remaining ? weight : this.remaining;
        this.sum += x * take;
        this.remaining -= take;
        weight -= take;
        if (this.remaining <= 1e-9) {
          this.emit(this.sum / this.ratio);
          this.sum = 0;
          this.remaining = this.ratio;
        }
      }
    }
    return true;
  }

  emit(value) {
    const clamped = value > 1 ? 1 : value < -1 ? -1 : value;
    this.out[this.filled++] = Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff);
    if (this.filled === this.chunkSamples) {
      const chunk = this.out.buffer;
      this.out = new Int16Array(this.chunkSamples);
      this.filled = 0;
      this.port.postMessage(chunk, [chunk]);
    }
  }
}

registerProcessor("pcm16-capture", Pcm16Capture);
