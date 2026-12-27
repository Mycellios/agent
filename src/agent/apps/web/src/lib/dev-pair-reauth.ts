// UI hint for this tab only. The API independently verifies signed OIDC auth_time.
const key = "mycellios.dev-pair.interactive-until";

export function requireInteractiveLogin() {
  sessionStorage.setItem(key, String(Date.now() + 120_000));
}

export function interactiveLoginRequested() {
  try {
    return Number(sessionStorage.getItem(key)) > Date.now();
  } catch {
    return false;
  }
}

export function finishInteractiveLogin() {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Storage may be blocked. The short-lived hint is not an authorization.
  }
}
