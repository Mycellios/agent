import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {repoRoot, requireAgent} from './runtime.mjs';

// Keep a little room at both ends of each utterance. Cut only silence, and ramp
// the waveform at the cut so that mixing scenes never introduces clicks.
export function narrationWav({samples, sampleRate}) {
  if (!(samples instanceof Float32Array) || !samples.length || !Number.isInteger(sampleRate) ||
      sampleRate < 8000 || sampleRate > 96000 || !samples.every(Number.isFinite)) throw new Error('Invalid local narration.');
  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s));
  if (peak < 0.001) throw new Error('Silent local narration.');
  const audible = (s) => Math.abs(s) > peak * 0.006;
  const pad = Math.round(sampleRate * 0.04), fade = Math.round(sampleRate * 0.02);
  const start = Math.max(0, samples.findIndex(audible) - pad);
  const end = Math.min(samples.length, samples.findLastIndex(audible) + pad + 1);
  const length = end - start;
  const wav = Buffer.alloc(44 + length * 2);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24); wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(length * 2, 40);
  for (let i = 0; i < length; i++) {
    const gain = Math.min(1, i / fade, (length - 1 - i) / fade) * 0.85 / peak;
    wav.writeInt16LE(Math.round(samples[start + i] * gain * 32767), 44 + i * 2);
  }
  return {wav, durationMs: Math.ceil(length * 1000 / sampleRate)};
}

async function cliVoice() {
  const {tsImport} = requireAgent('tsx/esm/api');
  const module = pathToFileURL(path.join(repoRoot, 'src/agent/apps/desktop/src/local-voice.ts'));
  const {LocalVoice} = await tsImport(module.href, import.meta.url);
  return new LocalVoice(process.env.MYCELLIOS_ANIMATION_VOICE_HOME || path.join(repoRoot, 'runtime/animation-video/voice'));
}

export async function synthesizeVoiceovers({voice, scenes}, {outDir, signal, localVoice, owner = -1}) {
  signal?.throwIfAborted();
  const speaker = localVoice ?? await cliVoice();
  const stop = () => { void speaker.stop(owner, ['tts']).catch(() => {}); };
  signal?.addEventListener('abort', stop, {once: true});
  try {
    await speaker.prepareModel('tts');
    await mkdir(path.join(outDir, 'voice'), {recursive: true});
    const clips = [];
    for (const {voiceover} of scenes) {
      signal?.throwIfAborted();
      const pcm = await speaker.run(owner, {text: voiceover, language: voice.lang, speed: voice.speed, sid: voice.sid});
      signal?.throwIfAborted();
      const {wav, durationMs} = narrationWav(pcm);
      const relativeFile = `voice/speech-${clips.length}.wav`;
      await writeFile(path.join(outDir, relativeFile), wav, {mode: 0o600});
      clips.push({relativeFile, durationMs});
    }
    return clips;
  } finally {
    signal?.removeEventListener('abort', stop);
    if (!localVoice) await speaker.stop();
  }
}
