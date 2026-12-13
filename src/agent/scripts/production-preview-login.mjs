// Local transport adaptation only. Production still validates OAuth state/PKCE.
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
    try{const body=JSON.parse(text);const code=body.error_code||body.code; if(typeof code==='string'&&/^[a-z0-9_]{1,64}$/i.test(code))error.code=code;if(typeof body.msg==='string')error.detail=body.msg.replace(/[^\w .,:'()-]/g,'').slice(0,160);}catch{}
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
const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const TEXT={
  en:{lang:'en',title:'Sign in',email:'Your email address',password:'Password',retry:'Try again',back:'Back',note:'Local preview: this is your real account. Changes affect your real data.'},
  es:{lang:'es',title:'Iniciar sesión',email:'Tu dirección de correo',password:'Contraseña',retry:'Reintentar',back:'Volver',note:'Vista previa local: esta es tu cuenta real. Los cambios afectan a tus datos reales.'},
};
export async function localSignIn(req,res,origin) {
  const parsed=new URL(req.url,origin);
  if(parsed.pathname!=='/oauth/consent')return false;
  const id=parsed.searchParams.get('authorization_id');
  if(!id || !/^[a-z0-9_-]{16,256}$/i.test(id)){res.writeHead(400);res.end('Open local sign-in again.');return true;}
  res.setHeader('cache-control','no-store');
  // A duplicate submission of the same form gets the first submission's result
  // instead of reaching the identity server again (approval is single-use).
  for(const [key,value]of finished)if(value.expires<Date.now())finished.delete(key);
  if(req.method==='POST')console.warn('Preview sign-in post',JSON.stringify({at:new Date().toISOString(),authorization:id.slice(0,6),fresh:authorizationFresh(id),inflight:inflight.has(id),finished:finished.has(id)}));
  if(req.method==='POST'&&finished.has(id)){req.resume();console.warn('Preview sign-in duplicate',JSON.stringify({after:'finished'}));res.writeHead(303,{location:finished.get(id).location});res.end();return true;}
  // A bookmarked/back-navigation form must never replay a consumed OAuth request.
  if(!authorizationFresh(id)){console.warn('Preview sign-in stale',JSON.stringify({method:req.method}));req.resume();res.writeHead(303,{location:'/sign-in'});res.end();return true;}
  // no-referrer makes Chromium send Origin:null for HTML form POSTs.
  // Preserve the same-origin POST signal required by the loopback CSRF guard.
  res.setHeader('referrer-policy','same-origin');
  res.setHeader('content-security-policy',"default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  try {
    const {config,clients,stylesheet}=await publicSettings();
    let error='';
    let stage='identity';
    for(const [key,value]of pending)if(value.expires<Date.now())pending.delete(key);
    if(req.method==='POST') {
      const chunks=[];let size=0;
      for await(const chunk of req){size+=chunk.length;if(size>8192)throw new Error('Oversized sign-in');chunks.push(chunk);}
      const form=new URLSearchParams(Buffer.concat(chunks).toString());
      if(inflight.has(id)){
        console.warn('Preview sign-in duplicate',JSON.stringify({after:'inflight'}));
        const location=await inflight.get(id).catch(()=>null);
        if(location){res.writeHead(303,{location});res.end();return true;}
      }
      let settle;
      inflight.set(id,new Promise(resolve=>{settle=resolve;}));
      const succeed=location=>{finished.set(id,{location,expires:Date.now()+60000});settle(location);inflight.delete(id);console.warn('Preview sign-in completed',JSON.stringify({stage}));res.writeHead(303,{location});res.end();return true;};
      try {
        let token=pending.get(id)?.token;
        if(!token){
          const auth=await getJson(identity+'/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:config.anonKey,'content-type':'application/json'},body:JSON.stringify({email:form.get('email'),password:form.get('password')})});
          if(typeof auth.access_token!=='string'||auth.user?.email?.toLowerCase()!==form.get('email')?.toLowerCase())throw new Error('Identity mismatch');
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
      }catch(e){settle(null);inflight.delete(id);console.warn('Preview sign-in failed',JSON.stringify({stage,status:e.status,code:e.code||'unexpected',detail:e.detail}));if(stage==='authorization'&&[400,404].includes(e.status)){pending.delete(id);freshAuthorizations.delete(id);res.writeHead(303,{location:'/sign-in'});res.end();return true;}error=stage==='identity'?'Mycellios could not authenticate this sign-in. Please use your normal account credentials.':'Your identity was verified, but the connection could not finish. Retry sign-in below.';}
    } else if(req.method!=='GET'){res.writeHead(405);res.end();return true;}
    res.setHeader('content-type','text/html; charset=utf-8');
    const t=(String(req.headers['accept-language']||'').toLowerCase().startsWith('es'))?TEXT.es:TEXT.en;
    const retry=pending.has(id);
    res.end(`<!doctype html><html lang="${t.lang}" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mycellios</title>${stylesheet?`<link rel="stylesheet" href="${escape(stylesheet)}">`:''}</head><body><main class="oauth-consent" lang="${t.lang}"><section><header class="login-header"><a class="login-brand" href="/" aria-label="Mycellios"><span class="login-mark-tile" aria-hidden="true"><svg class="login-mark" width="44" height="44" viewBox="0 0 64 64" fill="none" focusable="false"><path fill="#3f9f78" d="M26 30h12l3 21c.5 3.5-2 6-5.5 6h-7c-3.5 0-6-2.5-5.5-6l3-21Z"/><path fill="#3f9f78" d="M6 28C7 16 18 7 32 7s25 9 26 21c.3 4-2.5 7-6.5 7h-39C8.5 35 5.7 32 6 28Z"/><g fill="#1d2b23"><rect x="26" y="40" width="3.5" height="8" rx="1.75"/><rect x="34.5" y="40" width="3.5" height="8" rx="1.75"/></g></svg></span><span>Mycellios</span></a><h1>${t.title}</h1></header>${error?`<p role="alert">${escape(error)}</p>`:''}<form method="post">${retry?'':`<label><span class="login-label">${t.email}</span><input name="email" type="email" autocomplete="username" placeholder="${t.email}" required></label><label><span class="login-label">${t.password}</span><input name="password" type="password" autocomplete="current-password" placeholder="${t.password}" required></label>`}<button type="submit">${retry?t.retry:t.title}</button></form><p class="login-switcher"><a class="login-switch" href="/">${t.back}</a></p><p class="login-description">${t.note}</p></section></main></body></html>`);
  }catch {res.writeHead(502);res.end('Mycellios sign-in is temporarily unavailable. Open local sign-in again.');}
  return true;
}
