// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { authClient } from "../lib/auth";
import type { AuthCapabilities } from "../lib/auth-capabilities";
import { fetchAuthCapabilities } from "../lib/auth-capabilities";
import { rememberSignupIntent, signupIntended } from "../lib/signup-intent";
import { AuthPage, PasswordResetPage } from "./Auth";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (strings: TemplateStringsArray | { message: string }, ...values: unknown[]) =>
      "message" in strings
        ? strings.message
        : strings.reduce((text, part, index) => text + part + (values[index] ?? ""), ""),
  }),
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@mycellios/ui-web", () => ({
  BotAvatar: () => <span aria-hidden="true" data-testid="auth-avatar" />,
  Button: ({
    children,
    variant,
    size,
    ...props
  }: React.ComponentProps<"button"> & { variant?: string; size?: string }) => (
    <button data-variant={variant ?? "default"} data-size={size} {...props}>
      {children}
    </button>
  ),
  Input: (props: React.ComponentProps<"input">) => <input {...props} />,
  InputOTP: ({
    maxLength,
    onChange,
    onComplete,
    children: _children,
    ...props
  }: Omit<React.ComponentProps<"input">, "onChange"> & {
    onChange: (value: string) => void;
    onComplete?: (value: string) => void;
  }) => (
    <input
      {...props}
      data-otp=""
      onChange={(event) => {
        onChange(event.target.value);
        if (event.target.value.length === maxLength) onComplete?.(event.target.value);
      }}
    />
  ),
  InputOTPGroup: () => null,
  InputOTPSlot: () => null,
  Label: ({ children, htmlFor, ...props }: React.ComponentProps<"label">) => (
    <label htmlFor={htmlFor} {...props}>
      {children}
    </label>
  ),
}));
vi.mock("../lib/auth-capabilities", () => ({ fetchAuthCapabilities: vi.fn() }));
vi.mock("../lib/auth", () => ({
  authClient: {
    signIn: { social: vi.fn(async () => ({})), email: vi.fn(), emailOtp: vi.fn() },
    signUp: { email: vi.fn() },
    resetPassword: vi.fn(),
    emailOtp: { sendVerificationOtp: vi.fn() },
  },
}));
const capabilities: AuthCapabilities = {
  passwordAuth: false,
  sso: { name: "Example", availability: "unavailable" },
  passwordReset: false,
  resetUrl: null,
};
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete window.mycelliosDesktop;
});
async function render(mode: "in" | "up" | "forgot" = "in", entry = "/") {
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/" element={<AuthPage mode={mode} />} />
          <Route path="/app" element={<p>App</p>} />
          <Route path="/onboarding" element={<p>Onboarding</p>} />
        </Routes>
      </MemoryRouter>,
    ),
  );
}
async function enter(input: Element | null, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function button(text: string) {
  return [...host.querySelectorAll("button")].find((button) => button.textContent === text)!;
}
async function submit() {
  await act(async () => {
    host.querySelector("form")!.requestSubmit();
  });
}
it.each(["in", "up", "forgot"] as const)(
  "uses the shared Mycellios identity flow automatically on %s",
  async (mode) => {
    vi.mocked(fetchAuthCapabilities).mockResolvedValue({
      ...capabilities,
      passwordAuth: false,
      mycelliosAccount: true,
      sso: { name: "Mycellios", availability: "available" },
    });
    vi.mocked(authClient.signIn.social).mockResolvedValue({
      data: null,
      error: { message: "Unavailable", status: 503, statusText: "Unavailable" },
    });
    await render(mode);
    expect(authClient.signIn.social).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ provider: "oidc", disableRedirect: false }),
    );
    expect(host.querySelector('input[type="password"]')).toBeNull();
    // A failed central redirect stays recoverable instead of looping.
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    const retry = [...host.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Continue with Mycellios"),
    )!;
    await act(async () => retry.click());
    expect(authClient.signIn.social).toHaveBeenCalledTimes(2);
  },
);

it("starts only one delayed sign-in per manual retry after a rejected central callback", async () => {
  vi.mocked(fetchAuthCapabilities).mockResolvedValue({
    ...capabilities,
    passwordAuth: false,
    mycelliosAccount: true,
    sso: { name: "Mycellios", availability: "available" },
  });
  await render("in", "/?error=access_denied");
  expect(authClient.signIn.social).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(host.textContent).toContain("Continue with Mycellios");

  let fail!: () => void;
  vi.mocked(authClient.signIn.social)
    .mockReturnValueOnce(
      new Promise<never>((_, reject) => {
        fail = () => reject(new Error("offline"));
      }),
    )
    .mockRejectedValueOnce(new Error("offline"));
  await act(async () => button("Continue with Mycellios").click());
  // Clearing the callback error renders the launch screen while the request is still pending.
  expect(authClient.signIn.social).toHaveBeenCalledOnce();
  expect(host.querySelector('[role="status"]')).not.toBeNull();
  await act(async () => fail());
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  await act(async () => button("Continue with Mycellios").click());
  expect(authClient.signIn.social).toHaveBeenCalledTimes(2);
});

it("starts first-party Desktop login in the main window without an intermediate button", async () => {
  window.mycelliosDesktop = {} as NonNullable<Window["mycelliosDesktop"]>;
  vi.mocked(fetchAuthCapabilities).mockResolvedValue({
    ...capabilities,
    passwordAuth: false,
    mycelliosAccount: true,
    sso: { name: "Mycellios", availability: "available" },
  });
  vi.mocked(authClient.signIn.social).mockResolvedValue({ data: { url: "https://www.mycellios.com/agent/auth/v1/oauth/authorize", redirect: true }, error: null });
  const open = vi.spyOn(window, "open");
  await render();
  expect(authClient.signIn.social).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ provider: "oidc", disableRedirect: false }));
  expect(open).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("Continue with Mycellios");
  expect(host.querySelector('[role="status"]')).not.toBeNull();
});

it("keeps a failed first-party Desktop sign-in retryable without repeatedly opening login", async () => {
  window.mycelliosDesktop = {} as NonNullable<Window["mycelliosDesktop"]>;
  vi.mocked(fetchAuthCapabilities).mockResolvedValue({ ...capabilities, mycelliosAccount: true, sso: { name: "Mycellios", availability: "available" } });
  vi.mocked(authClient.signIn.social).mockResolvedValue({ data: null, error: { message: "Unavailable", status: 503, statusText: "Unavailable" } });
  const open = vi.spyOn(window, "open");
  await render();
  expect(authClient.signIn.social).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent?.includes("Continue with Mycellios"))!.click());
  expect(authClient.signIn.social).toHaveBeenCalledTimes(2);
  expect(open).not.toHaveBeenCalled();
});

it.each(["in", "up", "forgot"] as const)(
  "stays blank while capabilities load on %s",
  async (mode) => {
    vi.mocked(fetchAuthCapabilities).mockReturnValue(new Promise(() => undefined));
    await render(mode);
    expect(host.querySelector("input")).toBeNull();
    expect(host.textContent).toBe("");
    expect(host.querySelector("form")).toBeNull();
  },
);
it.each(["in", "up"] as const)("offers SSO and hides credentials on %s", async (mode) => {
  vi.mocked(fetchAuthCapabilities).mockResolvedValue(capabilities);
  await render(mode);
  expect(host.textContent).toContain("Continue with Example");
  expect(host.querySelector("input")).toBeNull();
  // Desktop readiness depends on this marker when SSO is the only option.
  expect(host.querySelector('[data-mycellios-surface="auth"]')).not.toBeNull();
  const sso = host.querySelector("button")!;
  expect(sso.dataset.variant).toBe("default");
  expect(sso.className).toContain("w-full");
});
it("retries failed capabilities without exposing a password form", async () => {
  vi.mocked(fetchAuthCapabilities)
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce(capabilities);
  await render();
  expect(host.textContent).toContain("Could not load sign-in options");
  expect(host.querySelector("input")).toBeNull();
  expect(host.querySelector('[data-mycellios-surface="auth"]')).not.toBeNull();
  const retry = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Retry",
  )!;
  await act(async () => retry.click());
  expect(fetchAuthCapabilities).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("Continue with Example");
});
it.each(["in", "up"] as const)("puts quiet SSO below the primary action on %s", async (mode) => {
  vi.mocked(fetchAuthCapabilities).mockResolvedValue({ ...capabilities, passwordAuth: true });
  await render(mode);
  const email = host.querySelector('input[name="email"]')!;
  const password = host.querySelector('input[type="password"]')!;
  const submit = host.querySelector('button[type="submit"]')!;
  const sso = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Continue with Example",
  )!;
  for (const [first, second] of [
    [email, password],
    [password, submit],
    [submit, sso],
  ] as const) {
    expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  expect(submit.getAttribute("data-variant")).toBe("default");
  expect(sso.dataset.variant).toBe("link");
  expect(sso.dataset.size).toBe("sm");
});

it("hides SSO in password recovery", async () => {
  vi.mocked(fetchAuthCapabilities).mockResolvedValue({ ...capabilities, passwordAuth: true });
  await render("forgot");
  expect(host.textContent).not.toContain("Continue with Example");
});

it("selects a non-redirecting SSO request on desktop", async () => {
  vi.spyOn(window, "open").mockReturnValue({ close: vi.fn() } as unknown as Window);
  window.mycelliosDesktop = {} as NonNullable<Window["mycelliosDesktop"]>;
  vi.mocked(fetchAuthCapabilities).mockResolvedValue(capabilities);
  vi.mocked(authClient.signIn.social).mockResolvedValue({
    data: null,
    error: { message: "Unavailable", status: 503, statusText: "Unavailable" },
  });
  await render();
  const button = Array.from(host.querySelectorAll("button")).find((button) =>
    button.textContent?.includes("Continue with"),
  );
  expect(button).toBeDefined();
  await act(async () => button!.click());
  expect(authClient.signIn.social).toHaveBeenCalledWith(
    expect.objectContaining({ provider: "oidc", disableRedirect: true }),
  );
});

it("keeps SSO available for retry while an authorization request is pending", async () => {
  vi.mocked(fetchAuthCapabilities).mockResolvedValue(capabilities);
  vi.mocked(authClient.signIn.social).mockReturnValue(new Promise(() => undefined));
  await render();
  const button = Array.from(host.querySelectorAll("button")).find((button) =>
    button.textContent?.includes("Continue with"),
  )!;
  await act(async () => button.click());
  expect(button.disabled).toBe(false);
  await act(async () => button.click());
  expect(authClient.signIn.social).toHaveBeenCalledTimes(2);
});

const codeCapabilities: AuthCapabilities = {
  ...capabilities,
  sso: null,
  passwordAuth: true,
  emailCode: true,
};

it.each(["up", "in"] as const)(
  "submits %s once, allows a retry after failure and blocks entry duplicates",
  async (mode) => {
    vi.mocked(fetchAuthCapabilities).mockResolvedValue({ ...codeCapabilities, emailCode: false });
    const request = vi.mocked(mode === "up" ? authClient.signUp.email : authClient.signIn.email);
    request
      .mockRejectedValueOnce(new TypeError("offline"))
      .mockResolvedValue({ data: {}, error: null } as never);
    await render(mode);
    await enter(host.querySelector('input[name="email"]'), "person@example.invalid");
    await enter(host.querySelector('input[type="password"]'), "example-password");
    const twice = () =>
      act(async () => {
        const form = host.querySelector("form")!;
        form.requestSubmit();
        form.requestSubmit();
      });
    await twice();
    expect(request).toHaveBeenCalledOnce();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Could not reach the server");
    await twice();
    await twice();
    expect(request).toHaveBeenCalledTimes(2);
    expect(button("Working…").disabled).toBe(true);
  },
);

it("uses the reset link only once even on two submissions in the same event", async () => {
  vi.mocked(authClient.resetPassword).mockResolvedValue({ data: {}, error: null } as never);
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/reset-password?token=example"]}>
        <PasswordResetPage />
      </MemoryRouter>,
    ),
  );
  for (const field of host.querySelectorAll('input[type="password"]'))
    await enter(field, "example-password");
  await act(async () => {
    const form = host.querySelector("form")!;
    form.requestSubmit();
    form.requestSubmit();
  });
  expect(authClient.resetPassword).toHaveBeenCalledOnce();
});

it("signs in with an emailed code when the password is blank", async () => {
  vi.mocked(fetchAuthCapabilities).mockResolvedValue(codeCapabilities);
  vi.mocked(authClient.emailOtp.sendVerificationOtp).mockResolvedValue({
    data: { success: true },
    error: null,
  } as never);
  vi.mocked(authClient.signIn.emailOtp).mockResolvedValue({ data: {}, error: null } as never);
  await render();
  await enter(host.querySelector('input[name="email"]'), " person@example.com ");
  expect(host.querySelector('button[type="submit"]')!.textContent).toBe("Continue");
  await submit();
  expect(authClient.emailOtp.sendVerificationOtp).toHaveBeenCalledWith({
    email: "person@example.com",
    type: "sign-in",
  });
  expect(host.querySelector("h1")!.textContent).toBe("Check your email");
  const code = host.querySelector('input[aria-label="Code"]')!;
  expect(code.getAttribute("autocomplete")).toBe("one-time-code");
  await enter(code, "123456");
  expect(authClient.signIn.emailOtp).toHaveBeenCalledWith({
    email: "person@example.com",
    otp: "123456",
    name: undefined,
  });
  // The session refetch moves a signed-in user on; until then the form stays busy.
  expect(button("Working…").disabled).toBe(true);
});

it("names a new account and keeps the email when going back from the code", async () => {
  vi.mocked(fetchAuthCapabilities).mockResolvedValue(codeCapabilities);
  vi.mocked(authClient.emailOtp.sendVerificationOtp).mockResolvedValue({
    data: { success: true },
    error: null,
  } as never);
  vi.mocked(authClient.signIn.emailOtp)
    .mockResolvedValueOnce({
      data: null,
      error: { code: "INVALID_OTP", message: "Invalid OTP", status: 400, statusText: "" },
    } as never)
    .mockResolvedValueOnce({ data: {}, error: null } as never);
  await render("up");
  await enter(host.querySelector('input[name="name"]'), "Ada");
  await enter(host.querySelector('input[name="email"]'), "ada@example.com");
  await submit();
  await enter(host.querySelector('input[aria-label="Code"]'), "111111");
  expect(host.querySelector('[role="alert"]')!.textContent).toBe("Invalid code");
  await act(async () => button("Back").click());
  expect(host.querySelector<HTMLInputElement>('input[name="email"]')!.value).toBe(
    "ada@example.com",
  );
  await submit();
  expect(authClient.emailOtp.sendVerificationOtp).toHaveBeenCalledTimes(2);
  await enter(host.querySelector('input[aria-label="Code"]'), "222222");
  expect(authClient.signIn.emailOtp).toHaveBeenLastCalledWith({
    email: "ada@example.com",
    otp: "222222",
    name: "Ada",
  });
  // The session refetch moves a signed-in user on; until then the form stays busy.
  expect(button("Working…").disabled).toBe(true);
});

it("sends the code on the first Continue but never submits an unfinished code", async () => {
  vi.mocked(fetchAuthCapabilities).mockResolvedValue(codeCapabilities);
  vi.mocked(authClient.emailOtp.sendVerificationOtp).mockResolvedValue({
    data: { success: true },
    error: null,
  } as never);
  await render();
  await enter(host.querySelector('input[name="email"]'), "person@example.com");
  expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
  await submit();
  expect(authClient.emailOtp.sendVerificationOtp).toHaveBeenCalledTimes(1);
  const continueButton = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(continueButton.disabled).toBe(true);
  await submit();
  await enter(host.querySelector('input[aria-label="Code"]'), "12345");
  expect(continueButton.disabled).toBe(true);
  await submit();
  expect(authClient.signIn.emailOtp).not.toHaveBeenCalled();
  expect(authClient.emailOtp.sendVerificationOtp).toHaveBeenCalledTimes(1);
});

it("signs in with a typed password and emails a code when it is blank", async () => {
  vi.mocked(fetchAuthCapabilities).mockResolvedValue(codeCapabilities);
  vi.mocked(authClient.signIn.email).mockResolvedValue({ data: {}, error: null } as never);
  await render();
  const password = host.querySelector<HTMLInputElement>('input[type="password"]')!;
  expect(password.required).toBe(false);
  expect(host.querySelector('button[type="submit"]')!.textContent).toBe("Continue");
  expect(host.textContent).not.toContain("Use password");
  await enter(host.querySelector('input[name="email"]'), "person@example.com");
  await enter(password, "example-password");
  expect(host.querySelector('button[type="submit"]')!.textContent).toBe("Sign in");
  await submit();
  expect(authClient.signIn.email).toHaveBeenCalledWith({
    email: "person@example.com",
    password: "example-password",
  });
  expect(authClient.emailOtp.sendVerificationOtp).not.toHaveBeenCalled();
});

it("leaves the password form unchanged without email codes", async () => {
  vi.mocked(fetchAuthCapabilities).mockResolvedValue({ ...codeCapabilities, emailCode: false });
  await render();
  expect(host.querySelector('input[type="password"]')).not.toBeNull();
  expect(host.querySelector<HTMLInputElement>('input[type="password"]')!.required).toBe(true);
  expect(host.querySelector('button[type="submit"]')!.textContent).toBe("Sign in");
});

it("keeps first-party sign-in on the shared launch screen and retries if it stalls", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    vi.mocked(fetchAuthCapabilities).mockResolvedValue({
      ...capabilities,
      passwordAuth: false,
      mycelliosAccount: true,
      sso: { name: "Mycellios", availability: "available" },
    });
    vi.mocked(authClient.signIn.social).mockReturnValue(new Promise(() => undefined));
    await render();
    expect(host.querySelector(".brand-launch-mark.is-busy")).not.toBeNull();
    expect(host.querySelector(".brand-launch-status")?.textContent).toBe("Signing in…");
    expect(host.textContent).not.toContain("Continue with Mycellios");
    await act(async () => {
      vi.advanceTimersByTime(8000);
    });
    expect(host.textContent).toContain("This is taking a while.");
    await act(async () => button("Retry").click());
    expect(authClient.signIn.social).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it.each([["up", true], ["in", false]] as const)("tells the hosted page whether the visitor chose to create an account (%s)", async (mode, expected) => {
  vi.mocked(fetchAuthCapabilities).mockResolvedValue({
    ...capabilities, mycelliosAccount: true, sso: { name: "Mycellios", availability: "available" },
  });
  sessionStorage.clear();
  if (!expected) rememberSignupIntent(true);
  await render(mode);
  expect(authClient.signIn.social).toHaveBeenCalledTimes(1);
  expect(signupIntended()).toBe(expected);
});
