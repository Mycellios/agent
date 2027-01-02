import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { resolve, sep } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';

const source = readFileSync('MainActivity.java','utf8');
const policy = [...source.split('headers.put("Content-Security-Policy",')[1].split(');')[0].matchAll(/"([^"]+)"/g)].map(match=>match[1]).join('');
assert(policy.startsWith('default-src'));
const browser = await chromium.launch();
try {
  for(const platform of ['android','ios']) {
    for(const [width,height,locale] of [[390,844,'es-ES'],[1280,800,'en-US']]) {
      const page = await browser.newPage({viewport:{width,height},locale,hasTouch:true,serviceWorkers:'block'});
      const android = platform==='android';
      const base = android ? 'https://www.mycellios.com/agent/' : 'https://shell.mycellios.invalid/';
      const root = resolve(android ? 'out/android/android/app/src/main/assets/public' : 'out/ios/ios/App/App/public');
      const errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      await page.route('**/*',route=>{
        const url = route.request().url();
        if(!url.startsWith(base)) return route.abort('internetdisconnected');
        const relative = new URL(url).pathname.slice(new URL(base).pathname.length);
        const file = resolve(root,android && relative==='app' ? 'agent.html' : relative||'index.html');
        if(!file.startsWith(root+sep)||!existsSync(file))return route.abort('internetdisconnected');
        return route.fulfill({path:file,headers:android?{'Content-Security-Policy':policy}:{}});
      });
      await page.goto(base+(android?'app':''),{waitUntil:'domcontentloaded'});
      const retry = page.getByRole('button').first();
      await retry.waitFor({timeout:20000});
      assert(await retry.isEnabled());
      const elapsed = await page.evaluate(()=>Math.round(performance.now()));
      console.log(platform,width,elapsed,'ms to retry in Chromium',await page.locator('body').innerText());
      if(process.env.STORE_SCREENSHOTS) await page.screenshot({path:resolve(process.env.STORE_SCREENSHOTS,platform+width+'.png')});
      await retry.focus();
      await page.keyboard.press('Enter');
      await retry.tap();
      assert.deepEqual(errors,[]);
      await page.close();
    }
  }
} finally { await browser.close(); }
