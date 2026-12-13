// node scripts/animation-video/cli.mjs <plan.json> [--out file.mp4] [--work dir] [--frame <seconds>]
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {repoRoot} from './runtime.mjs';
import {AnimationError, frameAt, renderAnimation} from './render.mjs';

const [planFile, ...rest] = process.argv.slice(2);
const option = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
if (!planFile) { console.error('usage: cli.mjs <plan.json> [--out file.mp4] [--work dir] [--frame seconds]'); process.exit(2); }
const plan = JSON.parse(await readFile(planFile, 'utf8'));
const work = path.resolve(option('--work') ?? path.join(repoRoot, 'runtime', 'animation-video', 'work'));
try {
  if (option('--frame') !== undefined) {
    const out = path.resolve(option('--out') ?? 'frame.png');
    await frameAt(plan, Number(option('--frame')), out, work); console.log(out);
  } else {
    const out = path.resolve(option('--out') ?? path.join(repoRoot, 'runtime', 'animation-video', 'video.mp4'));
    console.log(JSON.stringify(await renderAnimation(plan, {outFile: out, workDir: work, log: (m) => console.error(m)})));
  }
} catch (error) {
  console.error(error instanceof AnimationError ? `${error.code}: ${error.message}` : error);
  process.exit(1);
}
