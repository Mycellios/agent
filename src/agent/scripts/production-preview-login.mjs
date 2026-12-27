import {pairingForm} from './production-preview-pair.mjs';
// Local transport adaptation only. Production still validates OAuth state/PKCE.
import {randomBytes} from 'node:crypto';
const site='https://www.mycellios.com';
const callback=site+'/agent/api/auth/callback/oidc';
// The operator pins the expected identity origin; it is not published here.
const identity=process.env.MYCELLIOS_PREVIEW_IDENTITY_URL||'';
const scopes=new Set(['openid','email','profile']);
const pending=new Map();
const inflight=new Map();
const finished=new Map();
const freshAuthorizations=new Map();
export function registerAuthorization(value,now=Date.now()) {
  for(const [id,expires]of freshAuthorizations)if(expires<now)freshAuthorizations.delete(id);
  const url=new URL(value,site);
  const id=url.searchParams.get('authorization_id');
  if(url.origin!==site||url.pathname!=='/oauth/consent'||!id||!/^[a-z0-9_-]{16,256}$/i.test(id))return false;
  // Expired entries go first, so 32 abandoned sign-ins do not block every later one.
  for(const [key,expires]of freshAuthorizations)if(expires<=now)freshAuthorizations.delete(key);
  if(freshAuthorizations.size>=32)return false;
  freshAuthorizations.set(id,now+5*60_000);return true;
}
export function authorizationFresh(id,now=Date.now()) {
  return (freshAuthorizations.get(id)||0)>now;
}
export function validateAuthorization(details,clients,id) {
  return details?.authorization_id===id && details.redirect_uri===callback &&
    typeof details.scope==='string' && details.scope.split(/\s+/).includes('openid') &&
    details.scope.split(/\s+/).every(s=>scopes.has(s)) &&
    clients.some(c=>c.clientId===details.client?.id && c.redirectUri===callback);
}
export function callbackForPreview(value,origin) {
  const url=new URL(value);
  if(url.origin+url.pathname!==callback || url.username || url.password || url.hash)throw new Error('Unexpected callback');
  return origin+'/api/auth/callback/oidc'+url.search;
}
export function resolvedAuthorization(details,clients,id,origin) {
  // Supabase returns a callback directly when this account has already consented.
  // That GET consumes the pending authorization; never fetch it a second time.
  if(typeof details?.redirect_url==='string')return callbackForPreview(details.redirect_url,origin);
  if(!validateAuthorization(details,clients,id)){const e=new Error('Authorization mismatch');e.code='authorization_mismatch';throw e;}
  return null;
}
async function getJson(url,options={}) {
  const response=await fetch(url,{...options,redirect:'error',signal:AbortSignal.timeout(15000)});
  const text=await response.text();
  if(!response.ok || text.length>256*1024){
    const error=new Error('Sign-in unavailable');error.status=response.status;
    throw error;
  }
  return JSON.parse(text);
}
async function publicSettings() {
  const config=await getJson(site+'/public/v1/auth-config');
  if(!identity)throw new Error('Set MYCELLIOS_PREVIEW_IDENTITY_URL');
  if(!config.enabled || config.url!==identity || typeof config.anonKey!=='string')throw new Error('Identity configuration changed');
  const html=await (await fetch(site+'/oauth/consent',{signal:AbortSignal.timeout(10000)})).text();
  const script=html.match(/src="(\/oauth\/consent-assets\/login-[\w-]+\.js)"/);
  if(!script)throw new Error('Sign-in configuration unavailable');
  const code=await (await fetch(site+script[1],{signal:AbortSignal.timeout(10000)})).text();
  const clientPath=code.match(/\/oauth\/consent-assets\/clients-[a-f0-9]{16}\.json/);
  if(!clientPath)throw new Error('Sign-in configuration unavailable');
  const clients=await getJson(site+clientPath[0]);
  if(!Array.isArray(clients)||clients.length>8)throw new Error('Invalid client configuration');
  return {config,clients,stylesheet:html.match(/href="(\/oauth\/consent-assets\/login-[\w-]+\.css)"/)?.[1]};
}
const escapeHtml=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const TEXT={
  en:{
    lang:'en',title:'Sign in',email:'Your email address',password:'Password',retry:'Try again',back:'Back',
    note:'Local preview: this is your real account. Changes affect your real data.',
    request:'Request a code on Mycellios',code:'Code',send:'Send code',checking:'Verifying…',direct:'Try sending from Dev again',enter:'Sign in',existing:'I already have a code',
    help:'Request a new code on the Mycellios page, then return to Dev and enter it here. If already signed in to Mycellios, open the link in a private window.',
    invalid:'Check your email address and code. If the code has expired, request another one.',
    credentials:'Check your email address and password.',limited:'Too many attempts. Try again in a minute.',
    retryConnection:'Your identity was verified. Retry the connection below.',
    restart:'Open local sign-in again.',unavailable:'Sign-in is temporarily unavailable. Try again later.',
    mfa:'This account requires additional verification. Sign in on Mycellios instead.',
  },
  es:{
    lang:'es',title:'Iniciar sesión',email:'Tu dirección de correo',password:'Contraseña',retry:'Reintentar',back:'Volver',
    note:'Vista previa local: esta es tu cuenta real. Los cambios afectan a tus datos reales.',
    request:'Pedir código en Mycellios',code:'Código',send:'Enviar código',checking:'Verificando…',direct:'Reintentar el envío desde Dev',enter:'Entrar',existing:'Ya tengo un código',
    help:'Pide un código nuevo en la página de Mycellios y vuelve a Dev para introducirlo aquí. Si ya tienes sesión en Mycellios, abre el enlace en una ventana privada.',
    invalid:'Revisa el correo y el código. Si el código ha caducado, pide otro.',
    credentials:'Revisa el correo y la contraseña.',limited:'Demasiados intentos. Inténtalo en un minuto.',
    retryConnection:'Tu identidad se ha verificado. Reintenta la conexión aquí.',
    restart:'Vuelve a abrir el inicio de sesión local.',unavailable:'El inicio de sesión no está disponible temporalmente. Inténtalo más tarde.',
    mfa:'Esta cuenta requiere una verificación adicional. Inicia sesión en Mycellios.',
  },
};
const policy="default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
function emailField(t,value='') {
  return `<label><span class="login-label">${t.email}</span><input name="email" type="email" autocomplete="username" maxlength="254" value="${escapeHtml(value)}" placeholder="${t.email}" required></label>`;
}
function requestForm(t,key,nonce,id,email) {
  return `${emailField(t,email)}
    <div id="challenge" class="login-captcha" data-visible="false" data-key="${escapeHtml(key)}"></div>
    <input type="hidden" name="challenge" autocomplete="off">
    <button type="submit" name="action" value="send" aria-live="polite">${t.send}</button>
    <button class="login-button login-secondary" type="submit" name="action" value="existing" formnovalidate>${t.existing}</button>
    <noscript><a href="?authorization_id=${id}&amp;fallback=1">${t.request}</a></noscript>
    <script nonce="${nonce}">
      const element=document.getElementById('challenge');
      const send=document.querySelector('button[value="send"]');
      const challenge=document.querySelector('input[name="challenge"]');
      const address=send.form.elements.email;
      let leaving=false, timer;
      send.form.addEventListener('submit',event=>{
        if(leaving){event.preventDefault();return;}
        if(event.submitter?.value==='existing'||challenge.value){
          leaving=true;
          clearTimeout(timer);
          return;
        }
        event.preventDefault();
        if(send.disabled)return;
        send.disabled=true;
        send.textContent='${t.checking}';
        address.readOnly=true;
        startChallenge(address.value);
      });
      function fallback(){
        if(leaving)return true;
        leaving=true;
        clearTimeout(timer);
        send.disabled=true;
        challenge.value='';
        if(send.form.elements.email.value){
          const action=document.createElement('input');
          action.type='hidden';
          action.name='action';
          action.value='fallback';
          send.form.append(action);
          send.form.submit();
        }else location.replace('?authorization_id=${id}&fallback=1');
        return true;
      }
      const nonce=document.currentScript.nonce;
      function startChallenge(email){
        timer=setTimeout(fallback,20000);
        const script=document.createElement('script');
        script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.nonce=nonce;
        script.onerror=fallback;
        script.onload=()=>{
          if(leaving)return;
          try {
            window.turnstile.render(element,{
              sitekey:element.dataset.key,appearance:'interaction-only','response-field':false,
              "before-interactive-callback":()=>{clearTimeout(timer);element.dataset.visible="true";},
              "after-interactive-callback":()=>{element.dataset.visible="false";},
              callback(token){
                if(leaving)return;
                if(!token||address.value!==email)return fallback();
                clearTimeout(timer);
                challenge.value=token;
                send.disabled=false;
                send.form.requestSubmit(send);
              },
              'expired-callback':fallback,'timeout-callback':fallback,
              'unsupported-callback':fallback,'error-callback':fallback
            });
          } catch { fallback(); }
        };
        document.head.append(script);
      }
    </script>`;
}
function credentialsForm(t,step,email,canSend) {
  if(step==='retry')return `<button type="submit">${t.retry}</button>`;
  if(step==='password')return emailField(t)+`<label><span class="login-label">${t.password}</span><input name="password" type="password" autocomplete="current-password" placeholder="${t.password}" required></label><button type="submit">${t.title}</button>`;
  const fallback=step==='fallback';
  return `${fallback?`<a class="login-button login-secondary" href="${site}/agent/sign-in" target="_blank" rel="noopener noreferrer">${t.request}</a>
    <p class="login-description" id="instructions">${t.help}</p><input type="hidden" name="fallback" value="1">`:''}
    ${emailField(t,email)}
    <label class="login-code-field"><span>${t.code}</span>
      <input class="login-otp" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{3} ?[0-9]{3}" maxlength="7" placeholder="000000" ${fallback?'aria-describedby="instructions"':''} required>
    </label><button type="submit">${t.enter}</button>
    ${fallback&&canSend?`<button type="submit" name="action" value="retry-send" formnovalidate>${t.direct}</button>`: ''}`;
}
export async function localSignIn(req,res,origin,pairing) {
  const parsed=new URL(req.url,origin);
  if(parsed.pathname!=='/oauth/consent')return false;
  const t=(String(req.headers['accept-language']||'').toLowerCase().startsWith('es'))?TEXT.es:TEXT.en;
  const id=parsed.searchParams.get('authorization_id');
  if(!id || !/^[a-z0-9_-]{16,256}$/i.test(id)){res.writeHead(400);res.end(t.restart);return true;}
  res.setHeader('cache-control','no-store');
  // A duplicate submission of the same form gets the first submission's result
  // instead of reaching the identity server again (approval is single-use).
  for(const [key,value]of finished)if(value.expires<Date.now())finished.delete(key);
  if(req.method==='POST'&&finished.has(id)){req.resume();console.warn('Preview sign-in duplicate',JSON.stringify({after:'finished'}));res.writeHead(303,{location:finished.get(id).location});res.end();return true;}
  // A bookmarked/back-navigation form must never replay a consumed OAuth request.
  if(!authorizationFresh(id)){console.warn('Preview sign-in stale',JSON.stringify({method:req.method}));req.resume();res.writeHead(303,{location:'/sign-in'});res.end();return true;}
  // no-referrer makes Chromium send Origin:null for HTML form POSTs.
  // Preserve the same-origin POST signal required by the loopback CSRF guard.
  res.setHeader('referrer-policy','same-origin');
  res.setHeader('content-security-policy',policy);
  try {
    const {config,clients,stylesheet}=await publicSettings();
    const emailCode=config.emailCodeEnabled===true;
    const pairHandle=req.method==='GET' && emailCode && !parsed.searchParams.has('email') &&
      !parsed.searchParams.has('fallback') ? await pairing?.offer() : null;
    const key=config.turnstileSiteKey;
    const canSend=emailCode&&typeof key==='string'&&/^[a-zA-Z0-9_-]{1,256}$/.test(key);
    let step=!emailCode?'password':!canSend||parsed.searchParams.has('fallback')?'fallback':req.method==='GET'?'request':'code';
    let email='';
    let error='';
    let stage='identity';
    for(const [key,value]of pending)if(value.expires<Date.now())pending.delete(key);
    if(req.method==='POST') {
      const chunks=[];let size=0;
      for await(const chunk of req){size+=chunk.length;if(size>8192)throw new Error('Oversized sign-in');chunks.push(chunk);}
      const form=new URLSearchParams(Buffer.concat(chunks).toString());
      if(emailCode&&form.get('fallback')==='1')step='fallback';
      // Settings and the request body can finish after another POST has succeeded.
      const completed=finished.get(id);
      if(completed?.expires>Date.now()){res.writeHead(303,{location:completed.location});res.end();return true;}
      if(!authorizationFresh(id)){res.writeHead(303,{location:'/sign-in'});res.end();return true;}
      if(inflight.has(id)){
        console.warn('Preview sign-in duplicate',JSON.stringify({after:'inflight'}));
        const location=await inflight.get(id);
        res.writeHead(303,{location:location||parsed.pathname+'?authorization_id='+id});res.end();return true;
      }
      let settle;
      inflight.set(id,new Promise(resolve=>{settle=resolve;}));
      const succeed=location=>{finished.set(id,{location,expires:Date.now()+60000});settle(location);inflight.delete(id);console.warn('Preview sign-in completed',JSON.stringify({stage}));res.writeHead(303,{location});res.end();return true;};
      try {
        if(pending.get(id)?.expires<=Date.now())pending.delete(id);
        let token=pending.get(id)?.token;
        if(!token){
          email=form.get('email')?.trim()||'';
          if(emailCode&&['existing','send','fallback','retry-send'].includes(form.get('action'))){
            if(form.get('action')==='send'){
              stage='send';
              const challenge=form.get('challenge');
              if(!canSend||!challenge||!/^[a-zA-Z0-9._-]{20,2048}$/.test(challenge)||
                email.length>254||!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))throw new Error('Invalid request');
              await getJson(identity+'/auth/v1/otp',{
                method:'POST',headers:{apikey:config.anonKey,'content-type':'application/json'},
                body:JSON.stringify({email,create_user:false,gotrue_meta_security:{captcha_token:challenge}}),
              });
            }
            step=form.get('action')==='retry-send'&&canSend?'request':form.get('action')==='fallback'?'fallback':'code';
            settle(null);inflight.delete(id);
            return render();
          }
          const code=form.get('code')?.replace(/\s/g,'');
          const password=form.get('password');
          if(!email || (emailCode ? !/^\d{6}$/.test(code||'') : !password))throw new Error('Invalid input');
          const path=emailCode?'/auth/v1/verify':'/auth/v1/token?grant_type=password';
          const auth=await getJson(identity+path,{
            method:'POST',headers:{apikey:config.anonKey,'content-type':'application/json'},
            body:JSON.stringify(emailCode?{email,token:code,type:'email'}:{email,password}),
          });
          if(typeof auth.access_token!=='string'||!auth.access_token||auth.user?.email?.toLowerCase()!==email.toLowerCase())throw new Error('Identity mismatch');
          if(auth.user?.factors?.some(f=>f.status==='verified')){const e=new Error('MFA required');e.code='mfa_required';throw e;}
          token=auth.access_token;
          if(pending.size<8)pending.set(id,{token,expires:Date.now()+120000});
        }
        const headers={apikey:config.anonKey,authorization:'Bearer '+token,'content-type':'application/json'};
        const endpoint=site+'/agent/auth/v1/oauth/authorizations/'+id;
        stage='authorization';
        const details=await getJson(endpoint,{headers});
        const automatic=resolvedAuthorization(details,clients,id,origin);
        if(automatic){pending.delete(id);freshAuthorizations.delete(id);return succeed(automatic);}
        stage='consent';
        const approved=await getJson(endpoint+'/consent',{method:'POST',headers,body:JSON.stringify({action:'approve'})});
        stage='callback';
        const location=callbackForPreview(approved.redirect_url,origin);
        pending.delete(id);
        freshAuthorizations.delete(id);
        return succeed(location);
      }catch(e){
        settle(null);inflight.delete(id);
        console.warn('Preview sign-in failed',stage);
        if(stage==='authorization'&&[400,404].includes(e.status)){
          pending.delete(id);freshAuthorizations.delete(id);
          res.writeHead(303,{location:'/sign-in'});res.end();return true;
        }
        if(stage==='send'){step='fallback';if(e.status===429)error=t.limited;}
        else if(e.code==='mfa_required')error=t.mfa;
        else if(e.status===429)error=t.limited;
        else if(pending.has(id))error=t.retryConnection;
        else if(stage!=='identity'||e.status>=500||e.name==='TimeoutError'||e instanceof TypeError)error=t.unavailable;
        else error=emailCode?t.invalid:t.credentials;
      }
    } else if(req.method!=='GET'){res.writeHead(405);res.end();return true;}
    return render();
    function render(){
      res.setHeader('content-type','text/html; charset=utf-8');
      if(pending.has(id))step='retry';
      let fields;
      if(pairHandle && step!=='retry'){
        const nonce=randomBytes(18).toString('base64');
        res.setHeader('content-security-policy',policy+`; script-src 'nonce-${nonce}'; connect-src 'self'`);
        fields=pairingForm(t.lang==='es',pairHandle,nonce,id);
      }else if(step==='request'){
        const nonce=randomBytes(18).toString('base64');
        res.setHeader('content-security-policy',policy+`; script-src 'nonce-${nonce}' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com`);
        fields=requestForm(t,key,nonce,id,email);
      }else fields=credentialsForm(t,step,email,canSend);
      res.end(`<!doctype html><html lang="${t.lang}" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mycellios</title>${stylesheet?`<link rel="stylesheet" href="${escapeHtml(stylesheet)}">`:''}</head><body><main class="oauth-consent" lang="${t.lang}"><section><header class="login-header"><a class="login-brand" href="/" aria-label="Mycellios"><span class="login-mark-tile" aria-hidden="true"><svg class="login-mark" width="44" height="44" viewBox="0 0 64 64" fill="none" focusable="false"><path fill="#3f9f78" d="M26 30h12l3 21c.5 3.5-2 6-5.5 6h-7c-3.5 0-6-2.5-5.5-6l3-21Z"/><path fill="#3f9f78" d="M6 28C7 16 18 7 32 7s25 9 26 21c.3 4-2.5 7-6.5 7h-39C8.5 35 5.7 32 6 28Z"/><g fill="#1d2b23"><rect x="26" y="40" width="3.5" height="8" rx="1.75"/><rect x="34.5" y="40" width="3.5" height="8" rx="1.75"/></g></svg></span><span>Mycellios</span></a><h1>${t.title}</h1></header>${error?`<p role="alert">${escapeHtml(error)}</p>`:''}<form method="post">${fields}</form><p class="login-switcher"><a class="login-switch" href="/">${t.back}</a></p><p class="login-description">${t.note}</p></section></main></body></html>`);
      return true;
    }
  }catch {res.writeHead(502);res.end(t.unavailable);}
  return true;
}
