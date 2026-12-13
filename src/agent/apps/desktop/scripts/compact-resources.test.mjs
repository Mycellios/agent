import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,access,rename} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {compactServer,stageCompactResources,verifyCompactServer} from './compact-resources.mjs';
const require=createRequire(import.meta.url),asar=require('@electron/asar');

async function fixture() {
  const root=await mkdtemp(path.join(tmpdir(),'mycellios-compact-'));
  const source=path.join(root,'source'),target=path.join(root,'server');
  async function put(name,content){const file=path.join(source,name);await mkdir(path.dirname(file),{recursive:true});await writeFile(file,content);}
  await put('package.json','{"name":"local-fixture","type":"module"}');
  await put('prisma/schema.prisma','// preserved migration schema');
  await put('prisma.config.mjs',`import value from 'plain-js';console.log(JSON.stringify({migrationCli:value===42}));`);
  await put('node_modules/plain-js/package.json','{"name":"plain-js","type":"module","exports":"./index.js"}');
  await put('node_modules/plain-js/index.js','export default 42;');
  await put('node_modules/plain-cjs/package.json','{"name":"plain-cjs","main":"index.cjs"}');
  await put('node_modules/plain-cjs/index.cjs','module.exports=42;');
  await put('node_modules/native-shim/package.json','{"name":"native-shim","main":"index.cjs","exports":"./index.cjs"}');
  await put('node_modules/native-shim/index.cjs',`module.exports=require('plain-cjs');`);
  await put('node_modules/native-shim/vendor/native.exe',Buffer.from([1,2,3]));
  await put('node_modules/plain-js/LICENSE','Fixture license preserved');
  await put('node_modules/plain-js/index.js.map','{"version":3,"mappings":"dependency map"}');
  await put('dist/desktop-local-entry.js.map','{"version":3,"mappings":"own bundle map"}');
  await put('dist/desktop-local-entry.js',`import value from 'plain-js';import native from '../node_modules/native-shim/index.cjs';let denied=false;try{await import('native-shim/private.js')}catch(e){denied=e.code==='ERR_PACKAGE_PATH_NOT_EXPORTED'}process.parentPort.postMessage({esm:value===42,nativeDependency:native===42,exportsDenied:denied});`);
  const receipt=await compactServer(source,target);
  return {root,source,target,receipt};
}

test('keeps every JavaScript/license byte and external native package without a duplicate tree',async()=>{
  const f=await fixture();
  try {
    assert.equal(f.receipt.sourceFiles,14);
    assert.equal(f.receipt.omittedSourceMaps,1);
    const packed=asar.listPackage(path.join(f.target,'runtime.asar')).map(p=>p.replaceAll('\\','/'));
    assert.ok(!packed.some(p=>p.endsWith('node_modules/plain-js/index.js.map')),'dependency source maps stay out of the archive');
    assert.equal(asar.extractFile(path.join(f.target,'runtime.asar'),path.normalize('dist/desktop-local-entry.js.map')).toString(),'{"version":3,"mappings":"own bundle map"}');
    assert.deepEqual(f.receipt.nativeRoots,['node_modules/native-shim']);
    assert.equal(asar.extractFile(path.join(f.target,'runtime.asar'),path.normalize('node_modules/plain-js/LICENSE')).toString(),'Fixture license preserved');
    assert.deepEqual(await readFile(path.join(f.target,'node_modules/native-shim/vendor/native.exe')),Buffer.from([1,2,3]));
    await assert.rejects(access(path.join(f.target,'node_modules/plain-js')));
    assert.equal(await readFile(path.join(f.target,'prisma/schema.prisma'),'utf8'),'// preserved migration schema');
    assert.deepEqual(await verifyCompactServer(f.target),f.receipt);
    await mkdir(path.join(f.target,'dist'));
    await writeFile(path.join(f.target,'dist/desktop-local-entry.js'),'Unexpected legacy duplicate');
    await assert.rejects(verifyCompactServer(f.target),/duplicate or unexpected/);
  }finally{await rm(f.root,{recursive:true,force:true});}
});

test('parallel staging preserves the verified server and both independent development archives',async()=>{
  const f=await fixture();
  try {
    await rename(f.source,path.join(f.root,'local-server'));
    const development={source:path.join(f.root,'development','source'),npm:path.join(f.root,'development','npm')};
    for (const [root,name,contents] of [
      [development.source,'project.js','development fixture'],
      [development.npm,'npm-cli.js','npm fixture'],
    ]) {
      await mkdir(root,{recursive:true});
      await writeFile(path.join(root,name),contents);
    }
    const parallel=await stageCompactResources(f.root,development,path.join(f.root,'parallel'),{parallel:true});
    assert.deepEqual(await verifyCompactServer(parallel.server),f.receipt);
    assert.equal(asar.extractFile(parallel.source,path.normalize('source/project.js')).toString(),'development fixture');
    assert.equal(asar.extractFile(parallel.npm,'npm-cli.js').toString(),'npm fixture');
  } finally { await rm(f.root,{recursive:true,force:true}); }
});

test('real Windows Electron resolves ESM/CJS across native packages and its migration child', {skip:process.platform!=='win32',timeout:40000},async()=>{
  const f=await fixture();
  try {
    const main=path.join(f.root,'main.cjs');
    const preload=path.join(f.target,'compact-resource-preload.cjs');
    await writeFile(main,`const {app,utilityProcess}=require('electron');const {execFile}=require('child_process');app.setPath('userData',${JSON.stringify(path.join(f.root,'profile'))});const timer=setTimeout(()=>app.exit(1),25000);app.whenReady().then(()=>{const child=utilityProcess.fork(${JSON.stringify(path.join(f.target,'compact-server-entry.cjs'))},[],{stdio:'pipe'});child.stderr?.pipe(process.stderr);child.on('message',msg=>{console.log(JSON.stringify(msg));child.kill();execFile(process.execPath,[${JSON.stringify(path.join(f.target,'prisma.config.mjs'))}],{env:{...process.env,ELECTRON_RUN_AS_NODE:'1',NODE_OPTIONS:'--require='+JSON.stringify(${JSON.stringify(preload)})},windowsHide:true},(err,out,stderr)=>{console.log(out);if(stderr)console.error(stderr);clearTimeout(timer);app.exit(err?1:0);});});});`);
    const child=spawn(require('electron'),[main],{windowsHide:true,env:{...process.env,ELECTRON_RUN_AS_NODE:undefined},stdio:['ignore','pipe','pipe']});
    let stdout='',stderr='';child.stdout.on('data',d=>stdout+=d);child.stderr.on('data',d=>stderr+=d);
    const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve)});
    assert.equal(code,0,stderr+'\n'+stdout);
    assert.match(stdout,/"esm":true/);assert.match(stdout,/"nativeDependency":true/);assert.match(stdout,/"exportsDenied":true/);assert.match(stdout,/"migrationCli":true/);
  }finally{await rm(f.root,{recursive:true,force:true});}
});

test('leaves out dependency TypeScript and development tools but keeps what the server runs',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'mycellios-compact-slim-'));
 try{
  const source=path.join(root,'source'),target=path.join(root,'target');
  const files={
   'package.json':'{"name":"fixture"}',
   'dist/desktop-local-entry.js':'export {};',
   'node_modules/lib/index.js':'module.exports=1;',
   'node_modules/lib/index.d.ts':'export {};',
   'node_modules/lib/src/index.ts':'export {};',
   'node_modules/lib/README.md':'Docs some packages read at run time',
   'node_modules/typescript/lib/lib.es2024.d.ts':'interface TypeScriptReadsThis {}',
   'node_modules/@mycellios/core/src/index.ts':'export {};',
   'node_modules/vitest/index.js':'test tool',
   'node_modules/@esbuild/win32-x64/esbuild.exe':Buffer.from([1]),
   'node_modules/better-auth/node_modules/vite/index.js':'nested tool',
  };
  for(const [name,bytes] of Object.entries(files)){await mkdir(path.dirname(path.join(source,name)),{recursive:true});await writeFile(path.join(source,name),bytes);}
  const receipt=await compactServer(source,target);
  const packed=asar.listPackage(path.join(target,'runtime.asar')).map(p=>p.replaceAll('\\','/').replace(/^\//,''));
  for(const kept of ['node_modules/lib/index.js','node_modules/lib/README.md','node_modules/typescript/lib/lib.es2024.d.ts','node_modules/@mycellios/core/src/index.ts'])
   assert.ok(packed.includes(kept),kept);
  for(const left of ['node_modules/lib/index.d.ts','node_modules/lib/src/index.ts','node_modules/vitest/index.js','node_modules/better-auth/node_modules/vite/index.js'])
   assert.ok(!packed.includes(left),left);
  assert.deepEqual(receipt.nativeRoots,[]);
  await assert.rejects(access(path.join(target,'node_modules/@esbuild')));
  assert.equal(receipt.omittedTypeScript,2);
  assert.deepEqual(await verifyCompactServer(target),receipt);
 }finally{await rm(root,{recursive:true,force:true});}
});

test('extensionless Mach-O and ELF engines stay executable outside ASAR with their package metadata',async()=>{
 const root=await mkdtemp(path.join(tmpdir(),'mycellios-unix-compact-'));
 try{
  const source=path.join(root,'source'),target=path.join(root,'target');
  const files={
   'package.json':'{"name":"fixture"}',
   'node_modules/@prisma/engines/package.json':'{"name":"@prisma/engines"}',
   'node_modules/@prisma/engines/schema-engine-darwin-arm64':Buffer.from('cffaedfe01020304','hex'),
   'node_modules/@prisma/engines/LICENSE':'Engine license',
   'node_modules/unix-tool/bin/tool':Buffer.from('7f454c4601020304','hex'),
   'node_modules/plain/LICENSE':'Plain license',
   'node_modules/plain/bin/cli':'#!/usr/bin/env node\nconsole.log("plain JavaScript");',
  };
  for(const [name,bytes] of Object.entries(files)){await mkdir(path.dirname(path.join(source,name)),{recursive:true});await writeFile(path.join(source,name),bytes);}
  const receipt=await compactServer(source,target);
  assert.deepEqual(receipt.nativeRoots,['node_modules/unix-tool','node_modules/@prisma/engines']);
  for(const name of ['node_modules/@prisma/engines/schema-engine-darwin-arm64','node_modules/@prisma/engines/LICENSE','node_modules/@prisma/engines/package.json','node_modules/unix-tool/bin/tool'])
   assert.deepEqual(await readFile(path.join(target,name)),Buffer.from(files[name]));
  assert.equal(asar.extractFile(path.join(target,'runtime.asar'),path.normalize('node_modules/plain/bin/cli')).toString(),files['node_modules/plain/bin/cli']);
  await assert.rejects(access(path.join(target,'node_modules/plain')));
  assert.deepEqual(await verifyCompactServer(target),receipt);
 }finally{await rm(root,{recursive:true,force:true});}
});
