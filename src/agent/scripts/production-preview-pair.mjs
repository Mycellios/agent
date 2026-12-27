// Only the local server holds the short-lived device grant. The browser knows
// a per-page handle and the display code, never the authority's deviceCode.
import { randomBytes } from "node:crypto";
const site = "https://www.mycellios.com";
const endpoint = site + "/agent/api/auth/dev-pair/";
const path = "/__preview/pair/";
const approval = site + "/agent/app?dev-pair=1";
const waitMs = 5000;

async function request(action, body) {
  const response = await fetch(endpoint + action, {
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
    ...(body
      ? {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json"))
    throw Error("Pairing unavailable");
  return { data: await response.json(), headers: response.headers };
}

export function createPairing(origin, cookieForLocal) {
  const attempts = new Map();
  const prune = () => {
    for (const [id, a] of attempts) if (a.expires <= Date.now()) attempts.delete(id);
  };
  return {
    async offer() {
      if (origin !== "http://localhost:5193") return null;
      try {
        if ((await request("status")).data?.enabled !== true) return null;
      } catch {
        return null;
      }
      prune();
      if (attempts.size >= 32) return null;
      const handle = randomBytes(32).toString("base64url");
      attempts.set(handle, { expires: Date.now() + 300000, next: 0 });
      return handle;
    },
    async handle(req, res) {
      if (!req.url.startsWith(path)) return false;
      req.resume();
      function reply(status, data = {}) {
        res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(data));
        return true;
      }
      if (
        req.method !== "POST" ||
        req.headers.origin !== origin ||
        req.headers["sec-fetch-site"] !== "same-origin"
      )
        return reply(403);
      const key = req.headers["x-preview-pair"];
      prune();
      const a = attempts.get(key);
      if (!a) return reply(410);
      const action = req.url.slice(path.length);
      if (action === "cancel") {
        attempts.delete(key);
        return reply(200);
      }
      if (a.busy || Date.now() < a.next) return reply(429);
      if (action !== (a.deviceCode ? "poll" : "start")) return reply(400);
      a.busy = true;
      try {
        const { data, headers } = await request(
          action,
          a.deviceCode ? { deviceCode: a.deviceCode } : {},
        );
        if (!attempts.has(key) || Date.now() >= a.expires) return reply(410);
        a.next = Date.now() + waitMs;
        if (action === "start") {
          if (
            typeof data.deviceCode !== "string" ||
            !/^[a-zA-Z0-9_-]{32,256}$/.test(data.deviceCode) ||
            typeof data.userCode !== "string" ||
            !/^[A-Z0-9]{8}$/.test(data.userCode) ||
            !Number.isInteger(data.expiresIn) ||
            data.expiresIn < 1 ||
            data.expiresIn > 300
          )
            throw Error();
          a.deviceCode = data.deviceCode;
          a.expires = Date.now() + data.expiresIn * 1000;
          return reply(200, { userCode: data.userCode, expiresIn: data.expiresIn });
        }
        if (data.status === "pending") return reply(200, { status: "pending" });
        attempts.delete(key);
        if (data.status === "denied" || data.status === "expired")
          return reply(200, { status: data.status });
        if (data.status !== "approved") throw Error();
        const cookies = headers
          .getSetCookie()
          .filter((v) => /;\s*HttpOnly(?:;|$)/i.test(v) && /;\s*Secure(?:;|$)/i.test(v));
        if (!cookies.length) throw Error();
        res.setHeader("set-cookie", cookies.map(cookieForLocal));
        return reply(200, { status: "approved" });
      } catch {
        attempts.delete(key);
        return reply(502);
      } finally {
        a.busy = false;
      }
    },
  };
}

export function pairingForm(es, handle, nonce, id) {
  const words = es
    ? {
        link: "Vincular con Mycellios",
        help: "Usa tu passkey en la web de Mycellios para autorizar este Mac.",
        email: "Continuar con correo",
        open: "Abrir Mycellios",
        cancel: "Cancelar",
        enter: "Escribe este código en Mycellios. No lo compartas.",
        waiting: "Esperando autorización",
        fail: "No se pudo vincular. Vuelve a iniciar sesión.",
        denied: "Vinculación denegada.",
        expired: "El código ha caducado.",
      }
    : {
        link: "Link with Mycellios",
        help: "Use your passkey on the Mycellios website to authorize this Mac.",
        email: "Continue with email",
        open: "Open Mycellios",
        cancel: "Cancel",
        enter: "Enter this code on Mycellios. Do not share it.",
        waiting: "Waiting for approval",
        fail: "Could not link. Sign in again.",
        denied: "Pairing denied.",
        expired: "The code expired.",
      };
  return `<p class="login-description" id="help">${words.help}</p>
 <button id="start" type="button">${words.link}</button>
 <div hidden id="pair"><h2 id="display"></h2>
 <a class="login-button" id="open" target="_blank" rel="noopener noreferrer" href="${approval}">${words.open}</a>
 <p class="login-description" id="status" role="status"></p>
 <button type="button" id="cancel" class="login-secondary">${words.cancel}</button></div>
 <a class="login-button login-secondary" id="mail" href="?authorization_id=${id}&amp;email=1">${words.email}</a>
 <script nonce="${nonce}">
 const el=id=>document.getElementById(id), words=${JSON.stringify(words)};
 let stopped=false, timer;
 async function send(action){
   const response=await fetch('${path}'+action,{method:'POST',redirect:'error',headers:{'x-preview-pair':'${handle}'}});
   if(!response.ok)throw Error();
   return response.json();
 }
 function stop(message){
   stopped=true;clearTimeout(timer);el('pair').hidden=true;el('help').textContent=message;
   el('help').setAttribute('role','alert');el('mail').focus();
 }
 async function check(end){
   if(stopped)return;
   const remaining=Math.ceil((end-Date.now())/1000);
   if(remaining<=0)return stop(words.expired);
   el('status').textContent=words.waiting+' · '+Math.floor(remaining/60)+':'+String(remaining%60).padStart(2,'0');
   timer=setTimeout(async()=>{
     try{
       const {status}=await send('poll');
       if(stopped)return;
       if(status==='approved')location.replace('/app');
       else if(status==='pending')check(end);
       else stop(words[status]||words.fail);
     }catch{stop(words.fail)}
   },${waitMs + 250});
 }
 el('cancel').onclick=async()=>{stopped=true;clearTimeout(timer);try{await send('cancel')}finally{location.replace('/sign-in')}};
 el('start').onclick=async()=>{
   el('start').disabled=true;
   try{
     const {userCode,expiresIn}=await send('start');
     el('help').textContent=words.enter;el('display').textContent=userCode;
     el('start').remove();el('pair').hidden=false;el('open').focus();check(Date.now()+expiresIn*1000);
   }catch{el('start').remove();stop(words.fail)}
 };
 </script>`;
}
