const spanish = /^es(-|$)/i.test(navigator.language);
document.documentElement.lang = spanish ? "es" : "en";
const statusText = document.querySelector('[role="status"]');
const retry = document.querySelector("button");
const connecting = spanish ? "Conectando…" : "Connecting…";

window.showConnectionError = (incompatible = false) => {
  statusText.textContent = spanish
    ? "No se puede conectar. Comprueba tu conexión a internet."
    : "Unable to connect. Check your internet connection.";
  if (incompatible) {
    statusText.textContent = spanish
      ? "Esta versión de Mycellios aún no está disponible. Vuelve a intentarlo más tarde."
      : "This version of Mycellios is not available yet. Try again later.";
  }
  retry.textContent = spanish ? "Reintentar" : "Retry";
  retry.disabled = false;
};

function connect() {
  retry.disabled = true;
  retry.textContent = connecting;
  statusText.textContent = "";
  try {
    window.webkit.messageHandlers.connect.postMessage(null);
  } catch {
    window.showConnectionError();
  }
}

retry.addEventListener("click", connect);
connect();
