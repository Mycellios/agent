// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { authClient } from "../lib/auth";
import { clearSpaceSelection } from "../lib/rpc";
import { QaSignInPage } from "./QaSignIn";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.reduce((text, part, index) => text + part + (values[index] ?? ""), ""),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@mycellios/ui-web", () => ({
  Button: ({
    children,
    size: _size,
    ...props
  }: React.ComponentProps<"button"> & { size?: string }) => <button {...props}>{children}</button>,
  Input: (props: React.ComponentProps<"input">) => <input {...props} />,
  Label: ({ children, htmlFor, ...props }: React.ComponentProps<"label">) => (
    <label htmlFor={htmlFor} {...props}>
      {children}
    </label>
  ),
}));
vi.mock("./Auth", () => ({
  submitClass: "",
  AuthFrame: ({
    children,
    onSubmit,
  }: {
    children: ReactNode;
    onSubmit: (event: React.FormEvent) => void;
  }) => <form onSubmit={onSubmit}>{children}</form>,
}));
vi.mock("../lib/auth", () => ({
  authClient: { $fetch: vi.fn(), $store: { notify: vi.fn() } },
}));
vi.mock("../lib/rpc", () => ({ clearSpaceSelection: vi.fn() }));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function enter(selector: string, value: string) {
  const input = host.querySelector(selector);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function signIn() {
  await act(async () => root.render(<QaSignInPage />));
  await enter("[data-qa=qa-sign-in-email]", " qa@example.test ");
  await enter("[data-qa=qa-sign-in-password]", "p".repeat(64));
  await act(async () => host.querySelector("form")!.requestSubmit());
}

it("posts only to the release QA path and refreshes the session on success", async () => {
  vi.mocked(authClient.$fetch).mockResolvedValue({
    data: { redirect: false },
    error: null,
  } as never);
  await signIn();
  expect(authClient.$fetch).toHaveBeenCalledExactlyOnceWith("/sign-in/qa-password", {
    method: "POST",
    body: { email: "qa@example.test", password: "p".repeat(64) },
  });
  expect(clearSpaceSelection).toHaveBeenCalled();
  expect(authClient.$store.notify).toHaveBeenCalledWith("$sessionSignal");
  expect(host.querySelector("[role=alert]")).toBeNull();
});

it("shows a rejection without refreshing the session", async () => {
  vi.mocked(authClient.$fetch).mockResolvedValue({
    data: null,
    error: { status: 401, code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" },
  } as never);
  await signIn();
  expect(authClient.$store.notify).not.toHaveBeenCalled();
  expect(host.querySelector("[data-qa=qa-sign-in-error]")).not.toBeNull();
  expect((host.querySelector("[data-qa=qa-sign-in-submit]") as HTMLButtonElement).disabled).toBe(
    false,
  );
});
