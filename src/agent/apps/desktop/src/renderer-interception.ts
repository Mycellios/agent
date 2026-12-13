/**
 * The packaged renderer answers a whole URL scheme through `protocol.handle`, so
 * every request of that session, third-party frames included, is proxied by the
 * main process while it is installed. Pages outside the renderer (the hosted
 * sign-in at /oauth/consent and OAuth providers) must reach the network directly:
 * Cloudflare Turnstile rejects proxied challenge traffic (error 600010), so sign-in
 * could never pass human verification inside Desktop.
 */

/** Whether a top-level page belongs to the packaged renderer and may stay intercepted. */
export function keepsRendererInterception(pageUrl: string, webOrigin: string, basePath: string): boolean {
  let page: URL;
  try { page = new URL(pageUrl); } catch { return true; }
  // Pages without a network origin (about:blank, error pages) do not decide anything.
  if (page.protocol !== "http:" && page.protocol !== "https:") return true;
  if (page.origin !== webOrigin) return false;
  if (!basePath) return true;
  return page.pathname === basePath || page.pathname.startsWith(`${basePath}/`);
}

export interface RendererInterceptionTarget {
  handle(): void;
  unhandle(): void;
}

/**
 * Suspends the scheme handler while any tracked page is outside the renderer and
 * resumes it when every tracked page is back inside. `disable` is permanent: it is
 * the existing recovery that loads the official renderer from the network.
 */
export class RendererInterception {
  private readonly outside = new Set<number>();
  private handled = true;
  private disabled = false;

  constructor(
    private readonly target: RendererInterceptionTarget,
    private readonly webOrigin: string,
    private readonly basePath: string,
  ) {}

  get active() {
    return this.handled;
  }

  /** Record where a page is (or is about to be) and apply the resulting state. */
  observe(pageId: number, pageUrl: string) {
    if (keepsRendererInterception(pageUrl, this.webOrigin, this.basePath)) this.outside.delete(pageId);
    else this.outside.add(pageId);
    this.apply();
  }

  forget(pageId: number) {
    this.outside.delete(pageId);
    this.apply();
  }

  disable() {
    this.disabled = true;
    this.apply();
  }

  private apply() {
    const wanted = !this.disabled && this.outside.size === 0;
    if (wanted === this.handled) return;
    if (wanted) this.target.handle();
    else this.target.unhandle();
    this.handled = wanted;
  }
}
