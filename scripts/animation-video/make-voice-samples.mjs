// Host-only audio previews. Same local Spanish speakers and speed as the renderer.
import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, rm, stat, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {synthesizeVoiceovers} from './voice.mjs';
import {VOICES} from './plan.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(process.argv[2] ?? path.join(here, '../../src/agent/apps/web/public/app-launch/video-studio'));
await mkdir(out, {recursive: true});
const work = await mkdtemp(path.join(os.tmpdir(), 'voice-preview-'));
const voiceover = 'La luz del faro nos guiaba entre las estrellas.';
try {
  for (const [id, {sid, speed}] of Object.entries(VOICES)) {
    const [clip] = await synthesizeVoiceovers({
      voice: {enabled: true, lang: 'es', sid, speed},
      scenes: [{voiceover}],
    }, {outDir: work});
    const file = path.join(out, `voice-${id}.mp3`);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', path.join(work, clip.relativeFile), '-map_metadata', '-1',
      '-af', 'loudnorm=I=-16:TP=-1.5:LRA=9', '-ar', '44100', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '80k', file]);
    const {size} = await stat(file);
    if (!size || size > 64 * 1024 || clip.durationMs > 5000) throw new Error(`${id} is outside the 5s / 64 KB sample budget.`);
    console.log(id, clip.durationMs, size);
  }
  await writeFile(path.join(out, 'voice.vtt'), `WEBVTT\n\n00:00:00.000 --> 00:00:05.000\n${voiceover}\n`);
} finally {
  await rm(work, {recursive: true, force: true});
}
