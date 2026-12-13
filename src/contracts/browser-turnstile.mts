type Turnstile = {
  render(element: HTMLElement, options: {
    sitekey: string;
    appearance: "interaction-only";
    size?: TurnstileSize;
    "response-field": false;
    "before-interactive-callback"?: () => void;
    "after-interactive-callback"?: () => void;
    callback: (token: string) => void;
    "expired-callback": () => void;
    "timeout-callback": () => void;
    "unsupported-callback": () => void;
    "error-callback": () => true;
  }): string;
  remove(id: string): void;
};

/** "flexible" fills its container (at least 300 px), so it lines up with full-width fields. */
export type TurnstileSize = "normal" | "flexible";

export interface TurnstileDisplay {
  size?: TurnstileSize;
  /** True while Cloudflare shows an interactive challenge, false once it is hidden again. */
  onInteractive?: (visible: boolean) => void;
}

const scriptUrl = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const verificationWaitMs = 20_000;
let loading: Promise<Turnstile> | undefined;

function loadTurnstile(): Promise<Turnstile> {
  const browser = window as Window & { turnstile?: Turnstile };
  if (browser.turnstile) return Promise.resolve(browser.turnstile);
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = scriptUrl;
    script.async = true;
    const timer = window.setTimeout(fail, 10_000);
    function fail() {
      window.clearTimeout(timer);
      script.remove();
      reject(new Error("Turnstile unavailable"));
    }
    script.onload = () => {
      window.clearTimeout(timer);
      if (browser.turnstile) resolve(browser.turnstile);
      else fail();
    };
    script.onerror = fail;
    document.head.append(script);
  }).catch((error: unknown) => {
    loading = undefined;
    throw error;
  });
  return loading;
}

export function mountTurnstile(
  element: HTMLElement,
  sitekey: string,
  onToken: (token: string) => void,
  onError: () => void,
  display: TurnstileDisplay = {},
): () => void {
  const { size, onInteractive } = display;
  let active = true;
  let dispose: (() => void) | undefined;
  let failureShown = false;
  const verificationTimer = window.setTimeout(reportFailure, verificationWaitMs);

  function reportFailure() {
    window.clearTimeout(verificationTimer);
    if (!active || failureShown) return;
    failureShown = true;
    onToken("");
    onError();
  }

  void loadTurnstile().then((turnstile) => {
    if (!active) return;
    const id = turnstile.render(element, {
      sitekey,
      appearance: "interaction-only",
      ...(size ? { size } : {}),
      ...(onInteractive ? {
        "before-interactive-callback": () => { if (active) onInteractive(true); },
        "after-interactive-callback": () => { if (active) onInteractive(false); },
      } : {}),
      "response-field": false,
      callback: (token) => {
        if (!active) return;
        window.clearTimeout(verificationTimer);
        failureShown = false;
        onToken(token);
      },
      "expired-callback": reportFailure,
      "timeout-callback": reportFailure,
      "unsupported-callback": reportFailure,
      "error-callback": () => {
        reportFailure();
        return true;
      },
    });
    dispose = () => turnstile.remove(id);
  }).catch(reportFailure);
  return () => {
    active = false;
    window.clearTimeout(verificationTimer);
    dispose?.();
  };
}

export function captchaPayload(
  siteKey: string | undefined,
  token: string | undefined,
): Record<string, { captcha_token: string }> {
  if (!siteKey) return {};
  if (!token) throw new Error("Human verification is required.");
  return { gotrue_meta_security: { captcha_token: token } };
}
