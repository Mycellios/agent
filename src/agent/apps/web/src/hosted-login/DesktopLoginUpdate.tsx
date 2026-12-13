import type { DesktopUpdateState, MycelliosDesktopUpdate } from "@mycellios/contracts";
import { useEffect, useState } from "react";
import type { UiLocale } from "../lib/ui-locale";

export function DesktopLoginUpdate({ update, locale, disabled }: {
  update: MycelliosDesktopUpdate;
  locale: UiLocale;
  disabled: boolean;
}) {
  const [state, setState] = useState<DesktopUpdateState | null>(null);
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);
  const text = (en: string, es: string) => locale === "es" ? es : en;
  const installing = Boolean(state?.installPending || state?.relaunchPending);
  const progress = state?.phase === "downloading";
  const watching = working || progress || installing;

  useEffect(() => {
    let active = true;
    const refresh = () => void update.state().then(next => {
      if (active) setState(next);
    }).catch(() => { /* A closing Desktop may no longer answer. */ });
    refresh();
    const timer = watching ? window.setInterval(refresh, 1000) : undefined;
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [update, watching]);

  async function act() {
    if (disabled || working) return;
    setWorking(true);
    setFailed(false);
    try {
      const next = await (state?.phase === "ready" ? update.install()
        : state?.phase === "available" ? update.download()
        : update.check());
      setState(next);
    } catch {
      setFailed(true);
    } finally {
      setWorking(false);
    }
  }

  if (state?.phase === "unsupported") return null;
  const label = progress ? text("Downloading update…", "Descargando actualización…")
    : state?.phase === "checking" ? text("Checking for updates…", "Buscando actualizaciones…")
    : state?.phase === "ready" ? (state.installAction === "system-installer"
      ? text("Open installer", "Abrir instalador") : text("Restart to update", "Reiniciar para actualizar"))
    : state?.phase === "available" ? text("Download update", "Descargar actualización")
    : text("Check for Desktop updates", "Buscar actualizaciones de Desktop");
  const status = installing ? state?.installerCheck === "windows_approval" ? text("Confirm in Windows", "Confirma en Windows")
    : state?.installerCheck === "verifying" ? text("Checking installer…", "Comprobando el instalador…")
    : text("Waiting to restart…", "Esperando para reiniciar…")
    : progress && typeof state?.percent === "number" ? `${Math.round(state.percent)} %`
    : state?.phase === "idle" && state.checkedAt && !state.message
      ? text("Mycellios Desktop is up to date.", "Mycellios Desktop está al día.") : null;
  const error = failed || state?.phase === "error" || state?.relaunchError ||
    (state?.message && !installing && !state.handoffComplete);
  const errorMessage = state?.installerError === "windows_approval"
    ? text("Windows confirmation did not complete.", "No se completó la confirmación de Windows.")
    : state?.installerError === "verification"
      ? text("The installer check did not complete.", "No se completó la comprobación del instalador.")
      : text("Could not update Mycellios Desktop. Try again.", "No se ha podido actualizar Mycellios Desktop. Inténtalo de nuevo.");
  if (state?.handoffComplete) {
    return <p className="login-desktop-update" role="status">{text(
      "Finish installing in the window that opened, then reopen Mycellios Desktop.",
      "Termina la instalación en la ventana que se abrió y vuelve a abrir Mycellios Desktop.",
    )}</p>;
  }

  return (
    <div className="login-desktop-update">
      <button type="button" className="login-switch" disabled={disabled || working || installing || progress || state?.phase === "checking"} onClick={() => void act()}>
        {label}
      </button>
      {error ? <p role="alert">{errorMessage}</p>
        : status ? <p role="status">{status}</p>
        : <p className="login-desktop-update-hint">{text(
          "You can update Mycellios without signing in.",
          "Puedes actualizar Mycellios sin iniciar sesión.",
        )}</p>}
    </div>
  );
}
