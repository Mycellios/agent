import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {FORMATS, LIMITS, VOICES, speechBudget, validatePlan} from './plan.mjs';
import {validateArt} from './art.mjs';
import {fitTitle, planCaptions} from './text-layout.mjs';
import {existsSync} from 'node:fs';
import {narrationWav} from './voice.mjs';
import {stageAsset} from './runtime.mjs';
import {AnimationError, finishFilter, renderAnimation, stageEngine} from './render.mjs';

const scene = (title = 'Título', narration = 'Una frase corta para la escena.') => ({title, narration});
const plan = (over = {}) => ({style: 'noir', format: '9:16', seconds: 30, voice: 'natural', music: true, scenes: [scene(), scene('Dos')], ...over});

test('accepts a complete plan and normalises case', () => {
  const result = validatePlan(plan({style: 'Noir', voice: 'Grave'}));
  assert.equal(result.ok, true);
  assert.equal(result.plan.style, 'noir');
  assert.equal(result.plan.voice, 'grave');
});

test('card values map onto engine values', () => {
  for (const format of Object.keys(FORMATS)) assert.equal(validatePlan(plan({format})).ok, true);
  for (const voice of Object.keys(VOICES)) assert.equal(validatePlan(plan({voice})).ok, true);
});

test('the longest titles fit each format without losing words or splitting a grapheme', () => {
  const measureAt = (px) => (word) => Array.from(word).length * px * .6;
  for (const [width, height, size] of [[700, 324, 106], [930, 224, 104], [930, 144, 78]]) {
    for (const text of ['En una noche de luna llena '.repeat(3).slice(0, 80), 'X'.repeat(80), 'a\u0301'.repeat(40)]) {
      const {lines, px, lineHeight} = fitTitle(text, {width, height, size}, measureAt);
      assert.ok(lines.length * lineHeight <= height);
      assert.ok(lines.every((line) => measureAt(px)(line) <= width && !line.startsWith('\u0301')));
      assert.equal(lines.join('').replaceAll(' ', ''), text.replaceAll(' ', ''));
    }
  }
});

test('caption phrases respect pauses, two-line bounds and the complete voice timeline', () => {
  const narration = 'En el confín de la galaxia, un faro guiaba a las naves.';
  const plan = (text) => planCaptions({narration: text, lead: .5, speech: 4}, 18, (word) => word.length, 1);
  const words = (chunk) => chunk.rows.flatMap((row) => row.words);
  assert.equal(words(plan(narration)[0]).map((item) => item.word).join(' '), 'En el confín de la galaxia,');
  for (const text of [narration, 'X'.repeat(260), 'hola '.repeat(52), 'Una tormenta de meteoritos apagó su luz.']) {
    const chunks = plan(text);
    assert.ok(chunks.every((chunk) => chunk.rows.length <= 2 && chunk.rows.every((row) => row.width <= 18)));
    const items = chunks.flatMap(words);
    assert.equal(items.map((item) => item.word).join(''), text.replaceAll(' ', ''));
    assert.equal(items[0].start, .5);
    assert.equal(items.at(-1).end, 4.5);
    for (let i = 1; i < items.length; i++) assert.equal(items[i - 1].end, items[i].start);
  }
});

for (const [name, change] of [
  ['an unknown field', {html: '<b>x</b>'}],
  ['the automatic style, which the Mico must resolve first', {style: 'auto'}],
  ['an unknown style', {style: 'anime'}],
  ['an unknown format', {format: '4:3'}],
  ['too short a length', {seconds: LIMITS.seconds.min - 1}],
  ['too long a length', {seconds: LIMITS.seconds.max + 1}],
  ['a non numeric length', {seconds: '30'}],
  ['a fractional length', {seconds: 10.7}],
  ['an unknown voice', {voice: 'robot'}],
  ['a non boolean music flag', {music: 'yes'}],
  ['no scenes', {scenes: []}],
  ['too many scenes', {scenes: Array.from({length: LIMITS.scenes.max + 1}, () => scene())}],
  ['an empty title', {scenes: [scene('  ')]}],
  ['a title that is too long', {scenes: [scene('x'.repeat(LIMITS.title + 1))]}],
  ['a narration that is too long', {scenes: [scene('A', 'x'.repeat(LIMITS.narration + 1))]}],
  ['an extra key in a scene', {scenes: [{...scene(), image: 'file:///etc/passwd'}]}],
]) {
  test(`refuses ${name}`, () => assert.equal(validatePlan(plan(change)).ok, false));
}

test('subtitles and the film finish are on unless turned off, and must be booleans', () => {
  const on = validatePlan(plan()).plan;
  assert.equal(on.subtitles, true);
  assert.equal(on.finish, true);
  const off = validatePlan(plan({subtitles: false, finish: false})).plan;
  assert.equal(off.subtitles, false);
  assert.equal(off.finish, false);
  for (const key of ['subtitles', 'finish']) assert.equal(validatePlan(plan({[key]: 'yes'})).ok, false);
});

test('the film finish is a fixed, style-tuned filter with no free text', () => {
  for (const style of ['2d', '3d', 'cartoon', 'noir']) assert.ok(/^[\w\[\]=.:,;/*' +-]+$/.test(finishFilter(style)) && finishFilter(style).startsWith('[0:v]') && finishFilter(style).endsWith('[vout];'));
});

test('refuses non objects', () => {
  for (const value of [null, 'plan', 3, []]) assert.equal(validatePlan(value).ok, false);
});

test('estimates whether the story can fit the requested length', () => {
  const short = validatePlan(plan({seconds: 10, scenes: [scene('A', 'palabra '.repeat(30).trim()), scene('B', 'palabra '.repeat(30).trim())]})).plan;
  assert.equal(speechBudget(short).fits, false);
  assert.equal(speechBudget(validatePlan(plan()).plan).fits, true);
});

test('fails before rendering when the plan is invalid', async () => {
  await assert.rejects(renderAnimation(plan({style: 'nope'}), {outFile: 'x.mp4', workDir: os.tmpdir()}), (error) => error instanceof AnimationError && error.code === 'invalid_plan');
});

test('never produces a video longer than requested: a story that cannot fit fails too_long', async () => {
  const work = await mkdtemp(path.join(os.tmpdir(), 'anim-test-'));
  const seen = [];
  // Narration alone lasts 40 s even sped up, for a 10 s request.
  const synthesize = async (screenplay) => {
    seen.push(screenplay.voice.speed);
    return screenplay.scenes.map((_, i) => ({durationMs: 20_000 / (seen.length > 1 ? 1.3 : 1), relativeFile: `voice/v${i}.wav`}));
  };
  await assert.rejects(
    renderAnimation(plan({seconds: 10}), {outFile: path.join(work, 'x.mp4'), workDir: work, synthesize}),
    (error) => error instanceof AnimationError && error.code === 'too_long',
  );
  assert.equal(seen.length, 2, 'the voice is sped up once before giving up');
  assert.ok(seen[1] <= seen[0] * LIMITS.maxSpeedUp + 1e-9, 'never faster than the cap');
});

test('a failed narration is reported, not rendered silently', async () => {
  const work = await mkdtemp(path.join(os.tmpdir(), 'anim-test-'));
  await assert.rejects(
    renderAnimation(plan(), {outFile: path.join(work, 'x.mp4'), workDir: work, synthesize: async () => null}),
    (error) => error.code === 'voice_failed',
  );
});

// ---------- scene pictures ----------
const GOOD_ART = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000"><defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1b1f4b"/><stop offset="1" stop-color="#f2a65a"/></linearGradient></defs><rect width="1000" height="1000" fill="url(#sky)"/><g opacity="0.8"><circle cx="500" cy="500" r="120" fill="#fff3c4"/><path d="M0 800 C200 700 400 900 1000 760 L1000 1000 L0 1000 Z" fill="#241d4a" stroke="none"/></g></svg>';
const withArt = (art) => plan({scenes: [{...scene(), art}, scene('Dos')]});

test('accepts a picture made of allowed shapes and rebuilds its root', () => {
  const result = validatePlan(withArt(GOOD_ART));
  assert.equal(result.ok, true);
  assert.match(result.plan.scenes[0].art, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 1000 1000" width="1000" height="1000">/);
  assert.equal(result.plan.scenes[1].art, undefined);
});

for (const [name, art] of [
  ['a script element', GOOD_ART.replace('<g ', '<script>alert(1)</script><g ')],
  ['an event handler', GOOD_ART.replace('<rect ', '<rect onload="x()" ')],
  ['an external image', GOOD_ART.replace('<rect ', '<image href="https://example.com/a.png"/><rect ')],
  ['a foreignObject', GOOD_ART.replace('<g ', '<foreignObject><div/></foreignObject><g ')],
  ['text inside the picture', GOOD_ART.replace('<g ', '<text x="1" y="1">hola</text><g ')],
  ['a style element', GOOD_ART.replace('<g ', '<style>rect{fill:red}</style><g ')],
  ['a filter attribute', GOOD_ART.replace('<rect ', '<rect filter="url(#f)" ')],
  ['an external url() reference', GOOD_ART.replace('url(#sky)', 'url(https://example.com/x.svg#a)')],
  ['an href attribute', GOOD_ART.replace('<rect ', '<rect href="#sky" ')],
  ['an entity', GOOD_ART.replace('#fff3c4', '&#35;fff3c4')],
  ['a comment', GOOD_ART.replace('<g ', '<!-- hi --><g ')],
  ['a doctype or xml prolog', '<?xml version="1.0"?>' + GOOD_ART],
  ['a wrong viewBox', GOOD_ART.replace('0 0 1000 1000', '0 0 10 10')],
  ['a missing namespace', GOOD_ART.replace(' xmlns="http://www.w3.org/2000/svg"', '')],
  ['unclosed elements', GOOD_ART.replace('</g>', '')],
  ['content after the root', GOOD_ART + '<rect width="1" height="1"/>'],
  ['text between tags', GOOD_ART.replace('<g ', 'hola<g ')],
  ['a non string', {svg: true}],
  ['a picture that is too large', GOOD_ART.replace('</svg>', '<g>' + '<rect width="1" height="1"/>'.repeat(500) + '</g></svg>')],
  ['too many elements', GOOD_ART.replace('</svg>', '<g>' + '<rect/>'.repeat(620) + '</g></svg>')],
]) {
  test(`refuses a picture with ${name}`, () => assert.equal(validatePlan(withArt(art)).ok, false));
}

test('pictures together stay within the total budget', () => {
  const big = GOOD_ART.replace('</svg>', '<g>' + '<rect width="1" height="1"/>'.repeat(380) + '</g></svg>');
  assert.ok(big.length > 10_000 && big.length <= 12_000);
  const scenes = Array.from({length: 8}, (_, i) => ({...scene(`S${i}`), art: big}));
  assert.equal(validatePlan(plan({scenes})).ok, false);
});

for (const [name, art] of [
  ['a duplicated root attribute', GOOD_ART.replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ')],
  ['a non breaking space as a separator', GOOD_ART.replace('<rect width', '<rect width')],
]) {
  test(`refuses a picture with ${name}`, () => assert.equal(validatePlan(withArt(art)).ok, false));
}

test('a null picture means no picture', () => {
  const result = validatePlan(withArt(null));
  assert.equal(result.ok, true);
  assert.equal(result.plan.scenes[0].art, undefined);
});

test('a picture is split into depth layers that keep the shared definitions', () => {
  const defs = '<defs><linearGradient id="a"><stop offset="0" stop-color="#fff"/></linearGradient></defs>';
  const layered = (n) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000">${defs}${Array.from({length: n}, (_, i) => `<g><rect x="${i}" width="9" height="9" fill="url(#a)"/></g>`).join('')}</svg>`;
  const layers = (n) => validatePlan(withArt(layered(n))).plan.scenes[0].layers;
  assert.equal(layers(1).length, 1, 'a single shape stays one layer');
  assert.equal(layers(3).length, 3, 'a few top-level groups are one layer each');
  assert.equal(layers(9).length, 3, 'many shapes are grouped into three bands');
  for (const layer of layers(3)) assert.match(layer, /<linearGradient id="a">/);
  assert.equal(validatePlan(plan()).plan.scenes[0].layers, undefined, 'no picture, no layers');
  const nested = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000"><g><linearGradient id="a"><stop offset="0"/></linearGradient><rect width="9" height="9"/></g><g><rect width="9" height="9" fill="url(#a)"/></g></svg>`;
  assert.equal(validatePlan(withArt(nested)).plan.scenes[0].layers.length, 1, 'definitions nested in a group keep the picture whole');
});

test('the stage brings its own copy of Three.js when the package is installed, else it reports the 2D fallback', async () => {
  const work = await mkdtemp(path.join(os.tmpdir(), 'anim-stage-'));
  const three = await stageEngine(work);
  assert.equal(existsSync(path.join(work, 'stage.js')), true);
  assert.equal(existsSync(path.join(work, 'text-layout.mjs')), true);
  assert.equal(existsSync(path.join(work, 'three.module.js')), three);
  assert.equal(existsSync(path.join(work, 'three.core.js')), three);
  assert.equal(existsSync(path.join(work, 'jsm', 'postprocessing', 'UnrealBloomPass.js')), three);
  assert.equal(existsSync(path.join(work, 'jsm', 'environments', 'RoomEnvironment.js')), three);
});

test('the reference drawing shown to models passes the art validator with several depth layers', async () => {
  const {readFile} = await import('node:fs/promises');
  const source = await readFile(new URL('../../src/agent/packages/adapters/src/builtin-tools.ts', import.meta.url), 'utf8');
  const match = source.match(/RENDER_ANIMATION_ART_EXAMPLE =\s*'([\s\S]*?)';/);
  assert.ok(match, 'example constant exists');
  const result = validateArt(match[1].replaceAll("\\'", "'"));
  assert.equal(result.ok, true, result.error);
  assert.ok(result.layers.length >= 3);
});

test('looks: every look resolves, the card and the adapter list the same ids', async () => {
  const {readFile} = await import('node:fs/promises');
  const {LOOK_IDS, resolveLook} = await import('./looks.mjs');
  const base = new URL('../../src/agent/packages/adapters/src/', import.meta.url);
  const adapter = await readFile(new URL('animation-launch.ts', base), 'utf8');
  const listed = adapter.match(/ENGINE_STYLES = \[([^\]]*)\]/)[1].match(/"([a-z0-9]+)"/g).map((x) => x.replaceAll('"', ''));
  assert.deepEqual(listed, LOOK_IDS);
  const card = await readFile(new URL('app-launch-offers.ts', base), 'utf8');
  const cardIds = [...card.matchAll(/\{ id: "([a-z0-9]+)", label: "[^"]+", description:/g)].map((m) => m[1]);
  assert.deepEqual(cardIds, LOOK_IDS);
  for (const id of LOOK_IDS) {
    const look = resolveLook(id);
    assert.ok(['2d', '3d', 'cartoon', 'noir'].includes(look.base));
    for (const palette of look.style?.palettes ?? []) assert.equal(palette.length, 4);
    assert.ok(finishFilter(id).includes('[vout]'));
  }
  assert.equal(resolveLook('__proto__'), null);
  assert.equal(validatePlan({style: 'synthwave', format: '9:16', seconds: 20, voice: 'natural', scenes: [{title: 'Hola', narration: 'Una frase corta.'}]}).ok, true);
});

test('looks: the art direction text covers every card label, and unknown looks are rejected clearly', async () => {
  const {readFile} = await import('node:fs/promises');
  const base = new URL('../../src/agent/packages/', import.meta.url);
  const card = await readFile(new URL('adapters/src/app-launch-offers.ts', base), 'utf8');
  const labels = [...card.matchAll(/\{ id: "[a-z0-9]+", label: "([^"]+)", description:/g)].map((m) => m[1].toLowerCase());
  const ask = await readFile(new URL('contracts/src/app-launch-ask.ts', base), 'utf8');
  const block = ask.match(/LOOK_ART_DIRECTION: Record<string, string> = \{([\s\S]*?)\n\};/)[1];
  const keys = [...block.matchAll(/^\s*"?([a-z0-9 ]+)"?:/gm)].map((m) => m[1]);
  assert.deepEqual(keys, labels);
  const {lookConfig} = await import('./render.mjs');
  assert.throws(() => lookConfig('__proto__'), /Unknown style/);
});

test('local narration rejects silence and malformed samples, trims silence and writes bounded mono PCM', () => {
  for (const samples of [new Float32Array(4), Float32Array.from([0.2, NaN]), new Float32Array()])
    assert.throws(() => narrationWav({samples, sampleRate: 24000}));
  const samples = new Float32Array(24000);
  samples.fill(-0.66, 6000, 18000);
  const {wav, durationMs} = narrationWav({samples, sampleRate: 24000});
  assert.equal(durationMs, 580);
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.length, 44 + 2 * 13920);
  assert.equal(wav.readInt16LE(44), 0);
  assert.equal(wav.readInt16LE(wav.length - 2), 0);
});

test('the isolated stage cannot serve local inputs, other origins or arbitrary paths', async () => {
  for (const url of ['https://elsewhere.invalid/stage.js', 'file:///stage.html', 'https://animation.invalid/../plan.json',
    'https://animation.invalid/voice/speech-0.wav', 'https://animation.invalid/animation.mp4',
    'https://animation.invalid/stage.js?other', 'https://animation.invalid/%2e%2e/plan.json'])
    assert.equal(await stageAsset('.', url), null);
});

test('cancel and encoder startup failure always release the supplied stage', async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'animation-abort-'));
  let closed = 0;
  const options = {
    workDir, outFile: path.join(workDir, 'test.mp4'), encoderPath: path.join(workDir, 'absent'),
    synthesize: async () => [{durationMs: 300, relativeFile: 'one.wav'}, {durationMs: 300, relativeFile: 'two.wav'}],
    openStage: async () => ({
      frame: async () => 'data:image/jpeg;base64,b25l', close: async () => { closed++; },
    }),
  };
  try {
    await assert.rejects(renderAnimation(plan(), {...options, signal: AbortSignal.abort()}), {name: 'AbortError'});
    assert.equal(closed, 0);
    await assert.rejects(renderAnimation(plan(), options), {code: 'ffmpeg_missing'});
    assert.equal(closed, 1);
  } finally { await rm(workDir, {recursive: true, force: true}); }
});
