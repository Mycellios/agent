// Make the host's stills and silent style samples using the actual Three.js stage and finish.
// Usage: node scripts/animation-video/make-look-thumbnails.mjs [outDir]
import {execFileSync} from 'node:child_process';
import {mkdir, mkdtemp, readFile, rm, stat} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadChromium, loadStage, stageAssets} from './runtime.mjs';
import {LOOK_IDS} from './looks.mjs';
import {FORMATS, validatePlan} from './plan.mjs';
import {finishFilter, lookConfig, stageEngine} from './render.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(process.argv[2] ?? path.join(here, '../../src/agent/apps/web/public/app-launch/video-studio'));
const fps = 24;
const limit = 200 * 1024;

async function sample(browser, directory, id, format, art) {
  const checked = validatePlan({style: id, format, seconds: 10, music: false, subtitles: false,
    scenes: [{title: 'Aurora', narration: 'Una escena de muestra para ver el estilo.', art}]});
  if (!checked.ok) throw new Error(checked.issues.join(' '));
  const viewport = FORMATS[format];
  const page = await browser.newPage({viewport});
  try {
    await loadStage(page, directory);
    await page.evaluate(async (config) => {
      await window.setup(config);
      if (!scenes[0].three || !scenes[0].artLayers) throw new Error('The sample requires its artwork and Three.js.');
    }, {...lookConfig(id), ...viewport, finish: true, subtitles: false, three: true,
      scenes: [{...checked.plan.scenes[0], lead: 0.2, speech: 4.8, dur: 6}]});
    // An already visible first frame is also the still for people who turn motion off.
    const frames = [];
    for (let i = 0; i < 3 * fps; i++) {
      const jpeg = await page.evaluate((time) => window.frame(time), .8 + i / fps);
      frames.push(Buffer.from(jpeg.split(',')[1], 'base64'));
    }
    const stem = path.join(out, `style-${id}`);
    const inputArgs = ['-loglevel', 'error', '-y', '-framerate', String(fps), '-f', 'mjpeg', '-i', 'pipe:0'];
    if (format === '1:1') {
      // The grid only needs the artwork, without the stage's title or rounded frame.
      const crop = await page.evaluate(() => {
        const {cx, cy, side} = L.art;
        const size = side - 40;
        return `crop=${size}:${size}:${cx - size / 2}:${cy - size / 2}`;
      });
      execFileSync('ffmpeg', [...inputArgs, '-vf', `${crop},scale=448:448:flags=lanczos`, '-frames:v', '1',
        '-quality', '88', `${stem}.webp`], {input: frames[0]});
      const {size} = await stat(`${stem}.webp`);
      if (!size || size > limit) throw new Error(`${id}.webp is outside the 200 KB budget.`);
      console.log(`${id}.webp ${size}`);
    }
    const clip = `${stem}-${format.replace(':', 'x')}.webm`;
    const scale = format === '1:1' ? '480:480' : format === '9:16' ? '360:640' : '640:360';
    const input = Buffer.concat(frames);
    for (const crf of [32, 37, 42]) {
      execFileSync('ffmpeg', [...inputArgs, '-filter_complex', finishFilter(id) + `[vout]scale=${scale}:flags=lanczos[clip]`,
        '-map', '[clip]', '-an', '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuv420p', '-crf', String(crf), '-b:v', '0',
        '-threads', '3', '-row-mt', '1', '-fflags', '+bitexact', clip], {input});
      const {size} = await stat(clip);
      if (size && size <= limit) {
        console.log(path.basename(clip), size, crf);
        return;
      }
    }
    throw new Error(`${clip} exceeds 200 KB.`);
  } finally { await page.close(); }
}

await mkdir(out, {recursive: true});
const work = await mkdtemp(path.join(os.tmpdir(), 'look-thumbs-'));
let browser;
try {
  await stageAssets(work);
  if (!await stageEngine(work)) throw new Error('Install the pinned Three.js dependency before generating samples.');
  browser = await (await loadChromium()).launch();
  for (const id of LOOK_IDS) {
    const art = await readFile(path.join(here, 'look-samples', `${id}.svg`), 'utf8');
    for (const format of Object.keys(FORMATS)) await sample(browser, work, id, format, art);
  }
} finally {
  await browser?.close();
  await rm(work, {recursive: true, force: true});
}
