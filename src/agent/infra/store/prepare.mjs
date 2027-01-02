import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { storeVersion } from './version.mjs';

const [platform, version, build] = process.argv.slice(2);
if (!['android','ios'].includes(platform)) throw Error('Expected android or ios, version and build number');
const { code } = storeVersion(version, build);
const root = import.meta.dirname;
const agent = resolve(root, '../..');
const output = resolve(root, 'out', platform);
const project = resolve(output, platform);
const web = resolve(output, 'www');
const read = file => readFileSync(file, 'utf8');
function patch(file, before, after) {
  const source = read(file);
  const result = source.replace(before, after);
  if (result === source) throw Error('Unexpected Capacitor template: ' + file);
  writeFileSync(file, result);
}
if (existsSync(output)) throw Error('Move the existing generated directory before rebuilding: ' + output);
mkdirSync(web, {recursive:true});
cpSync(resolve(root,'package.json'), resolve(output,'package.json'));
writeFileSync(resolve(output,'capacitor.config.json'), JSON.stringify({
  appId:'com.mycellios.store', appName:'Mycellios', webDir:'www',
  server:{hostname:platform === 'ios' ? 'shell.mycellios.invalid' : 'localhost', androidScheme:'https', iosScheme:'capacitor', cleartext:false},
  android:{allowMixedContent:false, webContentsDebuggingEnabled:false, resolveServiceWorkerRequests:false},
  ios:{webContentsDebuggingEnabled:false}, loggingBehavior:'none'
}, null, 2));
const brand = resolve(agent,'apps/mobile/assets/icon.png');
if (platform === 'android') {
  // Never reuse an ordinary web build with a service worker and web update prompts.
  execFileSync(process.execPath, [resolve(agent,'scripts/build-web-release.mjs')], {
    cwd:resolve(agent,'apps/web'), stdio:'inherit',
    env:{...process.env, APP_BASE_PATH:'/agent/', VITE_STORE_PACKAGE:'android'}
  });
  const dist = resolve(agent,'apps/web/dist');
  if (!read(resolve(dist,'index.html')).includes('/agent/assets/')) throw Error('Build Agent with APP_BASE_PATH=/agent/');
  cpSync(dist, web, {recursive:true, filter: path => !/(\.map|\/sw\.js|\/release-inputs\.json)$/.test(path)});
  cpSync(resolve(web,'index.html'),resolve(web,'agent.html'));
  writeFileSync(resolve(web,'index.html'), '<!doctype html><title>Mycellios</title>');
} else {
  for (const file of readdirSync(resolve(root,'ios-source'))) {
    if (/\.(html|css|js)$/.test(file)) cpSync(resolve(root,'ios-source',file), resolve(web,file));
  }
  await sharp(brand).resize(228).toFile(resolve(web,'icon.png'));
}
execFileSync(process.execPath,[resolve(root,'node_modules/@capacitor/cli/bin/capacitor'),'add',platform],
  {cwd:output,stdio:'inherit',env:{...process.env,CAPACITOR_TELEMETRY_DISABLED:'1'}});
if (platform === 'android') {
  patch(resolve(project,'build.gradle'), 'allprojects {', `allprojects {
    for (id in ['com.android.application', 'com.android.library']) {
        pluginManager.withPlugin(id) {
            androidComponents.finalizeDsl { it.buildToolsVersion = "36.0.0" }
        }
    }`);
  const main = resolve(project,'app/src/main');
  const res = resolve(main,'res');
  const gradle = resolve(project,'app/build.gradle');
  patch(gradle,'minifyEnabled false','minifyEnabled true');
  patch(gradle,'versionCode 1','versionCode '+code);
  patch(gradle,'versionName "1.0"','versionName "'+version+'"');
  patch(gradle,/try \{\s+def servicesJSON[\s\S]*$/, '');
  const wrapper = resolve(project,'gradle/wrapper/gradle-wrapper.properties');
  patch(wrapper,'gradle-8.14.3-all.zip','gradle-8.14.3-bin.zip\ndistributionSha256Sum=bd71102213493060956ec229d946beee57158dbd89d0e62b91bca0fa2c5f3531');
  patch(wrapper,'networkTimeout=10000','networkTimeout=60000');
  const manifest = resolve(main,'AndroidManifest.xml');
  patch(manifest,'android:allowBackup="true"','android:allowBackup="false" android:usesCleartextTraffic="false"');
  patch(manifest,/<provider[\s\S]*?<\/provider>/,'');
  cpSync(resolve(root,'MainActivity.java'),resolve(main,'java/com/mycellios/store/MainActivity.java'));
  cpSync(resolve(agent,'apps/android/app/src/main/java/com/mycellios/android/NavigationPolicy.java'),
    resolve(main,'java/com/mycellios/android/NavigationPolicy.java'));
  patch(resolve(res,'values/ic_launcher_background.xml'),'#FFFFFF','#142019');
  for (const [density, size] of Object.entries({mdpi:48,hdpi:72,xhdpi:96,xxhdpi:144,xxxhdpi:192})) {
    const dir = resolve(res,'mipmap-'+density);
    for (const suffix of ['', '_round', '_foreground']) {
      const foreground = suffix === '_foreground';
      const side = foreground ? size * 2.25 : size;
      const pad = foreground ? Math.round(side * 0.14) : 0;
      await sharp(brand).resize(side-2*pad).extend({top:pad,left:pad,bottom:pad,right:pad,background:'#142019'})
        .toFile(resolve(dir,'ic_launcher'+suffix+'.png'));
    }
  }
  for (const dir of readdirSync(res)) {
    const target = resolve(res,dir,'splash.png');
    if (existsSync(target)) await sharp(brand).resize(256).extend({top:512,bottom:512,left:512,right:512,background:'#142019'}).toFile(target);
  }
} else {
  const app = resolve(project,'App/App');
  cpSync(resolve(root,'ios-source/SceneDelegate.swift'),resolve(app,'SceneDelegate.swift'));
  // The system attachment picker can offer camera capture independently of WebRTC.
  patch(resolve(app,'Info.plist'),'<key>CFBundleIdentifier</key>',`<key>NSCameraUsageDescription</key>
    <string>Take a photo or video when you choose to attach it to a chat.</string>
    <key>NSMicrophoneUsageDescription</key>
    <string>Record sound when you choose to attach a video to a chat.</string>
    <key>CFBundleIdentifier</key>`);
  const pbx = resolve(project,'App/App.xcodeproj/project.pbxproj');
  patch(pbx,/MARKETING_VERSION = 1\.0;/g,'MARKETING_VERSION = '+version+';');
  patch(pbx,/CURRENT_PROJECT_VERSION = 1;/g,'CURRENT_PROJECT_VERSION = '+code+';');
  const assets = resolve(app,'Assets.xcassets');
  await sharp(brand).removeAlpha().toFile(resolve(assets,'AppIcon.appiconset/AppIcon-512@2x.png'));
  for (const name of readdirSync(resolve(assets,'Splash.imageset')).filter(name=>name.endsWith('.png'))) {
    await sharp(brand).resize(352).extend({top:1190,bottom:1190,left:1190,right:1190,background:'#142019'})
      .toFile(resolve(assets,'Splash.imageset',name));
  }
}
