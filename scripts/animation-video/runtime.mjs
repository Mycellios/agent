// No listener or directory server. Both Chromium hosts expose only the immutable stage
// files below. Narration, input files and the rendered movie are never web resources.
import {copyFile, mkdir, readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, '../..');
export const requireAgent = createRequire(path.join(repoRoot, 'src/agent/package.json'));
export const ORIGIN = 'https://animation.invalid';
const PAGE = ['stage.html', 'stage.js', 'text-layout.mjs'];
const THREE = ['three.module.js', 'three.core.js'];
const ADDONS = [
  'postprocessing/EffectComposer.js', 'postprocessing/RenderPass.js', 'postprocessing/ShaderPass.js', 'postprocessing/UnrealBloomPass.js',
  'postprocessing/OutputPass.js', 'postprocessing/Pass.js', 'postprocessing/MaskPass.js', 'environments/RoomEnvironment.js',
  'shaders/CopyShader.js', 'shaders/LuminosityHighPassShader.js', 'shaders/OutputShader.js',
];
const FONTS = ['manrope', 'fraunces'];
const ASSETS = new Set([...PAGE, ...THREE, ...ADDONS.map((file) => 'jsm/' + file), ...FONTS.map((name) => 'assets/' + name + '.woff2')]);

export async function stageAssets(workDir) {
  const assets = path.join(workDir, 'assets');
  await mkdir(assets, {recursive: true});
  for (const font of FONTS) {
    const source = requireAgent.resolve(`@fontsource-variable/${font}/files/${font}-latin-wght-normal.woff2`);
    await copyFile(source, path.join(assets, font + '.woff2'));
    await copyFile(path.resolve(path.dirname(source), '../LICENSE'), path.join(assets, font + '-LICENSE.txt'));
  }
}

export async function stageEngine(workDir) {
  await mkdir(workDir, {recursive: true});
  for (const file of PAGE) await copyFile(path.join(here, file), path.join(workDir, file));
  let build;
  try { build = path.dirname(requireAgent.resolve('three')); }
  catch (error) { if (error.code === 'MODULE_NOT_FOUND') return false; throw error; }
  for (const file of THREE) await copyFile(path.join(build, file), path.join(workDir, file));
  await copyFile(path.resolve(build, '../LICENSE'), path.join(workDir, 'three-LICENSE.txt'));
  const addons = path.resolve(build, '../examples/jsm');
  for (const file of ADDONS) {
    await mkdir(path.dirname(path.join(workDir, 'jsm', file)), {recursive: true});
    await copyFile(path.join(addons, file), path.join(workDir, 'jsm', file));
  }
  return true;
}

export async function stageAsset(directory, url) {
  if (!url.startsWith(ORIGIN + '/')) return null;
  const file = url.slice(ORIGIN.length + 1);
  if (!ASSETS.has(file)) return null;
  const contentType = file.endsWith('.woff2') ? 'font/woff2' : file.endsWith('.html') ? 'text/html' : 'text/javascript';
  return {body: await readFile(path.join(directory, file)), contentType};
}

// Only CLI/debug builds load Playwright. Desktop supplies its own sandboxed web contents.
export function loadChromium() { return requireAgent('playwright').chromium; }

export async function loadStage(page, directory) {
  await page.route('**/*', async (route) => {
    const asset = await stageAsset(directory, route.request().url()).catch(() => null);
    if (asset) await route.fulfill(asset);
    else await route.abort('blockedbyclient');
  });
  await page.goto(ORIGIN + '/stage.html');
  await page.evaluate(() => window.ready.then(() => true));
}

export async function openBrowserStage(directory, config, signal, log = () => {}) {
  signal?.throwIfAborted();
  const browser = await loadChromium().launch();
  const abort = () => { void browser.close().catch(() => {}); };
  const close = async () => {
    signal?.removeEventListener('abort', abort);
    await browser.close();
  };
  signal?.addEventListener('abort', abort, {once: true});
  try {
    signal?.throwIfAborted();
    const page = await browser.newPage({viewport: {width: config.width, height: config.height}, serviceWorkers: 'block'});
    page.on('console', (message) => { if (message.type() === 'error') log('stage: ' + message.text().slice(0, 200)); });
    await loadStage(page, directory);
    await page.evaluate((cfg) => window.setup(cfg), config);
    return {frame: (time) => page.evaluate((t) => window.frame(t), time), screenshot: (file) => page.locator('canvas').screenshot({path: file}), close};
  } catch (error) { await close(); throw error; }
}
