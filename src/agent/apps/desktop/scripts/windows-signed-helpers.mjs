import {createHash} from 'node:crypto';
import {readFile, writeFile, lstat, mkdir, mkdtemp, rename, rm} from 'node:fs/promises';
import path from 'node:path';
import {createRequire} from 'node:module';
import {windowsSigningConfiguration} from './windows-signing.mjs';

const require = createRequire(import.meta.url);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const control = 'agent-desktop-win32-x64.exe';
const voice = 'voice-node.exe';
const voiceReceipt = 'voice-node-runtime.json';

export function windowsPackageInputs(signing, output) {
  const signed = signing.mode === 'azure';
  return {
    policy: signed ? {mode:'authenticode', publisher:signing.publisher, idleUpdates:signing.idleUpdates} : {mode:'unsigned-preview'},
    // The signed copies replace only these two files. Electron-builder packs
    // the rest of dist from its original, verified release-continuity tree.
    files: signed ? ['!dist/'+voice,'!dist/'+voiceReceipt,
      {from:path.resolve(output,'signed-helpers'),to:'dist',filter:[voice,voiceReceipt]}] : [],
  };
}

// beforePack runs after release-continuity verification and before ASAR creation.
// Single-file extraResources bypass electron-builder's copy transformer. Sign
// private copies, never the locked npm binary or a verified build output.
export async function stageSignedHelpers({packager, outDir}, signing = windowsSigningConfiguration()) {
  const config = packager.config;
  const policy = config.extraMetadata?.mycelliosWindows;
  if (signing.mode !== 'azure' || policy?.mode !== 'authenticode' ||
      policy.publisher !== signing.publisher || policy.idleUpdates !== signing.idleUpdates)
    throw Error('Windows signing policy changed before packing');
  const dir = path.resolve(outDir,'signed-helpers');
  await mkdir(dir,{recursive:true});
  const scratch = await mkdtemp(path.join(dir,'sign-'));
  try {
    const desktop = packager.info.appDir;
    const source = path.resolve(desktop,'../../node_modules/agent-desktop/bin',control);
    const entry = config.extraResources.find(resource => resource.to === 'app-control/'+control);
    if (!entry || path.resolve(entry.from) !== source) throw Error('Missing pinned Windows control helper');
    const sign = async (file, expected, name) => {
      if (!(await lstat(file)).isFile()) throw Error('Expected a regular Windows helper');
      const bytes = await readFile(file);
      if (digest(bytes) !== expected) throw Error('Windows helper changed before signing');
      const candidate = path.join(scratch,'input.exe');
      await writeFile(candidate,bytes,{flag:'wx'});
      await packager.signIf(candidate);
      const signed = digest(await readFile(candidate));
      if (signed === expected) throw Error('Windows helper signing produced no signature');
      await rename(candidate,path.join(dir,name));
      return signed;
    };
    const sourceSha256 = (await readFile(source+'.sha256','utf8')).trim().split(/\s+/)[0];
    policy.control = {sourceSha256, signedSha256:await sign(source,sourceSha256,control)};
    entry.from = path.join(dir,control);
    const receipt = JSON.parse(await readFile(path.join(desktop,'dist',voiceReceipt),'utf8'));
    if (receipt.platform !== 'win32' || receipt.arch !== 'x64') throw Error('Wrong voice runtime platform');
    receipt.sha256 = await sign(path.join(desktop,'dist',voice),receipt.sha256,voice);
    await writeFile(path.join(dir,voiceReceipt),JSON.stringify(receipt)+'\n');
  } finally { await rm(scratch,{recursive:true,force:true}); }
}

export async function verifySignedHelperPins(resources, signing = windowsSigningConfiguration()) {
  const {extractFile} = require('@electron/asar');
  const policy = JSON.parse(extractFile(path.join(resources,'app.asar'),'package.json')).mycelliosWindows;
  const voiceDir = path.join(resources,'app.asar.unpacked/dist');
  const receipt = JSON.parse(await readFile(path.join(voiceDir,voiceReceipt),'utf8'));
  if (signing.mode !== 'azure' || policy?.mode !== 'authenticode' || policy.publisher !== signing.publisher ||
      policy.idleUpdates !== signing.idleUpdates || !/^[a-f0-9]{64}$/.test(policy.control?.sourceSha256 ?? '') ||
      policy.control?.signedSha256 !== digest(await readFile(path.join(resources,'app-control',control))) ||
      receipt.sha256 !== digest(await readFile(path.join(voiceDir,voice))))
    throw Error('Packaged Windows helper hashes or update policy differ');
}
