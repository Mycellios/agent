import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {mkdir, mkdtemp, readFile, rm, writeFile, appendFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {stageSignedHelpers, verifySignedHelperPins, windowsPackageInputs} from './windows-signed-helpers.mjs';
import {windowsSigningConfiguration} from './windows-signing.mjs';
import {writeStandaloneWindowsConfig} from './windows-installer.mjs';
const require = createRequire(import.meta.url);
const asar = require('@electron/asar');
const {getFileMatchers,copyFiles} = require('app-builder-lib/out/fileMatcher.js');
const {getConfig} = require('app-builder-lib/out/util/config/config.js');
const {WinPackager} = require('app-builder-lib');
const digest = value => createHash('sha256').update(value).digest('hex');
const signing = windowsSigningConfiguration({
  MYCELLIOS_WINDOWS_SIGNING:'azure', MYCELLIOS_WINDOWS_PUBLISHER:'Fixture publisher',
  MYCELLIOS_WINDOWS_AZURE_ENDPOINT:'https://weu.codesigning.azure.net', MYCELLIOS_WINDOWS_AZURE_ACCOUNT:'fixture',
  MYCELLIOS_WINDOWS_AZURE_PROFILE:'fixture', MYCELLIOS_WINDOWS_IDLE_UPDATES:'true',
});

test('the pinned packager signs normal executable files and never signs the two pre-signed copies twice', () => {
  const shouldSign = file => WinPackager.prototype.shouldSignFile.call({platformSpecificBuildOptions:signing.build.win},file,true);
  for (const file of ['Mycellios Desktop.exe','Uninstall Mycellios Desktop.exe','input.exe','extra/helper.exe'])
    assert.equal(shouldSign(file),true);
  for (const file of ['resources/app-control/agent-desktop-win32-x64.exe','resources/app.asar.unpacked/dist/voice-node.exe'])
    assert.equal(shouldSign(file),false);
  assert.deepEqual(windowsPackageInputs(windowsSigningConfiguration({}),'.'),{policy:{mode:'unsigned-preview'},files:[]});
});

test('builder file selection and real ASAR retain the staged helper hashes without editing the inputs',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'windows-pins-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const appDir=path.join(root,'apps/desktop'), outDir=path.join(root,'out'), payload=path.join(root,'payload');
  const resources=path.join(root,'resources'),dist=path.join(appDir,'dist');
  const control='agent-desktop-win32-x64.exe', source=path.join(root,'node_modules/agent-desktop/bin',control);
  for (const folder of [path.dirname(source),dist,resources]) await mkdir(folder,{recursive:true});
  await writeFile(source,'control');await writeFile(source+'.sha256',digest('control')+'  '+control);
  await writeFile(path.join(dist,'voice-node.exe'),'voice');
  await writeFile(path.join(dist,'main.js'),'entry');
  await writeFile(path.join(dist,'voice-node-runtime.json'),JSON.stringify({platform:'win32',arch:'x64',sha256:digest('voice')}));
  await writeFile(path.join(appDir,'package.json'),JSON.stringify({version:'1.0.0',name:'fixture'}));
  const inputs=windowsPackageInputs(signing,outDir);
  const configFile=await writeStandaloneWindowsConfig(appDir,{files:['dist/**/*','package.json',...inputs.files],
    extraResources:[{from:source,to:'app-control/'+control}],extraMetadata:{mycelliosWindows:inputs.policy},win:signing.build.win},outDir);
  const config=await getConfig(appDir,configFile,null);
  const ctx={outDir,packager:{config,info:{appDir},signIf:async file=>appendFile(file,'-fixture')}};
  await assert.rejects(stageSignedHelpers({...ctx,packager:{...ctx.packager,signIf:async()=>{}}},signing),/no signature/);
  await writeFile(source,'changed');
  await assert.rejects(stageSignedHelpers(ctx,signing),/changed/);
  await writeFile(source,'control');
  await stageSignedHelpers(ctx,signing);
  assert.equal(await readFile(source,'utf8'),'control');
  assert.equal(await readFile(path.join(dist,'voice-node.exe'),'utf8'),'voice');
  const opts={defaultSrc:appDir,globalOutDir:outDir,macroExpander:x=>x,customBuildOptions:{}};
  const matchers=getFileMatchers(config,'files',payload,opts);
  assert.equal(matchers[0].createFilter()(path.join(dist,'voice-node.exe'),{isDirectory:()=>false}),false);
  await copyFiles(matchers);
  await copyFiles(getFileMatchers(config,'extraResources',resources,opts));
  assert.equal(await readFile(path.join(payload,'dist/voice-node.exe'),'utf8'),'voice-fixture');
  assert.equal(await readFile(path.join(payload,'dist/main.js'),'utf8'),'entry');
  assert.equal(await readFile(path.join(resources,'app-control',control),'utf8'),'control-fixture');
  const {createTransformer}=require('app-builder-lib/out/fileTransformer.js');
  const transform=createTransformer(appDir,config,config.extraMetadata,null);
  const pkg=await transform(path.join(appDir,'package.json'));
  await writeFile(path.join(payload,'package.json'),pkg);
  await asar.createPackageWithOptions(payload,path.join(resources,'app.asar'),{unpack:'**/voice-node*'});
  await verifySignedHelperPins(resources,signing);
  await assert.rejects(verifySignedHelperPins(resources,{...signing,idleUpdates:false}),/policy/);
  await appendFile(path.join(resources,'app-control',control),'wrong');
  await assert.rejects(verifySignedHelperPins(resources,signing),/hashes/);
});
