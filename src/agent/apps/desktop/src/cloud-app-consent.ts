import { BrowserWindow, dialog, screen } from "electron";
import type { CloudAppsUI } from "./cloud-app-controller.js";

const stopURL = "https://stop.invalid/";
const escapeHTML = (s: string) =>
  s
    .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "")
    .replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
    );
const literal = (s: string) =>
  JSON.stringify(s).replace(/[\u007f-\uffff]/g, (c) =>
    /[\p{C}\p{Zl}\p{Zp}]/u.test(c) ? `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}` : c,
  );

export function localCloudAppsUI(): CloudAppsUI {
  return {
    async allow(request, signal) {
      signal.throwIfAborted();
      const result = await dialog.showMessageBox({
        type: "warning",
        title: "Mycellios",
        message: `¿Dejar que ${literal(request.botName)} controle ${literal(request.deviceName)}?`,
        detail: `Podrá abrir programas, leer las ventanas, pulsar botones, usar atajos y escribir en tus aplicaciones. Lo que lea se enviará al Mico en la nube. Las acciones siguen tus ajustes de aprobación del chat.\n\nNo puede usar Mycellios, gestores de contraseñas, las terminales habituales ni avisos de seguridad de Windows.\n\nPetición\n${literal(request.prompt)}\n\nTermina al acabar la petición o, como máximo, a las ${new Date(request.expiresAt).toLocaleTimeString()}. Puedes pulsar Detener en cualquier momento.`,
        buttons: ["Rechazar", "Permitir control"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        signal,
      });
      return !signal.aborted && result.response === 1;
    },
    async indicate(request, stop, lifetime) {
      const area = screen.getPrimaryDisplay().workArea;
      const width = Math.min(400, area.width);
      const panel = new BrowserWindow({
        title: "Mycellios · Control de aplicaciones",
        width,
        height: 124,
        x: area.x + area.width - width,
        y: area.y + area.height - 124,
        alwaysOnTop: true,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        autoHideMenuBar: true,
        show: false,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          javascript: false,
        },
      });
      let closing = false;
      panel.on("closed", () => {
        if (!closing) stop();
      });
      panel.on("hide", () => {
        if (!closing) stop();
      });
      panel.webContents.on("render-process-gone", stop);
      panel.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      panel.webContents.on("will-navigate", (event, url) => {
        event.preventDefault();
        if (url === stopURL) stop();
      });
      const html = `<!doctype html><html lang="es"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>
      *{box-sizing:border-box}body{margin:0;padding:12px;background:#101714;color:#f7f6f2;font:14px system-ui;display:flex;align-items:center;gap:12px}div{min-width:0;flex:1}strong,span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}span{color:#c6d2cb}a{display:flex;align-items:center;min-height:44px;background:#942f29;color:white;border-radius:10px;padding:12px;text-decoration:none}a:focus-visible{outline:3px solid white}a:hover{background:#ae3932}</style>
      <div><strong>${escapeHTML(request.botName)} · Nube</strong><span>Controla este PC</span><span>Hasta las ${escapeHTML(new Date(request.expiresAt).toLocaleTimeString())}</span></div><a href="${stopURL}">Detener</a></html>`;
      const close = () => {
        closing = true;
        if (!panel.isDestroyed()) panel.destroy();
      };
      lifetime.addEventListener("abort", close, { once: true });
      try {
        lifetime.throwIfAborted();
        await panel.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        lifetime.throwIfAborted();
        panel.showInactive();
        if (!panel.isVisible() || !panel.isAlwaysOnTop())
          throw new Error("Desktop sharing indicator unavailable");
      } catch (error) {
        close();
        throw error;
      }
      return { close };
    },
  };
}
