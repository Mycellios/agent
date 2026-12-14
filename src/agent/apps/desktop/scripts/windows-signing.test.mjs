import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';

import test from 'node:test';
import assert from 'node:assert/strict';
import { readEngineWorkflow } from '../../../scripts/engine-workflow.mjs';
import { writeWindowsRelease } from './desktop-release.mjs';
import { windowsSigningConfiguration, assertWindowsSignatureReceipt } from './windows-signing.mjs';

const azure = {MYCELLIOS_WINDOWS_SIGNING: 'azure', MYCELLIOS_WINDOWS_PUBLISHER: 'Verified publisher fixture',
  MYCELLIOS_WINDOWS_AZURE_ENDPOINT: 'https://weu.codesigning.azure.net/', MYCELLIOS_WINDOWS_AZURE_ACCOUNT: 'fixture-signing',
  MYCELLIOS_WINDOWS_AZURE_PROFILE: 'public-trust'};

test('without an explicit opt-in the unsigned preview configuration is unchanged', () => {
  for (const env of [{}, {MYCELLIOS_WINDOWS_SIGNING: ''}, {MYCELLIOS_WINDOWS_SIGNING: 'unsigned-preview'}, {CSC_LINK: 'ignored', AZURE_CLIENT_ID: 'ignored'}])
    assert.deepEqual(windowsSigningConfiguration(env), {mode: 'unsigned-preview', publisher: null, build: {forceCodeSigning: false, win: {signExecutable: false}}});
  for (const mode of ['automatic', 'true', 'certificate-store']) assert.throws(() => windowsSigningConfiguration({MYCELLIOS_WINDOWS_SIGNING: mode}));
});

test('an enabled publisher release forces Azure signing with explicit identity and SHA256 timestamping', () => {
  const c = windowsSigningConfiguration(azure);
  assert.equal(c.build.forceCodeSigning, true);
  assert.equal(c.build.win.signExecutable, true);
  assert.equal(c.build.win.azureSignOptions.publisherName, azure.MYCELLIOS_WINDOWS_PUBLISHER);
  assert.equal(c.build.win.azureSignOptions.fileDigest, 'SHA256');
  assert.equal(c.build.win.azureSignOptions.timestampDigest, 'SHA256');
  for (const key of Object.keys(azure).filter(k => k !== 'MYCELLIOS_WINDOWS_SIGNING'))
    assert.throws(() => windowsSigningConfiguration({...azure, [key]: ''}), new RegExp(key));
  for (const endpoint of ['http://weu.codesigning.azure.net', 'https://attacker.test', 'https://weu.codesigning.azure.net@attacker.test/', 'https://weu.codesigning.azure.net/path'])
    assert.throws(() => windowsSigningConfiguration({...azure, MYCELLIOS_WINDOWS_AZURE_ENDPOINT: endpoint}));
});

test('publisher signing alone never opts in to idle installs', () => {
  assert.equal(windowsSigningConfiguration(azure).idleUpdates, false);
  assert.equal(windowsSigningConfiguration({...azure,MYCELLIOS_WINDOWS_IDLE_UPDATES:'true'}).idleUpdates, true);
  assert.throws(() => windowsSigningConfiguration({MYCELLIOS_WINDOWS_IDLE_UPDATES:'true'}), /qualified/);
  assert.throws(() => windowsSigningConfiguration({...azure,MYCELLIOS_WINDOWS_IDLE_UPDATES:'yes'}), /qualified/);
});

test('an installed signature receipt binds every helper, the installer and its uninstaller', () => {
  const sha = 'b'.repeat(64), publisher = azure.MYCELLIOS_WINDOWS_PUBLISHER;
  const receipt = {schema: 'mycellios-windows-signature/2', mode: 'authenticode', publisher,
    files: [['installer','Mycellios-Desktop-1.2.3-windows-x64-pilot.exe'], ['application','Mycellios Desktop.exe'],
      ['uninstaller','Uninstall Mycellios Desktop.exe'],['helper','resources/app-control/agent-desktop-win32-x64.exe'],
      ['helper','resources/app.asar.unpacked/dist/voice-node.exe'],['helper','resources/local-server/another.exe']]
    .map(([role,path]) => ({role, path, sha256: sha, status: 'Valid', publisher, subject:'pinned subject',
      thumbprint: 'c'.repeat(40), timestampSubject: 'Trusted TSA fixture'}))};
  const check = value => assertWindowsSignatureReceipt(value,sha,publisher,'1.2.3');
  assert.doesNotThrow(() => check(receipt));
  assert.throws(() => assertWindowsSignatureReceipt(receipt, 'd'.repeat(64), publisher,'1.2.3'));
  assert.throws(() => assertWindowsSignatureReceipt(receipt, sha, 'Another publisher','1.2.3'));
  assert.throws(() => assertWindowsSignatureReceipt(receipt, sha, publisher,'1.2.4'));
  assert.throws(() => check({...receipt,files:[...receipt.files,receipt.files[0]]}));
  for (const [i] of receipt.files.entries()) {
    for (const patch of [{status:'NotSigned'},{publisher:'Another publisher'},{subject:'other subject'},
          {timestampSubject:null},{thumbprint:''},{sha256:'missing'},{path:'../outside.exe'}]) {
      const bad = structuredClone(receipt); Object.assign(bad.files[i], patch);
      assert.throws(() => check(bad));
    }
    if (i < 5) assert.throws(() => check({...receipt,files:receipt.files.filter((_,j) => j!==i)}));
  }
  assert.throws(() => check({...receipt, mode: 'unsigned-preview'}));
  assert.throws(() => check({...receipt, schema:'mycellios-windows-signature/1'}));
});

test('the release workflow keeps signing opt-in and never prints credentials', () => {
  const workflow = readEngineWorkflow('desktop-windows-release.yml');
  assert.match(workflow, /vars\.WINDOWS_SIGNING_ENABLED == 'true' && 'azure' \|\| ''/);
  assert.match(workflow, /vars\.WINDOWS_SIGNING_ENABLED == 'true' && 'windows-signing' \|\| ''/);
  assert.match(workflow, /azure\/login@[0-9a-f]{40}/);
  assert.match(workflow, /codesigning\.azure\.net --output none/);
  assert.match(workflow, /az account clear/);
  assert.doesNotMatch(workflow, /secrets\.WINDOWS_SIGNING/);
});

const powershell=process.platform==='win32'?'powershell.exe':process.env.MYCELLIOS_TEST_PWSH;
test('installed file verification refuses absent, unsigned and modified helpers before sealing a receipt',
  {skip:!powershell},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'mycellios-verify-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const script=fileURLToPath(new URL('./fixtures/windows-signature-inventory.ps1',import.meta.url));
  execFileSync(powershell,['-NoProfile','-NonInteractive','-File',script,dir],{windowsHide:true,timeout:30_000});
  const receipt=JSON.parse(await readFile(path.join(dir,'windows-signature.json'),'utf8'));
  const installer=await readFile(path.join(dir,'Mycellios-Desktop-1.2.3-windows-x64-pilot.exe'));
  assert.equal(receipt.files.length,7);
  for (const file of receipt.files) {
    const root=file.role==='installer'?dir:path.join(dir,'installed');
    const bytes=await readFile(path.join(root,file.path));
    assert.equal(file.sha256,createHash('sha256').update(bytes).digest('hex'),file.path);
  }
  const sha=createHash('sha256').update(installer).digest('hex');
  assertWindowsSignatureReceipt(receipt,sha,'Fixture publisher','1.2.3');

  // Reuse the fixture output through the actual release writer. No signing
  // credentials or network access are needed to validate the final manifest.
  const version='1.2.3', revision='a'.repeat(40), sourceHash='c'.repeat(64);
  const identity={schema:'mycellios-desktop-build/1',version,revision,tree:'b'.repeat(40),sourceHash,
    platform:'windows-x64',automaticUpdates:false,
    surfaces:Object.fromEntries(['web','desktop','local-server'].map(surface=>[surface,
      {schema:'mycellios-desktop-release/1',surface,version,sourceHash,outputHash:'d'.repeat(64)}]))};
  const installation={passed:true,version,revision,installerSha256:sha,
    measurements:['fresh','legacy-to-compact'].map(label=>({label,exitCode:0,elapsedMs:1000,draftsPreserved:5,taskMarkersPreserved:5}))};
  const smoke={passed:true,version,revision,isolatedProfile:true,installerSha256:sha,installation};
  for(const [name,value] of Object.entries({'desktop-build.json':identity,'packaged-smoke.json':smoke,'installer-qualification.json':installation}))
    await writeFile(path.join(dir,name),JSON.stringify(value));
  await writeFile(path.join(dir,'Mycellios-Desktop-1.2.3-windows-x64-pilot.exe.blockmap'),'fixture');
  const env={...azure,MYCELLIOS_WINDOWS_PUBLISHER:'Fixture publisher',MYCELLIOS_WINDOWS_IDLE_UPDATES:'true'};
  const previous=new Map(Object.keys(env).map(key=>[key,process.env[key]]));
  try{
    Object.assign(process.env,env);
    await assert.rejects(writeWindowsRelease(dir,identity,{...smoke,expedited:true,
      installation:{passed:false,status:'not-run',reason:'operator-expedited-release'}}),/real installation/);
    const release=await writeWindowsRelease(dir,identity,smoke);
    assert.equal(release.automaticUpdates,false);
    assert.equal(release.idleUpdates,true);
    assert.equal(release.signature,'authenticode');
    assert.equal(release.signatureReceiptSha256,createHash('sha256').update(await readFile(path.join(dir,'windows-signature.json'))).digest('hex'));
    process.env.MYCELLIOS_WINDOWS_IDLE_UPDATES='false';
    await assert.rejects(writeWindowsRelease(dir,identity,smoke),/immutable/);
  }finally{
    for(const [key,value] of previous) if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
});
