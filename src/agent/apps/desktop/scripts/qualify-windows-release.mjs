import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {_electron} from '@playwright/test';
import {assertReleaseIdentity,writeWindowsRelease,hashes} from './desktop-release.mjs';

export function qualificationEnvironment(profile) {
  return {...process.env,RAKAZO_PERFORMANCE_USER_DATA:profile,RAKAZO_WEB_URL:'https://www.mycellios.com/agent/',RAKAZO_DISABLE_AUTO_UPDATE:'1'};
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  await qualifyWindowsRelease();
}

async function qualifyWindowsRelease() {
const directory=path.resolve(process.argv[2]??'');
if(process.platform!=='win32'||!process.argv[2])throw Error('Run on Windows: node scripts/qualify-windows-release.mjs <package-directory>');
const identity=JSON.parse(await fs.readFile(path.join(directory,'desktop-build.json'),'utf8'));
assertReleaseIdentity(identity,identity.version);
const packaged=JSON.parse(await fs.readFile(path.join(directory,'win-unpacked/resources/desktop-build.json'),'utf8'));
assert.deepEqual(packaged,identity);
const installer=await hashes(path.join(directory,`Mycellios-Desktop-${identity.version}-windows-x64-pilot.exe`));
const expedited=process.env.GITHUB_ACTIONS==='true' && process.env.GITHUB_EVENT_NAME==='workflow_dispatch' && process.env.DESKTOP_EXPEDITED_RELEASE==='1';
const installation=expedited ? {passed:false,status:'not-run',reason:'operator-expedited-release',version:identity.version,revision:identity.revision,installerSha256:installer.sha256,measurements:[],scope:'not-measured'} : JSON.parse(await fs.readFile(path.join(directory,'installer-qualification.json'),'utf8'));
if(expedited)await fs.writeFile(path.join(directory,'installer-qualification.json'),JSON.stringify(installation,null,2));
else assert.equal(installation.passed,true);
assert.equal(installation.revision,identity.revision);
assert.equal(installation.installerSha256,installer.sha256);
const profile=await fs.mkdtemp(path.join(os.tmpdir(),'mycellios-release-qualification-'));
let app;
try{
 app=await _electron.launch({executablePath:path.join(directory,'win-unpacked/Mycellios Desktop.exe'),args:['--background'],
   env:qualificationEnvironment(profile),timeout:120_000});
 assert.equal(await app.evaluate(({app})=>app.getVersion()),identity.version);
 await app.firstWindow({timeout:120_000});
 let page;
 const deadline=Date.now()+120_000;
 while(Date.now()<deadline){
  page=app.windows().find(p=>p.url().startsWith('https://www.mycellios.com/agent/'));
  if(page&&await page.locator('body').innerText().then(t=>/Sign in|Iniciar sesi.n|Continue with Mycellios|Continuar con Mycellios|Choose your language|Elige tu idioma/.test(t)).catch(()=>false))break;
  await new Promise(resolve=>setTimeout(resolve,250));
 }
 assert.ok(page,'No first-party application window');
 assert.match(await page.locator('body').innerText(),/Sign in|Iniciar sesi.n|Continue with Mycellios|Continuar con Mycellios|Choose your language|Elige tu idioma/);
 const bridge=await page.evaluate(()=>{
  const native = window.mycelliosDesktop ?? window.rakazoDesktop;
  return {platform:native?.platform,apps:typeof native?.appsStudio?.request,prepare:typeof native?.update?.onPrepare};
 });
 assert.deepEqual(bridge,{platform:'win32',apps:'function',prepare:'function'});
 const denial=await page.evaluate(async()=>{try{await (window.mycelliosDesktop ?? window.rakazoDesktop).appsStudio.request({action:'list'});return '';}catch(e){return String(e);}});
 assert.match(denial,/Apps necesita el acceso ya autorizado/);
 const smoke={passed:true,version:identity.version,revision:identity.revision,isolatedProfile:true,bridge,installerSha256:installer.sha256,installation,expedited,
   accountLoginSubmitted:false,realVideoGeneration:false};
 await fs.writeFile(path.join(directory,'packaged-smoke.json'),JSON.stringify(smoke,null,2));
 await writeWindowsRelease(directory,identity,smoke);
 console.log(JSON.stringify(smoke));
}finally{await app?.close();}
}
