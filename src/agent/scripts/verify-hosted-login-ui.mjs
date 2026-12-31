import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import http from 'node:http';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from '@playwright/test';

const agent=fileURLToPath(new URL('../',import.meta.url));
const output=path.resolve(process.argv[2] || 'hosted-login-proof');
const bundle=path.join(output,'bundle');
await mkdir(output,{recursive:true});
execFileSync(process.execPath,[path.join(agent,'apps/web/src/hosted-login/build.cjs')],{
  cwd:agent,stdio:'inherit',env:{...process.env,LOGIN_OUT_DIR:bundle,FIRST_PARTY_CLIENTS_PATH:'/oauth/consent-assets/clients-0000000000000000.json'},
});
const build=JSON.parse(await readFile(path.join(bundle,'build.json'),'utf8'));
const mime={'.js':'application/javascript','.css':'text/css','.woff2':'font/woff2'};
let emailCodeEnabled=false;
const server=http.createServer(async(req,res)=>{
  if(!['GET','HEAD'].includes(req.method)){res.writeHead(405);return res.end();}
  const url=new URL(req.url,'http://127.0.0.1');
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if(url.pathname==='/auth/v1/settings'){
    res.setHeader('Content-Type','application/json');
    return res.end(JSON.stringify({passkeys_enabled:true}));
  }
  if(url.pathname==='/public/v1/auth-config'){
    res.setHeader('Content-Type','application/json');
    return res.end(JSON.stringify({
      enabled:true,
      providers:{email:true,google:emailCodeEnabled,twitter:emailCodeEnabled},
      ...(emailCodeEnabled ? {emailCodeEnabled:true,turnstileSiteKey:'fixture-site-key',url:'http://localhost:'+server.address().port,anonKey:'fixture-key'} : {}),
    }));
  }
  if(url.pathname==='/oauth/consent-assets/clients-0000000000000000.json'){
    res.setHeader('Content-Type','application/json');return res.end('[]');
  }
  if(url.pathname==='/favicon.ico'){res.writeHead(204);return res.end();}
  if(url.pathname==='/oauth/consent'){
    res.setHeader('Content-Type','text/html');
    return res.end('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mycellios synthetic login proof</title><link rel="stylesheet" href="/oauth/consent-assets/'+build.files.find(f=>f.endsWith('.css'))+'"><div id="root"></div><script type="module" src="/oauth/consent-assets/'+build.files.find(f=>f.endsWith('.js'))+'"></script></html>');
  }
  const name=path.basename(url.pathname);
  if(url.pathname==='/oauth/consent-assets/'+name && build.files.includes(name)){
    res.setHeader('Content-Type',mime[path.extname(name)]||'application/octet-stream');
    return res.end(await readFile(path.join(bundle,name)));
  }
  res.writeHead(404);res.end();
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
// Let the finite entrance and state transitions finish, so every image shows the resting layout.
const settled=target=>target.evaluate(()=>Promise.allSettled(document.getAnimations()
  .filter(item=>Number.isFinite(item.effect?.getComputedTiming().endTime)).map(item=>item.finished)).then(()=>undefined));
// Continuous animations only: the finite entrance and transitions are left out.
const motionStates=(target,selector)=>target.locator(selector).evaluateAll(nodes=>nodes.flatMap(node=>node.getAnimations())
  .filter(item=>item instanceof CSSAnimation&&item.effect.getComputedTiming().iterations===Infinity).map(item=>item.playState));
const assertMotion=async(target,{blinking=true,glancing=true}={})=>{
  assert.deepEqual(await motionStates(target,'.login-mico-body'),Array(3).fill('running'));
  assert.deepEqual(await motionStates(target,'.login-mico-eye'),Array(blinking?6:0).fill('running'));
  assert.deepEqual(await motionStates(target,'.login-mico-gaze'),Array(glancing?3:0).fill('running'));
  assert.equal(await target.locator('.login-scene').getAttribute('aria-hidden'),'true');
  assert.equal(await target.locator('.login-motion, .login-scene :is(button, a, input, [role="button"], [tabindex])').count(),0);
};
// Samples both glances of the cycle and restores the clocks, so the check needs no waiting.
const assertGlances=async target=>{
  const gaze=await target.locator('.login-mico-gaze').evaluateAll(nodes=>{
    const looks=nodes.map(node=>node.getAnimations().find(item=>item.animationName==='login-mico-glance'));
    const times=looks.map(item=>item.currentTime);
    const at=progress=>looks.map((item,index)=>{
      const {delay,duration}=item.effect.getTiming();
      item.currentTime=delay+duration*progress;
      return Number.parseFloat(getComputedStyle(nodes[index]).translate);
    });
    const first=at(0.15),second=at(0.59);
    looks.forEach((item,index)=>{item.currentTime=times[index];});
    return {first,second,colors:nodes.map(node=>getComputedStyle(node).fill)};
  });
  assert.deepEqual(gaze.colors,Array(3).fill('rgb(13, 15, 13)'));
  // Mushroom and sprout look one way while the node looks back; then all three swap sides.
  assert.deepEqual(gaze.first.map(Math.sign),[1,1,-1]);
  assert.deepEqual(gaze.second.map(Math.sign),[-1,-1,1]);
  assert.ok([...gaze.first,...gaze.second].every(offset=>Math.abs(offset)<2));
};
// The illustration never covers the wordmark, the copy or the actions, and nothing leaves the page.
const assertMethodsLayout=async target=>{
  await settled(target);
  const layout=await target.evaluate(()=>{
    const box=selector=>{const {left,top,right,bottom}=document.querySelector(selector).getBoundingClientRect();return {left,top,right,bottom};};
    return {scene:box('.login-scene'),heading:box('.oauth-consent h1'),methods:box('.login-methods'),brand:box('.login-brand > span:last-child'),
      micos:[...document.querySelectorAll('.login-mico image')].map(node=>{const {left,top,right,bottom}=node.getBoundingClientRect();return {left,top,right,bottom};}),
      overflow:document.documentElement.scrollWidth>innerWidth,width:innerWidth};
  });
  const apart=(a,b)=>a.right<=b.left||b.right<=a.left||a.bottom<=b.top||b.bottom<=a.top;
  assert.equal(layout.overflow,false);
  assert.ok(apart(layout.scene,layout.heading)&&apart(layout.scene,layout.methods));
  assert.ok(layout.methods.left>=0&&layout.methods.right<=layout.width);
  for(const mico of layout.micos){
    assert.ok(mico.left>=layout.scene.left&&mico.right<=layout.scene.right);
    // The crops keep a transparent margin of about 10% above each silhouette.
    assert.ok(apart({...mico,top:mico.top+(mico.bottom-mico.top)*0.1},layout.brand));
  }
};
let browser;
try {
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage();
  const errors=[],external=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{if(/^https?:/.test(request.url())&&!request.url().startsWith('http://localhost:'))external.push(request.url());});
  await page.goto('http://localhost:'+server.address().port+'/oauth/consent?authorization_id=fixture-authorization-12345');
  await page.getByRole('heading',{name:'Sign in',exact:true}).waitFor();
  await page.evaluate(()=>document.fonts.ready);
  for(const [name,width,height] of [['desktop',1280,720],['reference-620',620,540],['mobile',390,844]]){
    await page.setViewportSize({width,height});
    const geometry=await page.locator('.oauth-consent > section').boundingBox();
    assert.ok(geometry&&geometry.x>=20&&geometry.x+geometry.width<=width-20);
    assert.ok(geometry.y>=0&&geometry.y+geometry.height<=height);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight));
    await settled(page);
    await page.screenshot({path:path.join(output,name+'.png')});
  }
  await page.getByRole('button',{name:'Create account',exact:true}).click();
  await page.getByRole('heading',{name:'Create your account',exact:true}).waitFor();
  assert.equal(new URL(page.url()).searchParams.get('authorization_id'),'fixture-authorization-12345');
  assert.equal(await page.getByLabel('Password',{exact:true}).getAttribute('autocomplete'),'new-password');
  await settled(page);
  await page.screenshot({path:path.join(output,'registration-mobile.png')});
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.getByLabel('Email address',{exact:true}).focus();
  await page.keyboard.press('Tab');
  assert.ok(await page.getByLabel('Password',{exact:true}).evaluate(node=>node===document.activeElement));
  await assertMotion(page,{blinking:false,glancing:false});
  emailCodeEnabled=true;
  await page.addInitScript(() => {
    window.turnstile = {
      render: (_element, options) => {
        queueMicrotask(() => options.callback("fixture-token"));
        return "fixture-widget";
      },
      remove: () => {},
    };
  });
  let sent, verified;
  let acceptCode=false, sentCount=0, verifyCount=0;
  await page.route('**/auth/v1/otp',route=>{
    sentCount++;
    sent=route.request().postDataJSON();
    return route.fulfill({json:{}});
  });
  await page.route('**/auth/v1/verify',route=>{
    verifyCount++;
    verified=route.request().postDataJSON();
    if(acceptCode) return route.fulfill({json:{
      access_token:'fixture-access',refresh_token:'fixture-refresh',user:{id:'fixture-user',email:verified.email},
    }});
    return route.fulfill({status:403,json:{error_code:'otp_expired'}});
  });
  await page.evaluate(()=>localStorage.setItem("mycellios.uiLocale","es"));
  await page.reload();
  const methods=page.locator('.login-method');
  await methods.first().waitFor();
  assert.equal(await methods.count(),3);
  assert.ok(await methods.first().isEnabled());
  for(const width of [1280,390]){
    await page.setViewportSize({width,height:width===390?844:720});
    assert.equal(await page.locator('.login-mico:visible').count(),3);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await assertMethodsLayout(page);
    await page.screenshot({path:path.join(output,'methods-'+width+'.png')});
  }
  for(const [name,width,height,colorScheme] of [['wide',1920,1080,'light'],['narrow',800,600,'light'],['tablet',768,1024,'light'],['small',320,568,'light'],['phone',375,667,'light'],['dark-1280',1280,720,'dark'],['dark-390',390,844,'dark']]){
    await page.emulateMedia({colorScheme});
    await page.setViewportSize({width,height});
    await assertMethodsLayout(page);
    await page.screenshot({path:path.join(output,'methods-'+name+'.png')});
  }
  await page.emulateMedia({colorScheme:'light'});
  // The Micos always move, without any control, unless reduced motion is requested.
  await assertMotion(page);
  await assertGlances(page);
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.deepEqual(await motionStates(page,'.login-mico-body, .login-mico-eye, .login-mico-gaze'),[]);
  await page.emulateMedia({reducedMotion:'no-preference'});
  // "Create account" in the app opens the same page worded for a new visitor.
  await page.evaluate(()=>sessionStorage.setItem('mycellios.auth.signup',String(Date.now())));
  await page.reload();
  await page.getByRole('heading',{name:'Crea tu cuenta',exact:true}).waitFor();
  assert.equal(await methods.count(),2);
  assert.equal((await methods.first().textContent()).trim(),'Continuar con correo');
  for(const [name,width,height,colorScheme] of [['1280',1280,720,'light'],['390',390,844,'light'],['small',320,568,'light'],['dark-390',390,844,'dark'],['dark-1280',1280,720,'dark']]){
    await page.emulateMedia({colorScheme});
    await page.setViewportSize({width,height});
    await assertMethodsLayout(page);
    await page.screenshot({path:path.join(output,'signup-'+name+'.png')});
  }
  await page.emulateMedia({colorScheme:'light'});
  await page.getByRole('button',{name:'Entra',exact:true}).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('heading',{name:'Entra en Mycellios',exact:true}).waitFor();
  assert.equal(await methods.count(),3);
  assert.equal(await page.evaluate(()=>sessionStorage.getItem('mycellios.auth.signup')),null);
  assert.ok(await methods.first().evaluate(node=>node===document.activeElement));
  await page.setViewportSize({width:390,height:844});
  await page.route('**/auth/v1/settings',route=>route.fulfill({json:{}}));
  await page.reload();
  await methods.first().waitFor();
  assert.ok(await methods.first().isDisabled());
  await settled(page);
  await page.screenshot({path:path.join(output,'methods-unavailable.png')});
  await page.unroute('**/auth/v1/settings');
  await page.evaluate(()=>localStorage.removeItem("mycellios.uiLocale"));
  await page.reload();
  await page.context().addInitScript(()=>{
    window.turnstile={render:(_,opt)=>{queueMicrotask(()=>opt.callback('helper-token'));return 'fixture'},remove:()=>{}};
  });
  const opened=page.context().waitForEvent('page');
  await methods.last().click();
  const helper=await opened;
  await helper.getByRole('button',{name:'Send code'}).waitFor();
  assert.equal(new URL(helper.url()).search,'?request_code=1');
  assert.equal(await helper.evaluate(()=>window.opener),null);
  let helperSends=0;
  await helper.route('**/auth/v1/otp',route=>{
    helperSends++;
    assert.equal(route.request().postDataJSON().gotrue_meta_security.captcha_token,'helper-token');
    return route.fulfill({json:{}});
  });
  await helper.getByLabel('Email address',{exact:true}).fill('fixture@example.test');
  await helper.getByRole('button',{name:'Send code'}).click();
  await helper.getByRole('heading',{name:'Code sent'}).waitFor();
  assert.equal(helperSends,1);
  assert.equal(await helper.locator('[name=code]').count(),0);
  await helper.close();
  await page.getByLabel('Email address',{exact:true}).fill('fixture@example.test');
  await page.getByRole('button',{name:'Enter code'}).click();
  await page.getByLabel('Six-digit code',{exact:true}).waitFor();
  assert.equal(sentCount,0);
  await page.getByRole('button',{name:'Change email'}).click();
  await page.getByRole('button',{name:'Back',exact:true}).click();
  await methods.nth(1).click();
  await page.getByRole('heading',{name:'Continue with email',exact:true}).waitFor();
  await page.getByLabel('Email address',{exact:true}).focus();
  await settled(page);
  await assertMotion(page,{glancing:false});
  assert.notEqual(await page.locator('.login-mico-mushroom .login-mico-gaze').evaluate(node=>getComputedStyle(node).transform),'none');
  assert.equal(await page.getByLabel('Password',{exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:/password|create account|google|continue with x/i}).count(),0);
  assert.equal(await page.getByLabel('Email address',{exact:true}).getAttribute('autocomplete'),'username');
  await page.emulateMedia({reducedMotion:'reduce'});
  for (const [width,height,visible] of [[1280,720,3],[390,844,1]]) {
    await page.setViewportSize({width,height});
    assert.equal(await page.locator('.login-mico:visible').count(),visible);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await settled(page);
    await page.screenshot({path:path.join(output,'email-'+width+'.png')});
  }
  await page.getByLabel('Email address',{exact:true}).fill('fixture@example.test');
  await page.getByRole('button',{name:'Send code',exact:true}).click();
  const field=page.getByLabel('Six-digit code',{exact:true});
  await field.waitFor();
  assert.equal(await field.count(),1);
  assert.equal(await field.getAttribute('autocomplete'),'one-time-code');
  assert.ok(await field.evaluate(node=>node===document.activeElement));
  assert.deepEqual(await motionStates(page,'.login-mico-body, .login-mico-eye, .login-mico-gaze'),[]);
  await page.emulateMedia({reducedMotion:'no-preference'});
  await assertMotion(page,{blinking:false,glancing:false});
  await page.emulateMedia({reducedMotion:'reduce'});
  assert.deepEqual(sent,{email:'fixture@example.test',create_user:true,gotrue_meta_security:{captcha_token:'fixture-token'}});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await settled(page);
  await page.screenshot({path:path.join(output,'email-code-mobile.png')});
  assert.equal(await page.locator('.login-captcha').count(),0);
  assert.ok(await page.getByRole('button',{name:/Resend in/}).isDisabled());
  await field.fill('12345');
  assert.equal(verifyCount,0);
  await field.fill('123 456');
  await page.getByRole('alert').filter({hasText:'invalid or expired'}).waitFor();
  assert.ok(await field.evaluate(node=>node===document.activeElement && node.selectionStart===0 && node.selectionEnd===6));
  assert.deepEqual(verified,{email:'fixture@example.test',token:'123456',type:'email'});
  assert.equal(await page.getByRole('button',{name:/password|create account|google|continue with x/i}).count(),0);
  await page.getByRole('button',{name:'Change email',exact:true}).click();
  assert.equal(await page.getByLabel('Email address',{exact:true}).inputValue(),'fixture@example.test');
  assert.equal(new URL(page.url()).searchParams.get('authorization_id'),'fixture-authorization-12345');

  acceptCode=true;
  const authorizations=[];
  await page.route('**/auth/v1/oauth/authorizations/fixture-authorization-12345',route=>{
    authorizations.push(route.request().headers().authorization);
    if(authorizations.length===1) return route.fulfill({status:503,json:{}});
    return route.fulfill({json:{
      authorization_id:'fixture-authorization-12345',redirect_uri:'https://client.example.test/callback',
      client:{id:'fixture-client',name:'Fixture client'},scope:'openid email',
    }});
  });
  await page.getByRole('button',{name:'Send code',exact:true}).click();
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{
    protocol:'ctap2',transport:'internal',hasResidentKey:true,hasUserVerification:true,
    isUserVerified:true,automaticPresenceSimulation:true,
  }});
  const registrations=[];
  await page.route('**/auth/v1/passkeys/registration/*',route=>{
    const req=route.request();
    const step=new URL(req.url()).pathname.split('/').pop();
    registrations.push(step);
    assert.equal(req.headers().authorization,'Bearer fixture-access');
    assert.equal(req.method(),'POST');
    if(step==='options') return route.fulfill({json:{
      challenge_id:'fixture-registration',options:{
        challenge:Buffer.from('fixture registration challenge 01').toString('base64url'),
        rp:{id:'localhost',name:'Mycellios'},user:{id:'dXNlcg',name:'fixture@example.test',displayName:'Fixture'},
        pubKeyCredParams:[{type:'public-key',alg:-7}],
        authenticatorSelection:{residentKey:'required',userVerification:'required'},
      },
    }});
    const data=req.postDataJSON();
    assert.equal(data.challenge_id,'fixture-registration');
    assert.ok(data.credential.response.attestationObject);
    return route.fulfill({json:{id:'fixture-passkey'}});
  });
  await field.fill('123456');
  const create=page.getByRole('button',{name:'Create passkey',exact:true});
  await create.waitFor();
  assert.deepEqual(registrations,[]);
  assert.deepEqual(authorizations,[]);
  for(const width of [1280,390]){
    await page.setViewportSize({width,height:width===390?844:720});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await settled(page);
    await page.screenshot({path:path.join(output,'register-'+width+'.png')});
  }
  await create.click();
  await page.getByRole('alert').filter({hasText:'Your code was accepted'}).waitFor();
  assert.deepEqual(registrations,['options','verify']);
  await cdp.detach();
  await page.getByRole('alert').filter({hasText:'Your code was accepted'}).waitFor();
  const retry=page.getByRole('button',{name:'Retry without another code',exact:true});
  const restart=page.getByRole('link',{name:'Sign in again',exact:true});
  assert.equal(await restart.getAttribute('href'),'/agent/sign-in');
  await settled(page);
  await page.screenshot({path:path.join(output,'email-code-recovery-mobile.png'),animations:'disabled'});
  await retry.focus();
  await page.keyboard.press('Tab');
  assert.ok(await restart.evaluate(node=>node===document.activeElement));
  await retry.click();
  await page.getByRole('heading',{name:'Authorize access',exact:true}).waitFor();
  assert.deepEqual(authorizations,['Bearer fixture-access','Bearer fixture-access']);
  assert.deepEqual([sentCount,verifyCount],[2,2]);
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);

  const desktop = await browser.newPage({viewport:{width:900,height:760}});
  let desktopAuthRequests = 0;
  await desktop.route(/\/auth\/v1\/(?:otp|verify|token)(?:\?|$)/, route => {
    desktopAuthRequests++;
    return route.abort();
  });
  await desktop.route('https://challenges.cloudflare.com/**', route => route.abort());
  await desktop.addInitScript(() => {
    let prepare;
    let state = { phase: 'idle', currentVersion: '0.38.0', availableVersion: null, percent: null, message: null, checkedAt: null };
    window.turnstile = {
      render: (_element, options) => {
        queueMicrotask(() => options['error-callback']('600010'));
        return 'fixture-widget';
      },
      remove: () => {},
    };
    window.mycelliosDesktop = { update: {
      state: async () => state,
      check: async () => state = { ...state, phase: 'available', availableVersion: '0.61.0' },
      download: async () => state = { ...state, phase: 'ready', percent: 100 },
      onPrepare: listener => { prepare = listener; return () => { prepare = undefined; }; },
      install: async () => {
        window.updateRestartAcknowledged = await prepare?.() === true;
        state = { ...state, installPending: window.updateRestartAcknowledged };
        return state;
      },
    } };
  });
  await desktop.goto('http://localhost:'+server.address().port+'/oauth/consent?authorization_id=fixture-authorization-12345');
  await desktop.getByRole('button',{name:'Continue with email'}).click();
  await desktop.getByLabel('Email address',{exact:true}).fill('fixture@example.test');
  assert.equal(await desktop.locator('.login-captcha').count(),0);
  await desktop.getByRole('button',{name:'Send code',exact:true}).click();
  await desktop.getByRole('alert').filter({hasText:'The security check couldn’t be completed.'}).waitFor();
  await desktop.getByText('You can update Mycellios without signing in.',{exact:true}).waitFor();
  assert.equal(await desktop.getByRole('button',{name:'Send code',exact:true}).isEnabled(),false);
  await desktop.getByRole('button',{name:'Retry',exact:true}).click();
  await desktop.getByRole('alert').filter({hasText:'The security check couldn’t be completed.'}).waitFor();
  assert.equal(await desktop.getByLabel('Email address',{exact:true}).inputValue(),'fixture@example.test');
  await desktop.getByRole('button',{name:'Check for Desktop updates',exact:true}).click();
  await desktop.getByRole('button',{name:'Download update',exact:true}).click();
  await desktop.getByRole('button',{name:'Restart to update',exact:true}).click();
  await desktop.getByRole('status').filter({hasText:'Waiting to restart'}).waitFor();
  assert.equal(await desktop.evaluate(() => window.updateRestartAcknowledged),true);
  assert.equal(desktopAuthRequests,0);
  await settled(desktop);
  await desktop.screenshot({path:path.join(output,'desktop-update-before-sign-in.png'),animations:'disabled'});
  await writeFile(path.join(output,'receipt.json'),JSON.stringify({ok:true,synthetic:true,productionCredentials:false,standaloneBundle:true,screenshots:['register-1280','register-390','methods-1280','methods-390','methods-unavailable','methods-wide','methods-narrow','methods-tablet','methods-small','methods-phone','methods-dark-1280','methods-dark-390','email-1280','email-390','desktop','reference-620','mobile','registration-mobile','email-code-mobile','email-code-recovery-mobile','desktop-update-before-sign-in'],registrationRetainsAuthorization:true,emailCodeAccessibleField:true,emailCodeOnly:true,emailCodeRetryUsesSameSession:true,desktopUpdateRestartAcknowledgedWithoutSignIn:true,pageErrors:errors,externalRequests:external},null,2));
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
}
