import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile} from 'node:fs/promises';
import {installBoundedMacSigningWalk} from './macos-sign-walk.mjs';
import {prepareMacInstaller} from './macos-installer.mjs';
import {stageDevelopmentResources} from './development-resources.mjs';
import {stageCompactResources,verifyCompactServer} from './compact-resources.mjs';
import {writeStandaloneInstallerConfig} from './standalone-installer-config.mjs';
if(process.platform!=='darwin')throw Error('Build and qualify the macOS installer on macOS.');
await installBoundedMacSigningWalk();
const {Arch,build,Platform}=await import('electron-builder');
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const argument=name=>{const i=process.argv.indexOf(name);return i<0?undefined:process.argv[i+1];};
const runtimePkg=argument('--runtime'),runtimeSha256=argument('--sha256'),arch=argument('--arch')??process.arch;
if(!['arm64','x64'].includes(arch)||arch!==process.arch)throw Error('Mac qualification requires its native architecture');
if(arch==='arm64'&&(!runtimePkg||!runtimeSha256))throw Error('Use --runtime <verified Apple Silicon PKG> --sha256 <pinned hash>');
const version=JSON.parse(await readFile(path.join(root,'package.json'),'utf8')).version;
const output=argument('--out')??path.join(root,'release');
console.time('Snapshot Desktop development source');
const development=await stageDevelopmentResources(root);
console.timeEnd('Snapshot Desktop development source');
console.time('Prepare and verify compact Desktop resources');
const compact=await stageCompactResources(root,development,output,{parallel:true});
console.timeEnd('Prepare and verify compact Desktop resources');
const config=await prepareMacInstaller({separateRuntime:!process.argv.includes('--bundle-runtime'),desktopRoot:root,runtimePkg,runtimeSha256,arch,output,version,development,compact,dmgOnly:process.argv.includes('--dmg-only')});
const configFile=await writeStandaloneInstallerConfig(root,config,output,'macos-installer-config.json');
// Hosted Intel runners sometimes keep dmgbuild's scratch image busy for a moment
// (`hdiutil: couldn't eject ... Resource busy`). Rebuild only for that error.
const DMG_DETACH_BUSY=/Unable to detach device cleanly|couldn't eject .*Resource busy/;
const targets=config.mac.target.map(({target})=>target);
console.time('Build and sign macOS installer');
for(let attempt=1;;attempt++){
 try{await build({targets:Platform.MAC.createTarget(targets,arch==='arm64'?Arch.arm64:Arch.x64),projectDir:root,config:configFile,publish:'never'});break;}
 catch(error){
  if(attempt>=3||!DMG_DETACH_BUSY.test(String(error?.message??error)))throw error;
  console.warn(`DMG scratch volume was busy; rebuilding (attempt ${attempt+1} of 3)`);
  await new Promise(resolve=>setTimeout(resolve,15000*attempt));
 }
}
console.timeEnd('Build and sign macOS installer');
await verifyCompactServer(path.join(output,arch==='arm64'?'mac-arm64':'mac','Mycellios Desktop.app/Contents/Resources/local-server'));
