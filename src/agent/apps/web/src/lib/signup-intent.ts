const KEY = "mycellios.auth.signup";
// An abandoned registration must not reword a later sign-in in the same tab.
const MAX_AGE_MS = 10 * 60_000;

/**
 * The app and the hosted sign-in page share an origin but the OAuth redirect between them
 * cannot carry the button pressed. This tab remembers it; it only chooses the wording.
 */
export function rememberSignupIntent(signup: boolean): void {
  try {
    if (signup) window.sessionStorage.setItem(KEY, String(Date.now()));
    else window.sessionStorage.removeItem(KEY);
  } catch {
    // Without storage the page shows the usual sign-in, which also creates accounts.
  }
}

export function signupIntended(): boolean {
  try {
    const age = Date.now() - Number(window.sessionStorage.getItem(KEY) ?? Number.NaN);
    return age >= 0 && age < MAX_AGE_MS;
  } catch {
    return false;
  }
}
