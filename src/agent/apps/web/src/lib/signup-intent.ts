const KEY = "mycellios.auth.signup";

/**
 * The app and the hosted sign-in page share an origin but the OAuth redirect between them
 * cannot carry the button pressed. This tab remembers it; it only chooses the wording.
 */
export function rememberSignupIntent(signup: boolean): void {
  try {
    if (signup) window.sessionStorage.setItem(KEY, "1");
    else window.sessionStorage.removeItem(KEY);
  } catch {
    // Without storage the page shows the usual sign-in, which also creates accounts.
  }
}

export function signupIntended(): boolean {
  try {
    return window.sessionStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}
