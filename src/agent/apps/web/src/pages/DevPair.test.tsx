// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://www.mycellios.com/agent/app?dev-pair=1&userCode=BADCODE1"}
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { authClient } from "../lib/auth";
import { DevPairPage } from "./DevPair";

vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ i18n: { locale: "es" } }) }));
vi.mock("@mycellios/ui-web", () => ({
  Button: (props: ComponentProps<"button">) => <button {...props} />,
  Input: (props: ComponentProps<"input">) => <input {...props} />,
  Label: ({ children, htmlFor }: ComponentProps<"label">) => (
    <label htmlFor={htmlFor}>{children}</label>
  ),
}));
vi.mock("./Auth", () => ({
  submitClass: "",
  AuthFrame: ({ children }: ComponentProps<"form">) => <form>{children}</form>,
}));
vi.mock("../lib/auth", () => ({
  authClient: { getSession: vi.fn(), signIn: { social: vi.fn() } },
}));

const account = { id: "one", email: "owner@example.test" };
const fetchMock = vi.fn();
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  sessionStorage.clear();
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetchMock);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(authClient.getSession).mockResolvedValue({ data: { user: account } } as never);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function openPage(enabled: unknown = true) {
  fetchMock.mockResolvedValueOnce(Response.json({ enabled }));
  await act(async () => root.render(<DevPairPage account={account} />));
}

async function enter(value: string) {
  const input = host.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("requires explicit enablement and never offers pairing inside Desktop", async () => {
  await openPage("true");
  expect(host.querySelector("input")).toBeNull();
  vi.stubGlobal("mycelliosDesktop", {});
  await act(async () => host.querySelector("button")!.click());
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(host.querySelector("input")).toBeNull();
});

it.each(["approve", "deny"])(
  "requires a manual code, explicit %s and a positive receipt",
  async (action) => {
    await openPage();
    expect(host.textContent).toContain(account.email);
    expect(host.querySelector("input")!.value).toBe("");
    const button = host.querySelectorAll("button")[action === "approve" ? 0 : 1]!;
    await enter("1234!BCD");
    expect(button.disabled).toBe(true);
    await enter("abcd1234");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValueOnce(Response.json({ ok: "true" }));
    await act(async () => button.click());
    expect(host.querySelector("[role=alert]")).toBeTruthy();
    expect(fetchMock).toHaveBeenLastCalledWith(
      `/agent/api/auth/dev-pair/${action}`,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ userCode: "ABCD1234" }),
        redirect: "error",
      }),
    );
    fetchMock.mockResolvedValueOnce(Response.json({ ok: true }));
    await act(async () => button.click());
    expect(host.querySelector("[role=status]")?.textContent).toContain(
      action === "approve" ? "autorizado" : "denegado",
    );
    expect(host.querySelector("input")).toBeNull();
  },
);

it.each(["changed", "expired", "stale"])(
  "requires fresh OIDC after a %s session without replaying a decision",
  async (reason) => {
    await openPage();
    await enter("ABCD1234");
    if (reason === "changed")
      vi.mocked(authClient.getSession).mockResolvedValue({
        data: { user: { id: "two" } },
      } as never);
    else if (reason === "stale")
      fetchMock.mockResolvedValueOnce(
        Response.json({ code: "REAUTHENTICATION_REQUIRED" }, { status: 403 }),
      );
    else fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await act(async () => host.querySelector("button")!.click());
    expect(host.querySelector("input")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(reason === "changed" ? 1 : 2);
    await act(async () => host.querySelector("button")!.click());
    expect(host.textContent).toContain("No se pudo confirmar");
    expect(authClient.signIn.social).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "oidc",
        additionalData: { reauthenticate: true, devPairing: true },
        callbackURL: expect.stringMatching(/\/app\?dev-pair=1$/),
      }),
    );
  },
);

it("returns to ordinary login when Agent expires before reauthentication", async () => {
  await openPage();
  await enter("ABCD1234");
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await act(async () => host.querySelector("button")!.click());
  const replace = vi.fn();
  const tab = Object.create(window);
  Object.defineProperty(tab, "location", { value: { replace } });
  vi.stubGlobal("window", tab);
  vi.mocked(authClient.signIn.social).mockResolvedValue({ error: { status: 401 } } as never);
  await act(async () => host.querySelector("button")!.click());
  expect(replace).toHaveBeenCalledWith(expect.stringMatching(/\/sign-in\?next=dev-pair$/));
});

it("explains a failed callback without asking for the code again", async () => {
  const original = window.location.href;
  try {
    history.replaceState({}, "", "/agent/app?dev-pair=1&error=access_denied");
    await openPage();
    expect(host.querySelector("[role=alert]")?.textContent).toContain("No se pudo confirmar");
    expect(host.querySelector("input")).toBeNull();
  } finally {
    history.replaceState({}, "", original);
  }
});
