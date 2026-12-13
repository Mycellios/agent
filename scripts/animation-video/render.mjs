// The local animation engine: plan -> narration (local neural voice) -> frames (headless
// Chromium, one pure function of time) -> MP4 (ffmpeg). It runs on the machine that calls it,
// uses no network after the pinned voice models are cached, and starts no paid service.
import {createHash} from 'node:crypto';
import {mkdir, readFile, stat} from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {stageAssets, stageEngine, openBrowserStage} from './runtime.mjs';
import {synthesizeVoiceovers} from './voice.mjs';
export {stageEngine} from './runtime.mjs';
import {FORMATS, LIMITS, VOICES, validatePlan} from './plan.mjs';
import {resolveLook} from './looks.mjs';

/** What the stage needs of a look: its base drawing style plus the overrides (plain data). */
export function lookConfig(id, motif) {
  const look = resolveLook(id);
  if (!look) throw new AnimationError('invalid_plan', `Unknown style "${String(id).slice(0, 40)}".`);
  // `motif` is the fixed 3D motif of the look; `pick` forces one drawn motif (debug frames only).
  return {style: look.base, look: {style: look.style ?? {}, motif: look.motif ?? null, pick: motif ?? null, bloom: look.bloom ?? null}};
}

const LEAD = 0.5, TAIL = 0.6, END_TAIL = 1.8;
// The film finish, applied by ffmpeg to the finished frames: a gentle grade, a glow on the
// highlights only, a vignette and grain that changes every frame (it keeps flat artwork from
// looking like a screen recording). Strengths follow the style: flat pastel styles take less.
const FINISH = {
  '2d': {bloom: 0.10, grain: 5, vignette: 'PI/7', contrast: 1.03, saturation: 1.04},
  '3d': {bloom: 0.30, grain: 6, vignette: 'PI/6', contrast: 1.05, saturation: 1.06},
  cartoon: {bloom: 0.10, grain: 5, vignette: 'PI/7', contrast: 1.03, saturation: 1.04},
  noir: {bloom: 0.30, grain: 4, vignette: 'PI/5.5', contrast: 1.04, saturation: 1},
};
export function finishFilter(styleId) {
  const look = resolveLook(styleId), f = {...FINISH[look.base], ...look.finish};
  return `[0:v]eq=contrast=${f.contrast}:saturation=${f.saturation},colorbalance=rs=-0.025:bs=0.025:rh=0.025:bh=-0.025,split=2[sharp][glow];` +
    `[glow]curves=all='0/0 0.62/0 1/1',scale=iw/4:ih/4,gblur=sigma=7,scale=iw*4:ih*4:flags=bilinear[halo];[sharp][halo]blend=all_mode=screen:all_opacity=${f.bloom},` +
    `vignette=angle=${f.vignette},noise=alls=${f.grain}:allf=t+u${f.extra ? ',' + f.extra : ''}[vout];`;
}
const STYLE_MUSIC = {
  '2d': 'aevalsrc=0.07*sin(2*PI*196*t)+0.05*sin(2*PI*246.9*t)+0.04*sin(2*PI*293.7*t)*(0.6+0.4*sin(2*PI*0.5*t))',
  '3d': 'aevalsrc=0.08*sin(2*PI*110*t)+0.05*sin(2*PI*165*t+sin(2*PI*0.15*t))+0.03*sin(2*PI*220*t)',
  cartoon: 'aevalsrc=0.06*sin(2*PI*261.6*t)+0.05*sin(2*PI*329.6*t)*(0.5+0.5*sin(2*PI*2*t))+0.04*sin(2*PI*392*t)',
  noir: 'aevalsrc=0.10*sin(2*PI*55*t)+0.06*sin(2*PI*82.4*t+sin(2*PI*0.2*t))+0.03*sin(2*PI*110*t)',
};

export class AnimationError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function schedule(plan, clips, speedUp) {
  let start = 0;
  return plan.scenes.map((scene, i) => {
    const speech = clips[i].durationMs / 1000;
    const dur = LEAD + speech + (i === plan.scenes.length - 1 ? END_TAIL : TAIL);
    const entry = {title: scene.title, narration: scene.narration, art: scene.art, layers: scene.layers, lead: LEAD, speech, dur, start, file: clips[i].relativeFile, speedUp};
    start += dur;
    return entry;
  });
}
const totalOf = (items) => items.reduce((sum, item) => sum + item.dur, 0);

function ffmpeg(executable, args) {
  const child = spawn(executable, args, {stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true});
  let tail = '';
  child.stderr.on('data', (chunk) => { tail = (tail + chunk).slice(-4000); });
  const done = new Promise((resolve, reject) => {
    child.on('error', () => reject(new AnimationError('ffmpeg_missing', 'ffmpeg could not be started.')));
    child.on('close', (code) => (code === 0 ? resolve() : reject(new AnimationError('ffmpeg_failed', `ffmpeg exited with ${code}: ${tail.split('\n').slice(-3).join(' ')}`))));
  });
  return {child, done};
}

/**
 * Renders one validated plan to `outFile`. The requested length is a ceiling: the voice may be
 * sped up to LIMITS.maxSpeedUp to fit, and a story that still does not fit fails with `too_long`
 * instead of producing a longer (more expensive) video.
 */
export async function renderAnimation(raw, {outFile, workDir, synthesize = synthesizeVoiceovers, localVoice, openStage, encoderPath = 'ffmpeg', log = () => {}, signal, maxBytes = 8 * 1024 * 1024} = {}) {
  const checked = validatePlan(raw);
  if (!checked.ok) throw new AnimationError('invalid_plan', checked.issues.join(' '));
  const plan = checked.plan;
  const {width, height} = FORMATS[plan.format];
  await mkdir(workDir, {recursive: true});
  signal?.throwIfAborted();
  const voice = VOICES[plan.voice];
  const speak = (speed) => synthesize(
    {voice: {enabled: true, lang: 'es', sid: voice.sid, speed}, scenes: plan.scenes.map((scene) => ({voiceover: scene.narration}))},
    {outDir: workDir, signal, localVoice},
  );
  let speedUp = 1, clips = await speak(voice.speed);
  if (!clips || clips.some((clip) => !clip)) throw new AnimationError('voice_failed', 'The narration could not be synthesized.');
  let timeline = schedule(plan, clips, speedUp);
  if (totalOf(timeline) > plan.seconds) {
    // Fixed time (leads and tails) cannot shrink; only the speech can, by speeding the voice up.
    const fixed = LEAD * plan.scenes.length + TAIL * (plan.scenes.length - 1) + END_TAIL;
    const speech = timeline.reduce((sum, scene) => sum + scene.speech, 0);
    if (plan.seconds - fixed <= 0) throw new AnimationError('too_long', `${plan.seconds} s is too short for ${plan.scenes.length} scenes.`);
    speedUp = Math.min(LIMITS.maxSpeedUp, (speech / (plan.seconds - fixed)) * 1.03);
    if (speedUp > 1) {
      clips = await speak(voice.speed * speedUp);
      if (!clips || clips.some((clip) => !clip)) throw new AnimationError('voice_failed', 'The narration could not be synthesized.');
      timeline = schedule(plan, clips, speedUp);
    }
  }
  const total = totalOf(timeline);
  if (total > plan.seconds + 0.05) throw new AnimationError('too_long', `The story needs ${total.toFixed(1)} s but ${plan.seconds} s were requested.`);
  log(`scenes ${timeline.map((s) => s.dur.toFixed(1)).join(', ')} total ${total.toFixed(1)}s`);

  const fps = LIMITS.fps, frames = Math.round(total * fps);
  const args = ['-y', '-f', 'image2pipe', '-framerate', String(fps), '-i', '-'];
  timeline.forEach((scene) => args.push('-i', path.join(workDir, scene.file)));
  // The stage sends full-range JPEGs. Convert the actual pixels as well as the MP4 tags,
  // so players agree on black levels with or without the optional film finish.
  let filter = plan.finish ? finishFilter(plan.style) + '[vout]' : '[0:v]';
  filter += 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,' +
    'setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709[video];';
  filter += timeline.map((scene, i) => `[${i + 1}:a]adelay=${Math.round((scene.start + scene.lead) * 1000)}|${Math.round((scene.start + scene.lead) * 1000)}[v${i}];`).join('');
  filter += timeline.map((_, i) => `[v${i}]`).join('') + `amix=inputs=${timeline.length}:normalize=0[voice];`;
  if (plan.music) {
    filter += `${STYLE_MUSIC[resolveLook(plan.style).base]}:s=48000:d=${total.toFixed(2)}[tone];anoisesrc=d=${total.toFixed(2)}:c=pink:a=0.03:r=48000,lowpass=f=1800[air];`;
    filter += `[tone][air]amix=inputs=2:normalize=0,volume=0.9,afade=t=in:d=1.2,afade=t=out:st=${Math.max(0, total - 1.8).toFixed(2)}:d=1.8[bed];`;
    // A soft whoosh under each cut between scenes (filtered pink noise with a quick swell).
    const cuts = timeline.slice(1);
    cuts.forEach((scene, i) => {
      const ms = Math.max(0, Math.round((scene.start - 0.05) * 1000));
      filter += `anoisesrc=d=0.6:c=pink:a=0.6:r=48000,highpass=f=350,lowpass=f=5000,afade=t=in:d=0.28,afade=t=out:st=0.3:d=0.3,volume=0.5,adelay=${ms}|${ms}[w${i}];`;
    });
    const fx = cuts.length ? cuts.map((_, i) => `[w${i}]`).join('') + `amix=inputs=${cuts.length}:normalize=0[fx];` : '';
    filter += fx;
    filter += cuts.length
      ? `[voice][fx][bed]amix=inputs=3:weights='1 0.45 0.5':normalize=0,loudnorm=I=-16:TP=-1.5:LRA=9[a]`
      : `[voice][bed]amix=inputs=2:weights='1 0.5':normalize=0,loudnorm=I=-16:TP=-1.5:LRA=9[a]`;
  } else filter += `[voice]loudnorm=I=-16:TP=-1.5:LRA=9[a]`;
  // The file must fit a chat attachment: cap the video bitrate from the length (audio takes 192 kb/s).
  const maxrate = Math.floor((maxBytes * 8 / total - 200_000) * 0.9);
  if (maxrate < 300_000) throw new AnimationError('too_large', `${plan.seconds} s cannot fit ${(maxBytes / 1048576).toFixed(0)} MiB.`);
  args.push('-filter_complex', filter, '-map', '[video]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'medium',
    '-crf', '21', '-maxrate', String(maxrate), '-bufsize', String(maxrate * 2), '-pix_fmt', 'yuv420p',
    '-r', String(fps), '-c:a', 'aac', '-ar', '48000', '-b:a', '192k', '-t', total.toFixed(2), '-movflags', '+faststart', outFile);
  await mkdir(path.dirname(outFile), {recursive: true});

  signal?.throwIfAborted();
  if (!openStage) await stageAssets(workDir);
  const three = openStage ? true : await stageEngine(workDir);
  log(three ? 'stage: Three.js' : 'stage: 2D fallback (three is not installed)');
  const config = {...lookConfig(plan.style), width, height, finish: plan.finish, subtitles: plan.subtitles, three,
    scenes: timeline.map(({title, narration, art, layers, lead, speech, dur}) => ({title, narration, art, layers, lead, speech, dur}))};
  const stage = await (openStage ? openStage(config, signal) : openBrowserStage(workDir, config, signal, log));
  try {
    await encode(stage, encoderPath, args, frames, fps, signal, log);
  } finally { await stage.close(); }
  const bytes = (await stat(outFile)).size;
  if (bytes > maxBytes) throw new AnimationError('too_large', `The video is ${bytes} bytes, over the ${maxBytes} limit.`);
  const sha256 = createHash('sha256').update(await readFile(outFile)).digest('hex');
  return {file: outFile, bytes, sha256, seconds: Number(total.toFixed(2)), scenes: timeline.length, speedUp: Number(speedUp.toFixed(2))};
}

async function encode(stage, encoderPath, args, frames, fps, signal, log) {
  signal?.throwIfAborted();
  const encoder = ffmpeg(encoderPath, args);
  // A killed ffmpeg closes its stdin: swallow the EPIPE so cleanup below always runs.
  encoder.child.stdin.on('error', () => {});
  encoder.done.catch(() => {}); // awaited below on success; never an unhandled rejection after an abort
  const closed = new Promise((resolve) => encoder.child.once('close', resolve));
  const abort = () => { encoder.child.kill('SIGKILL'); };
  signal?.addEventListener('abort', abort, {once: true});
  try {
    for (let i = 0; i < frames; i++) {
      if (signal?.aborted) throw new AnimationError('cancelled', 'Cancelled.');
      if (encoder.child.stdin.destroyed) {
        await encoder.done;
        throw new AnimationError('ffmpeg_failed', 'Encoder stopped before the last frame.');
      }
      const url = await stage.frame(i / fps);
      const buffer = Buffer.from(url.split(',')[1], 'base64');
      if (!encoder.child.stdin.write(buffer)) await Promise.race([new Promise((resolve) => encoder.child.stdin.once('drain', resolve)), closed]);
      if (i % 150 === 0) log(`frame ${i}/${frames}`);
    }
    encoder.child.stdin.end();
    await encoder.done;
  } catch (error) {
    encoder.child.kill('SIGKILL');
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
    await closed;
  }
}

export async function frameAt(rawPlan, seconds, outPng, workDir, {motif} = {}) {
  // Debug helper: one frame of a plan with fixed durations, for visual review without a voice.
  const checked = validatePlan(rawPlan);
  if (!checked.ok) throw new AnimationError('invalid_plan', checked.issues.join(' '));
  const plan = checked.plan, {width, height} = FORMATS[plan.format];
  await mkdir(workDir, {recursive: true}); await stageAssets(workDir);
  const three = await stageEngine(workDir);
  const per = plan.seconds / plan.scenes.length;
  const stage = await openBrowserStage(workDir, {...lookConfig(plan.style, motif), width, height, finish: plan.finish,
    subtitles: plan.subtitles, three, scenes: plan.scenes.map((s) => ({...s, lead: LEAD, speech: Math.max(0, per - 1), dur: per}))});
  try {
    await stage.frame(seconds);
    await stage.screenshot(outPng);
  } finally { await stage.close(); }
}
