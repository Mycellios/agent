import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { storeVersion } from './version.mjs';
import sharp from 'sharp';

test('monotonic Engine version and bounded store rebuilds', () => {
  assert.equal(storeVersion('0.176.0').code, 276000);
  assert.equal(storeVersion('0.176.0','276001').code, 276001);
  assert.equal(storeVersion('0.175.999').code,275999);
  for (const v of ['0.1', '0.1.0-beta', '0.1000.0', '2000.0.0', '0.01.0']) assert.throws(()=>storeVersion(v));
  for (const code of ['275999','2100000001','abc','276000.5']) assert.throws(()=>storeVersion('0.176.0',code));
});
const read = path => readFileSync(path,'utf8');
for (const [platform,dir] of [['android','android/app/src/main/assets'],['ios','ios/App/App']]) {
  test(platform + ' uses packaged assets with no remote bridge', () => {
    const root = 'out/'+platform+'/'+dir;
    const config = JSON.parse(read(root+'/capacitor.config.json'));
    assert.equal(config.appId,'com.mycellios.store');
    assert.equal(config.server.hostname,platform === 'ios' ? 'shell.mycellios.invalid' : 'localhost');
    assert.equal(config.server.url,undefined);
    assert.equal(config.server.allowNavigation,undefined);
    assert.equal(config.server.cleartext,false);
    assert.equal(config[platform].webContentsDebuggingEnabled,false);
    const files = readdirSync(root+'/public',{recursive:true});
    assert(!files.some(name=>/\.map$|^sw\.js$|release-inputs\.json$|\.env$|\.swift$/.test(name)));
    if(platform==='android'){
      const html = read(root+'/public/agent.html');
      assert.match(html,/\/agent\/assets\/index-/);
      for (const [,file] of html.matchAll(/(?:href|src)="\/agent\/([^"]+)"/g)) assert(files.includes(file),file);
      const manifest = read(root+'/../AndroidManifest.xml');
      assert.match(manifest,/android:allowBackup="false"/);
      assert.match(manifest,/android:usesCleartextTraffic="false"/);
      assert.deepEqual([...manifest.matchAll(/uses-permission android:name="([^"]+)"/g)].map(match=>match[1]),['android.permission.INTERNET']);
    } else {
      assert(files.includes('startup.js') && files.includes('icon.png'));
      assert.match(read(root+'/SceneDelegate.swift'),/WKWebViewConfiguration\(\)/);
    }
  });
}
test('opaque 1024 square iOS icon',async()=>{
  const icon = await sharp('out/ios/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png').metadata();
  assert.deepEqual([icon.width,icon.height,icon.hasAlpha],[1024,1024,false]);
});

test('iOS declares the store before scripts and requires a compatible hosted client',()=>{
  const swift = read('out/ios/ios/App/App/SceneDelegate.swift');
  assert.match(swift,/__mycelliosStore/);
  assert.match(swift,/injectionTime: .atDocumentStart, forMainFrameOnly: true/);
  assert.match(swift,/dataset.storePurchases === 'hidden'/);
  assert.match(swift,/self.fail\(webView, incompatible: true\)/);
});

test('iOS presentation check permits the consent hop and checks Agent again on return', async () => {
  const {runInNewContext} = await import('node:vm');
  const swift = read('out/ios/ios/App/App/SceneDelegate.swift');
  const expression = swift.match(/let canShow = "([^"]+)"/)[1];
  assert.match(swift, /webView\.evaluateJavaScript\(canShow\)/);
  const allowed = (path, storePurchases) => runInNewContext(expression, {
    location: new URL(path, 'https://www.mycellios.com'),
    document: {documentElement: {dataset: {storePurchases}}},
  });
  assert.equal(allowed('/agent/app', 'hidden'), true);
  assert.equal(allowed('/oauth/consent?authorization_id=fixture'), true);
  assert.equal(allowed('/agent/app'), false);
  assert.equal(allowed('/agent/app', 'hidden'), true);
  for (const path of ['/oauth/consent/', '/oauth/consent-extra', '/account', 'https://example.org/oauth/consent', 'http://www.mycellios.com/oauth/consent']) {
    assert.equal(allowed(path), false, path);
  }
});

test('iOS account shortcut opens the profile without a deletion command', () => {
  const source = read('out/ios/ios/App/App/SceneDelegate.swift');
  assert.match(source, /https:\/\/www\.mycellios\.com\/agent\/app\?delete-account=1"/);
  assert.match(source, /shortcutItem\.type == deletionShortcut/);
  assert.match(source, /url\.host == "shell\.mycellios\.invalid"/);
  assert.doesNotMatch(source, /delete-user|request-mycellios-deletion/);
});

test('both shells limit legal links to exact production documents', () => {
  for (const path of ['MainActivity.java', 'out/ios/ios/App/App/SceneDelegate.swift']) {
    const source = read(path);
    for (const page of ['privacy', 'terms']) assert(source.includes(`"https://www.mycellios.com/${page}"`));
    assert.match(source, /hasGesture\(\)|\.linkActivated/);
  }
});
