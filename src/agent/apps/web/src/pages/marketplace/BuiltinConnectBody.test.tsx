// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    i18n: { locale: "en" },
    t: (parts: TemplateStringsArray, ...values: unknown[]) => parts.reduce((out, part, index) => out + part + (values[index] ?? ""), ""),
  }),
  Trans: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
import { BuiltinConnectBody } from "./BuiltinConnectBody";
import { BUILTIN_INTEGRATIONS, type BuiltinIntegration } from "./builtin-integrations";

const app = (slug: string) => BUILTIN_INTEGRATIONS.find(entry => entry.slug === slug) as BuiltinIntegration;
let root: ReturnType<typeof createRoot> | undefined;
let host: HTMLDivElement;
afterEach(() => { if (root) act(() => root!.unmount()); root = undefined; host?.remove(); });
type Props = Partial<Parameters<typeof BuiltinConnectBody>[0]>;
function mount(slug: string, props: Props = {}) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const handlers = { onKeyChange: vi.fn(), onSignIn: vi.fn(), onSubmitKey: vi.fn() };
  act(() => root!.render(<BuiltinConnectBody app={app(slug)} busy={false} signingIn={false} appKey="" error={null} {...handlers} {...props} />));
  return handlers;
}
const buttons = () => [...host.querySelectorAll("button")];

it("puts the Composio sign-in first and keeps the key behind an alternative", () => {
  const { onSignIn } = mount("composio-connect");
  const all = buttons();
  expect(all[0]!.textContent).toBe("Sign in with Composio");
  expect(all[0]!.getAttribute("data-testid")).toBe("builtin-sign-in");
  const alternative = all.find(button => button.textContent?.includes("Use an API key instead"));
  expect(alternative).toBeTruthy();
  expect(all.indexOf(alternative!)).toBeGreaterThan(0);
  // The key field lives inside the alternative, after the primary action in document order.
  const input = host.querySelector('input[type="password"]')!;
  expect(all[0]!.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(host.querySelector('[data-testid="builtin-key-disclosure"]')!.contains(input)).toBe(true);
  act(() => all[0]!.click());
  expect(onSignIn).toHaveBeenCalledTimes(1);
});

it("explains Composio in plain words and answers the key question", () => {
  mount("composio-connect");
  const text = host.textContent ?? "";
  expect(text).toContain("more than 1,000 other apps");
  expect(text).toContain("How it works");
  expect(text).toContain("Common questions");
  expect(text).toContain("Where do I find my ck_ key?");
  expect(text).toContain("Settings → Sessions & API Key");
  const links = [...host.querySelectorAll("a")].map(link => link.getAttribute("href"));
  expect(links).toEqual(["https://docs.composio.dev/docs/composio-connect", "https://docs.composio.dev/docs"]);
  for (const link of host.querySelectorAll("a")) expect(link.getAttribute("rel")).toContain("noopener");
  expect(text).toContain("Checked on Dec 11, 2026");
});

it("starts a new chat with an example request when a Mico can receive it", () => {
  const onStartChat = vi.fn();
  mount("composio-connect", { onStartChat });
  const chips = [...host.querySelectorAll('[data-testid="integration-prompts"] button')];
  expect(chips.map(chip => chip.textContent)).toEqual([
    "Summarize my unread email and draft replies to the urgent ones.",
    "Post a summary of this pull request to the team channel.",
    "Which apps and actions can you use through Composio?",
  ]);
  act(() => (chips[1] as HTMLButtonElement).click());
  expect(onStartChat).toHaveBeenCalledWith("Post a summary of this pull request to the team channel.");
});

it("only lists the example requests when nothing can start a chat", () => {
  mount("composio-connect");
  const box = host.querySelector('[data-testid="integration-prompts"]')!;
  expect(box.querySelectorAll("button")).toHaveLength(0);
  expect(box.textContent).toContain("Which apps and actions can you use through Composio?");
});

it("disables everything while connecting and reports an error", () => {
  mount("composio-connect", { busy: true, signingIn: true, error: "Could not connect" });
  expect(host.querySelector('[data-testid="builtin-sign-in"]')!.textContent).toBe("Connecting…");
  expect((host.querySelector('[data-testid="builtin-sign-in"]') as HTMLButtonElement).disabled).toBe(true);
  expect(host.querySelector('[role="alert"]')!.textContent).toBe("Could not connect");
});

it("shows the key form directly for key-only apps and nothing extra without a guide", () => {
  mount("github");
  expect(host.querySelector('[data-testid="builtin-sign-in"]')).toBeNull();
  expect(host.querySelector('[data-testid="builtin-key-disclosure"]')).toBeNull();
  expect(host.querySelector('input[type="password"]')).toBeTruthy();
  expect(host.querySelector('[data-testid="integration-guide"]')).toBeNull();
  expect(host.querySelector('[data-testid="integration-prompts"]')).toBeNull();
});

it("gives posting apps a short guide that never claims access for a Mico", () => {
  mount("buffer");
  const text = host.textContent ?? "";
  expect(text).toContain("Lets a Mico work with your Buffer account");
  expect(text).toContain("Adding Buffer here does not give any Mico access");
  // The only link is the provider's own website, named as a source.
  expect([...host.querySelectorAll("a")].map(link => link.getAttribute("href"))).toEqual(["https://buffer.com"]);
});

it("leaves the summary, guide and example requests out when the app page already shows them", () => {
  mount("composio-connect", { withGuide: false, onStartChat: vi.fn() });
  expect(host.querySelector('[data-testid="builtin-sign-in"]')).toBeTruthy();
  expect(host.querySelector('[data-testid="integration-guide"]')).toBeNull();
  expect(host.querySelector('[data-testid="integration-prompts"]')).toBeNull();
  expect(host.textContent).not.toContain("more than 1,000 other apps");
  expect(host.querySelector('[data-testid="builtin-key-disclosure"]')).toBeTruthy();
});
