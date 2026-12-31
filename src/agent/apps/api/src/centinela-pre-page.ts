import { randomBytes } from "node:crypto";

const styles = `  :root {
    --background: #f8f5f0;
    --foreground: #1e2a22;
    --ring: #596653;
    --border: #1e2a2229;
    --primary-hover: #344438;
    --accent: #e4e9df;
    background: var(--background);
    color: var(--foreground);
    font: 100%/1.5 system-ui, sans-serif;
  }
  body { margin: 0; padding: clamp(24px, 6vh, 64px) 20px; }
  main { max-width: 720px; margin: auto; overflow-wrap: anywhere; }
  h1 { font-size: clamp(1.5rem, 4vw, 2rem); line-height: 1.2; letter-spacing: -.025em; margin: 0; }
  p { margin: 12px 0 0; }
  #status { margin: 24px 0 16px; font-weight: 600; }
  dl { margin: 0 0 24px; border-bottom: 1px solid var(--border); }
  dl div {
    display: grid;
    grid-template-columns: 11rem minmax(0, 1fr);
    gap: 4px 20px;
    padding: 12px 0;
    border-top: 1px solid var(--border);
  }
  dt { font-size: .9375rem; color: var(--ring); }
  dd { margin: 0; white-space: pre-wrap; font: .875rem/1.6 ui-monospace, monospace; user-select: text; }
  #actions:not([hidden]) { display: flex; justify-content: end; flex-wrap: wrap; gap: 12px; }
  button {
    min-height: 44px;
    padding: 10px 18px;
    border: 1px solid transparent;
    border-radius: 12px;
    font: inherit;
    font-weight: 600;
    color: var(--background);
    background: var(--foreground);
    cursor: pointer;
    transition: background-color 140ms, transform 100ms;
  }
  #cancel { background: transparent; color: inherit; border-color: var(--border); }
  button:enabled:hover { background: var(--primary-hover); }
  #cancel:enabled:hover { background: var(--accent); }
  :focus-visible { outline: 3px solid var(--ring); outline-offset: 4px; }
  button:enabled:active { transform: scale(.98); }
  button:disabled { cursor: wait; opacity: .65; }
  @media (max-width: 36rem) {
    dl div { grid-template-columns: minmax(0, 1fr); }
    button { width: 100%; }
  }
  @media (prefers-reduced-motion: reduce) {
    button { transition: none; }
    button:enabled:active { transform: none; }
  }
`;

// Only the private account router serves this shell. All proposal data comes from preview.
export function centinelaOwnerPage(sessionEnd: number): Response {
  if (!Number.isSafeInteger(sessionEnd) || sessionEnd <= Date.now()) {
    throw new Error("PRE session expired");
  }
  return reviewPage(sessionEnd, false);
}

// Mycellios serves this one to its signed-in owner. The proposal travels in the link
// fragment, and only the signed proof continues to the private PRE on this computer.
export function centinelaOriginPage(sessionEnd: number): Response {
  return reviewPage(sessionEnd, true);
}

function reviewPage(sessionEnd: number, official: boolean): Response {
  const nonce = randomBytes(24).toString("base64");
  const html = String.raw`<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vincular Centinela en PRE</title>
<style nonce="${nonce}">
${styles}</style>
</head>
<body>
<main>
  <h1>Vincular Centinela en PRE</h1>
  <p>Al confirmar, autorizas la vinculación de tu Centinela al entorno de pruebas. ${
    official
      ? "PRE recibirá solo una confirmación firmada, sin tu correo, tu perfil ni tu sesión."
      : "La prueba se iniciará por separado."
  }</p>
  <p id="status" role="status" tabindex="-1">La revisión requiere JavaScript.</p>
  <dl id="grant" aria-label="Datos de la propuesta" hidden></dl>
  <div id="actions" hidden>
    <button type="button" id="cancel" disabled>Cancelar</button>
    <button type="button" id="confirm" disabled>Confirmar esta propuesta</button>
  </div>
  <button type="button" id="retry" hidden>Volver a consultar la propuesta</button>
</main>
<script nonce="${nonce}">
(() => {
  "use strict";
  const main = document.querySelector("main");
  const status = document.getElementById("status");
  const details = document.getElementById("grant");
  const actions = document.getElementById("actions");
  const cancel = document.getElementById("cancel");
  const confirm = document.getElementById("confirm");
  const retry = document.getElementById("retry");
  const lifetime = new AbortController();
  const sessionEnd = ${sessionEnd};
  const official = ${official};
  const signIn = official
    ? "Por seguridad, necesitas haber iniciado sesión hace menos de cinco minutos. Cierra la sesión en Mycellios, vuelve a entrar y recarga esta página."
    : "Han pasado los dos minutos para confirmar o tu sesión ha caducado. Vuelve a identificarte en PRE.";
  const uncertain = "No sabemos si se guardó tu confirmación. Comprueba su estado con el administrador de PRE antes de volver a intentarlo.";
  let proposal;
  let timer;

  // Preserve the issuer's enrollment schema order independently of JSON transport order.
  const fields = {
    environment: "Entorno",
    userId: "ID del propietario",
    spaceId: "ID del espacio",
    reviewer: "ID de Centinela",
    reviewerKey: "Clave pública de Centinela",
    expiresAt: "Caducidad (UTC)",
    botCreatedAt: "Creación del Mico (UTC)",
    notBefore: "Válida desde (UTC)",
    issuerKey: "Clave pública del emisor",
    generation: "Generación"
  };

  function check(ok) {
    if (!ok) throw new Error("Propuesta no válida");
  }

  function exact(value, names) {
    check(value && typeof value === "object" && !Array.isArray(value) &&
      Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name)));
  }

  function instant(value) {
    check(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
      new Date(value).toISOString() === value);
    return Date.parse(value);
  }

  async function validate(data) {
    exact(data, ["grant", "grantDigest"]);
    const { grant, grantDigest } = data;
    const names = Object.keys(fields);
    exact(grant, names);
    check(names.every(name => typeof grant[name] === "string"));
    const id = /^[a-zA-Z0-9_-]{1,120}$/;
    check(grant.environment === "PRE" && grant.reviewer === "cmy4zjjjfpbqaqn1vlt4ehyxu");
    check(id.test(grant.userId) && id.test(grant.spaceId));
    check(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(grant.generation));
    // Canonical Ed25519 SPKI header and 32 bytes with one base64 padding character.
    const key = /^-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=\n-----END PUBLIC KEY-----\n$/;
    check(key.test(grant.issuerKey) && key.test(grant.reviewerKey) && grant.issuerKey !== grant.reviewerKey);
    const start = instant(grant.notBefore);
    const end = instant(grant.expiresAt);
    check(instant(grant.botCreatedAt) <= start && start <= Date.now() && start < end);
    check(typeof grantDigest === "string" && /^[a-f0-9]{64}$/.test(grantDigest));
    const bytes = new TextEncoder().encode(JSON.stringify(grant, names));
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    check(Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("") === grantDigest);
    return { grant, grantDigest, start, end };
  }

  function show(state, message) {
    main.dataset.state = state;
    status.textContent = message;
    retry.hidden = state !== "unavailable";
    actions.hidden = state !== "ready" && state !== "pending";
    cancel.disabled = confirm.disabled = state !== "ready";
    details.hidden = actions.hidden;
    if (actions.hidden) {
      clearTimeout(timer);
      proposal = undefined;
      details.textContent = "";
    }
    if (state !== "loading" && state !== "ready") status.focus();
  }

  function row(name, label, value) {
    const pair = document.createElement("div");
    pair.dataset.field = name;
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = label;
    description.textContent = value;
    pair.append(term, description);
    details.append(pair);
  }

  function current() {
    const now = Date.now();
    if (now >= sessionEnd) {
      show("expired", signIn);
      return false;
    }
    if (proposal.start <= now && now < proposal.end) return true;
    show("expired", "La propuesta ha caducado o está fuera de su periodo de validez.");
    return false;
  }

  function watchExpiry() {
    if (main.dataset.state === "ready" && current()) {
      timer = setTimeout(watchExpiry, Math.min(60000, Math.min(proposal.end, sessionEnd) - Date.now()));
    }
  }

  const options = { cache: "no-store", credentials: "same-origin", redirect: "error" };
  let opening;
  function readOpening() {
    if (opening) return;
    const encoded = location.hash.slice(1);
    check(encoded.length <= 4096 && /^[A-Za-z0-9_-]+$/.test(encoded));
    const value = JSON.parse(atob(encoded.replaceAll("-", "+").replaceAll("_", "/")));
    exact(value, ["proposal", "nonce", "port"]);
    check(/^[a-f0-9]{64}$/.test(value.nonce) &&
      Number.isInteger(value.port) && value.port >= 1024 && value.port <= 65535);
    opening = value;
  }

  // Leave the confirmed proof only in the fragment, which browsers never send to a server.
  function deliver(proof) {
    exact(proof, ["grantDigest", "nonce", "audience", "issuedAt", "expiresAt", "signature"]);
    const audience = "https://127.0.0.1:" + opening.port;
    check(proof.grantDigest === proposal.grantDigest && proof.nonce === opening.nonce &&
      proof.audience === audience);
    const encoded = btoa(JSON.stringify(proof)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
    show("delivered", "Confirmación firmada. Abriendo PRE para guardarla…");
    location.assign(audience + "/private/centinela-pre/volver#" + encoded);
  }

  async function load() {
    if (official && Date.now() >= sessionEnd) return show("expired", signIn);
    show("loading", "Consultando la propuesta…");
    try {
      if (official) readOpening();
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)]);
      const response = await (official
        ? fetch("preview", {
            ...options, method: "POST", mode: "same-origin", signal,
            headers: { "Content-Type": "application/json" }, body: JSON.stringify(opening)
          })
        : fetch("/private/centinela-pre/preview", { ...options, method: "GET", mode: "same-origin", signal }));
      check(response.status === 200 && !response.redirected &&
        response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() === "application/json");
      const verified = await validate(await response.json());
      signal.throwIfAborted();
      proposal = verified;
      if (!current()) return;
      for (const [name, label] of Object.entries(fields)) row(name, label, proposal.grant[name]);
      row("grantDigest", "Huella SHA-256", proposal.grantDigest);
      show("ready", official
        ? "Revisa los datos antes de confirmar."
        : "Revisa los datos. Puedes confirmar durante los dos primeros minutos de tu sesión.");
      watchExpiry();
    } catch {
      if (!lifetime.signal.aborted) show("unavailable", official
        ? "Propuesta no disponible. Comprueba que has entrado con la cuenta propietaria de Centinela y que el enlace está completo y vigente."
        : "Propuesta no disponible. Comprueba tu sesión personal de PRE.");
    }
  }

  retry.addEventListener("click", () => {
    if (main.dataset.state === "unavailable" && !lifetime.signal.aborted) load();
  });
  cancel.addEventListener("click", () => {
    if (main.dataset.state === "ready") show("cancelled", "Has cancelado la confirmación. No se ha enviado la propuesta.");
  });
  confirm.addEventListener("click", async event => {
    if (!event.isTrusted || lifetime.signal.aborted || main.dataset.state !== "ready" || !current()) return;
    const { grantDigest, end } = proposal;
    clearTimeout(timer);
    show("pending", official ? "Firmando tu confirmación…" : "Guardando la propuesta…");
    try {
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(Math.max(1, Math.min(15000, end - Date.now())))]);
      if (official) {
        const signed = await fetch("confirm", {
          ...options, method: "POST", mode: "same-origin", signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...opening, action: "centinela-pre-enroll", grantDigest })
        });
        check(signed.status === 200 && !signed.redirected);
        const proof = await signed.json();
        signal.throwIfAborted();
        deliver(proof);
        return;
      }
      const response = await fetch("/private/centinela-pre/enroll", {
        // Keep the required Origin header while omitting Referer entirely.
        ...options, method: "POST", mode: "same-origin", referrer: "", referrerPolicy: "same-origin", signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "centinela-pre-enroll", grantDigest })
      });
      signal.throwIfAborted();
      check(response.status === 204 && !response.redirected && Date.now() < end);
      show("retained", "Confirmación guardada. El administrador de PRE aún debe publicar la vinculación.");
    } catch {
      // Nothing reached PRE yet, so asking again is safe here.
      if (!lifetime.signal.aborted) official
        ? show("unavailable", "No se ha podido firmar la confirmación. No se ha enviado nada a PRE.")
        : show("uncertain", uncertain);
    }
  });

  function stop() {
    lifetime.abort();
    if (main.dataset.state === "pending") official
      ? show("stopped", "La revisión se ha interrumpido. No se ha enviado nada a PRE.")
      : show("uncertain", uncertain);
    else if (["loading", "ready", "unavailable"].includes(main.dataset.state)) {
      show("stopped", "La revisión se ha interrumpido.");
    }
  }
  window.addEventListener("pagehide", stop);
  window.addEventListener("popstate", stop);
  window.addEventListener("hashchange", stop);
  load();
})();
</script>
</body>
</html>`;
  return privatePage(html, nonce);
}

// PRE only. Saves the proof that Mycellios placed in the fragment, once.
export function centinelaReturnPage(): Response {
  const nonce = randomBytes(24).toString("base64");
  const html = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vincular Centinela en PRE</title>
<style nonce="${nonce}">
${styles}</style>
</head>
<body>
<main>
  <h1>Vincular Centinela en PRE</h1>
  <p id="status" role="status" tabindex="-1">Guardar la confirmación requiere JavaScript.</p>
</main>
<script nonce="${nonce}">
(async () => {
  "use strict";
  const main = document.querySelector("main");
  const status = document.getElementById("status");
  function show(state, message) {
    main.dataset.state = state;
    status.textContent = message;
    if (state !== "pending") status.focus();
  }
  const encoded = location.hash.slice(1);
  // A reload or the browser history must not send the same decision again.
  history.replaceState(null, "", location.pathname);
  let proof;
  try {
    if (encoded.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(encoded)) throw new Error();
    proof = JSON.stringify(JSON.parse(atob(encoded.replaceAll("-", "+").replaceAll("_", "/"))));
  } catch {
    return show("missing", "Esta página no contiene una confirmación. Vuelve a abrir el enlace personal.");
  }
  show("pending", "Guardando la confirmación…");
  try {
    const response = await fetch("/private/centinela-pre/proof", {
      method: "POST", mode: "same-origin", credentials: "omit", cache: "no-store", redirect: "error",
      referrer: "", referrerPolicy: "same-origin", signal: AbortSignal.timeout(20000),
      headers: { "Content-Type": "application/json" }, body: proof
    });
    if (response.status !== 204) throw new Error();
    show("retained", "Confirmación guardada. El administrador de PRE aún debe publicar la vinculación. Ya puedes cerrar esta página.");
  } catch {
    show("uncertain", "No sabemos si se guardó tu confirmación. Comprueba su estado con el administrador de PRE antes de volver a intentarlo.");
  }
})();
</script>
</body>
</html>`;
  return privatePage(html, nonce);
}

function privatePage(html: string, nonce: string): Response {
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        `style-src 'nonce-${nonce}'`,
        "connect-src 'self'",
        "frame-ancestors 'none'",
        "base-uri 'none'",
        "form-action 'none'",
      ].join("; "),
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    },
  });
}
