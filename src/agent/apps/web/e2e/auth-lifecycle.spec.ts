import type { Request } from "@playwright/test";
import { expect, test } from "@playwright/test";
import {
  captureScreenshot,
  completeOnboarding,
  openUserSettings,
  prepareSignedOutEntry,
  signup,
  signupThroughForm,
  useEnglishLocale,
} from "./helpers";

test("sign-up stays blank until session and sign-in options are ready", async ({
  page,
}, testInfo) => {
  await prepareSignedOutEntry(page);
  let releaseSession = () => {};
  let releaseCapabilities = () => {};
  const sessionReady = new Promise<void>((resolve) => {
    releaseSession = resolve;
  });
  const capabilitiesReady = new Promise<void>((resolve) => {
    releaseCapabilities = resolve;
  });
  await page.route("**/api/auth/get-session**", async (route) => {
    await sessionReady;
    await route.fulfill({ contentType: "application/json", body: "null" });
  });
  await page.route("**/api/auth/capabilities", async (route) => {
    await capabilitiesReady;
    await route.fulfill({
      json: { passwordAuth: true, sso: null, passwordReset: false, resetUrl: null },
    });
  });

  await page.goto("/sign-up");
  await expect(
    page.locator(
      '[data-rakazo-app-state="session-pending"]:not([data-startup-base]) .app-loading-mark',
    ),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Create account", exact: true })).toHaveCount(0);
  await captureScreenshot(page, testInfo, "signup-session-pending");

  const capabilitiesRequested = page.waitForRequest("**/api/auth/capabilities");
  releaseSession();
  await capabilitiesRequested;
  await expect(page.locator('[data-rakazo-app-state="ready"]')).toBeVisible();
  await expect(page.locator("#root")).toHaveText("");
  await captureScreenshot(page, testInfo, "signup-options-pending");

  releaseCapabilities();
  await expect(page.getByRole("heading", { name: "Create account", exact: true })).toBeVisible();
  await expect(page.getByLabel("Email", { exact: true })).toBeVisible();
  await captureScreenshot(page, testInfo, "signup-ready");

  const email = page.getByLabel("Email", { exact: true });
  const password = page.locator('input[autocomplete="new-password"]');
  const reveal = page.locator('[data-slot="input-reveal"] button');
  const foreground = await page.locator("form").evaluate((form) => getComputedStyle(form).color);
  await email.focus();
  await page.keyboard.press("Tab");
  await expect(password).toBeFocused();
  await expect(password).toHaveCSS("border-color", foreground);
  await page.keyboard.press("Tab");
  await expect(reveal).toBeFocused();
  await expect(reveal).toHaveCSS("background-color", foreground);
  await page.keyboard.press("Space");
  await expect(password).toHaveAttribute("type", "text");
  await page.keyboard.press("Enter");
  await expect(password).toHaveAttribute("type", "password");
  await page.keyboard.press("Shift+Tab");
  await expect(password).toBeFocused();
  await captureScreenshot(page, testInfo, "signup-keyboard");
});

for (const mode of ["sign-in", "sign-up", "sso-only"] as const) {
  test(`SSO is ${mode === "sso-only" ? "primary" : "secondary"} on ${mode}`, async ({
    page,
  }, testInfo) => {
    await prepareSignedOutEntry(page);
    await page.route("**/api/auth/capabilities", (route) =>
      route.fulfill({
        json: {
          passwordAuth: mode !== "sso-only",
          sso: { name: "Example", availability: "available" },
          passwordReset: false,
          resetUrl: null,
        },
      }),
    );
    await page.goto(mode === "sign-up" ? "/sign-up" : "/sign-in");
    const sso = page.getByRole("button", { name: "Continue with Example" });
    await expect(sso).toBeVisible();
    if (mode === "sso-only") {
      await expect(page.getByLabel("Email", { exact: true })).toHaveCount(0);
      await expect(sso).toHaveClass(/w-full/);
    } else {
      const submit = page.locator('button[type="submit"]');
      const primaryBounds = await submit.boundingBox();
      const ssoBounds = await sso.boundingBox();
      expect(ssoBounds!.y).toBeGreaterThan(primaryBounds!.y + primaryBounds!.height);
      await expect(sso).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    }
    await captureScreenshot(page, testInfo, `auth-${mode}-sso`);
  });
}

test("restricted signup waits for mailbox verification", async ({ page }, testInfo) => {
  await prepareSignedOutEntry(page);
  await page.route("**/api/auth/sign-up/email", (route) =>
    route.fulfill({
      json: { token: null, user: { id: "pending-user", emailVerified: false } },
    }),
  );
  await page.goto("/sign-up");
  await page.getByLabel("Name").fill("Pending User");
  await page.getByLabel("Email").fill("pending@example.test");
  await page.getByLabel("Password", { exact: true }).fill("password12");
  await page.getByRole("button", { name: "Create account", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await expect(page).toHaveURL(/\/sign-up\?verify=email$/);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await captureScreenshot(page, testInfo, "signup-verification-required");
  await page.getByRole("link", { name: "Back to sign in" }).click();
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
});

test.describe("touch sign-in", () => {
  test.use({ hasTouch: true });

  test("enlarged password field keeps touches outside the reveal button private", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await prepareSignedOutEntry(page);
    await page.addInitScript(() => localStorage.setItem("mycellios.interfaceSize", "200"));
    await page.goto("/sign-in");
    const field = page.locator('input[autocomplete^="current-password"]');
    const button = page.locator('[data-slot="input-reveal"] button');
    await expect(button).toBeVisible();
    await expect(page.locator('label[for="email"]')).toHaveCSS("position", "static");
    await button.scrollIntoViewIfNeeded();
    const bounds = await button.boundingBox();
    if (!bounds) throw new Error("Password toggle has no bounds");
    expect(bounds.width).toBeCloseTo(88);
    const x = bounds.x - 5;
    const y = bounds.y + bounds.height / 2;
    expect(
      await field.evaluate((element, p) => document.elementFromPoint(p.x, p.y) === element, {
        x,
        y,
      }),
    ).toBe(true);
    await page.touchscreen.tap(x, y);
    await expect(field).toBeFocused();
    await field.fill("test-only");
    await page.touchscreen.tap(x, y);
    await expect(field).toHaveAttribute("type", "password");
    await page.touchscreen.tap(bounds.x + 2, y);
    await expect(field).toHaveAttribute("type", "text");
    await page.touchscreen.tap(bounds.x + bounds.width - 2, y);
    await expect(field).toHaveAttribute("type", "password");
    await expect(field).toHaveValue("test-only");
  });

  test("enlarged email code keeps all six digits visible after a failed attempt", async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await prepareSignedOutEntry(page);
    await page.addInitScript(() => localStorage.setItem("mycellios.interfaceSize", "125"));
    await page.route("**/api/auth/capabilities", (route) =>
      route.fulfill({
        json: {
          passwordAuth: true,
          sso: null,
          emailCode: true,
          passwordReset: false,
          resetUrl: null,
        },
      }),
    );
    await page.route("**/api/auth/email-otp/send-verification-otp", (route) =>
      route.fulfill({ json: { success: true } }),
    );
    let attempts = 0;
    await page.route("**/api/auth/sign-in/email-otp", (route) => {
      attempts++;
      return route.fulfill({ status: 400, json: { code: "INVALID_OTP", message: "INVALID_OTP" } });
    });
    await page.goto("/sign-in");
    const email = page.getByLabel("Email", { exact: true });
    await email.tap();
    await email.fill("test@example.test");
    await page.keyboard.press("Enter");
    const input = page.locator('input[autocomplete="one-time-code"]');
    await input.waitFor();
    await page.evaluate(() => {
      document.documentElement.dir = "rtl";
    });
    await input.pressSequentially("156");
    await page.keyboard.press("Enter");
    await expect(page.locator('form button[type="submit"]')).toBeDisabled();
    expect(attempts).toBe(0);
    const cells = page.locator('[data-slot="input-otp-slot"]');
    const checkDigits = async () => {
      await expect(cells).toHaveCount(6);
      const edges = await cells.evaluateAll((slots) =>
        slots.map((cell) => {
          const { left, right } = cell.getBoundingClientRect();
          return { left, right };
        }),
      );
      let previous = 0;
      for (const { left, right } of edges) {
        expect(left).toBeGreaterThanOrEqual(previous - 0.5);
        expect(right).toBeGreaterThan(left);
        expect(right).toBeLessThanOrEqual(320);
        previous = right;
      }
    };
    await checkDigits();
    await input.pressSequentially("901");
    await expect(page.locator('form [role="alert"]')).toBeVisible();
    expect(attempts).toBe(1);
    await checkDigits();
    await captureScreenshot(page, testInfo, "enlarged-email-code-error");
  });

  test("signed-out root goes straight to sign-in on a narrow phone", async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await prepareSignedOutEntry(page);
    await page.goto("/");
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
    await expect(page.locator("body")).toHaveJSProperty("scrollWidth", 320);
    const password = page.locator('input[autocomplete^="current-password"]');
    const reveal = page.locator('[data-slot="input-reveal"] button');
    await expect(reveal).toHaveCSS("width", "44px");
    await expect(reveal).toHaveCSS("height", "44px");
    await reveal.tap({ position: { x: 2, y: 22 } });
    await expect(password).toHaveAttribute("type", "text");
    await reveal.tap({ position: { x: 22, y: 41 } });
    await expect(password).toHaveAttribute("type", "password");
    await password.tap({ position: { x: 12, y: 20 } });
    await expect(password).toBeFocused();
    await captureScreenshot(page, testInfo, "logged-out-sign-in-phone");
    await page.getByRole("link", { name: "Sign up", exact: true }).click();
    await expect(page).toHaveURL(/\/sign-up$/);
    await expect(page.getByRole("heading", { name: "Create account", exact: true })).toBeVisible();
  });
});

test("logout protects bot deep links and sign-in restores the session", async ({
  page,
}, testInfo) => {
  const stamp = Date.now();
  const email = `auth-lifecycle-${stamp}@mycellios.test`;
  const password = "password12";
  const userName = "Auth Lifecycle";

  await useEnglishLocale(page);
  await page.goto("/sign-up");
  await expect(page.getByLabel("Name")).toHaveAttribute("autocomplete", "name");
  await expect(page.getByLabel("Email")).toHaveAttribute("autocomplete", "username");
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute(
    "autocomplete",
    "new-password",
  );

  await signupThroughForm(page, email, password, userName);
  await completeOnboarding(page);

  await page.waitForURL(/\/app\/[^/]+$/);
  const protectedBotPath = new URL(page.url()).pathname;
  const composer = page.getByRole("combobox", { name: /^Message .+/ });
  await expect(composer).toBeVisible();
  const firstLabel = (await composer.getAttribute("aria-label"))!;
  const botName = firstLabel.slice("Message ".length);
  const rail = page.getByTestId("workspace-rail");
  await expect(rail.getByRole("button", { name: "Usage", exact: true })).toBeVisible();
  const quota = rail.getByRole("button", { name: "Usage · Subscription quota", exact: true });
  await quota.press("ArrowDown");
  await expect(page.getByTestId("provider-quota-panel")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("provider-quota-panel")).toBeHidden();
  await expect(quota).toBeFocused();
  const settings = await openUserSettings(page);
  await settings.getByTestId("settings-nav-profile").click();
  const signOut = settings.getByRole("button", { name: "Sign out", exact: true });
  await expect(signOut).toBeVisible();
  await expect(settings.getByText(email, { exact: true }).first()).toBeVisible();
  await captureScreenshot(page, testInfo, "36-account-menu");

  // A failed sign-out keeps the user in place and says so instead of silently bouncing back.
  await page.route("**/api/auth/sign-out", (route) => route.fulfill({ status: 500, body: "" }), {
    times: 1,
  });
  await signOut.click();
  await expect(
    settings.getByRole("alert").filter({ hasText: "Could not log out. Try again." }),
  ).toBeVisible();
  await expect(signOut).toBeEnabled();
  await expect(page.getByPlaceholder(firstLabel)).toBeVisible();
  await captureScreenshot(page, testInfo, "36-account-menu-logout-error");
  await page.unroute("**/api/auth/sign-out");

  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  // Sign-out usually overlaps a bot refresh that the server rejects; wait for every
  // refresh that started so an unhandled rejection would surface before the assertion.
  const refreshes: Promise<unknown>[] = [];
  const trackRefresh = (request: Request) => {
    if (request.url().includes("/rpc/spaces/list")) refreshes.push(request.response());
  };
  page.on("request", trackRefresh);
  await signOut.click();
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
  page.off("request", trackRefresh);
  await Promise.all(refreshes);
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 250)));
  expect(pageErrors).toEqual([]);
  await page.route("**/mobile/v1/guest/config", route => route.fulfill({ json: { enabled: false } }));
  await page.goto("/");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Sign up", exact: true }).click();
  await expect(page).toHaveURL(/\/sign-up$/);
  await expect(page.getByRole("heading", { name: "Create account", exact: true })).toBeVisible();
  await page.goto("/");
  await captureScreenshot(page, testInfo, "37-logged-out-sign-in");

  await page.goto(protectedBotPath);
  await page.waitForURL((url) => url.pathname === "/sign-in");
  await expect(page.getByRole("heading", { name: "Sign in", exact: true })).toBeVisible();
  await expect(page.getByText(botName, { exact: true })).toHaveCount(0);
  await expect(page.getByText(userName, { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Email")).toHaveAttribute("autocomplete", "username webauthn");
  await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute(
    "autocomplete",
    "current-password",
  );
  await captureScreenshot(page, testInfo, "38-protected-deep-link-sign-in");

  await page.getByPlaceholder("Your email address").fill(email);
  await page.getByPlaceholder("Password").fill("wrong-password12");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page
      .locator("form")
      .getByText(/invalid email or password|invalid credentials|incorrect password/i),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/sign-in$/);
  await captureScreenshot(page, testInfo, "39-invalid-credentials");

  await page.getByPlaceholder("Password").fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => url.pathname === protectedBotPath, {
    timeout: 20_000,
  });
  await expect(composer).toHaveAttribute("name", "chat-message");
  await expect(composer).toHaveAttribute("autocomplete", "off");
  await expect(composer).toHaveAttribute("aria-label", firstLabel);
  await openUserSettings(page);
  await expect(settings.getByText(userName, { exact: true }).first()).toBeVisible();
  await settings.getByRole("button", { name: "Close user settings" }).click();

  await composer.fill("line one");
  const heightBeforeNewline = await composer.evaluate((el) => el.getBoundingClientRect().height);
  await composer.press("Shift+Enter");
  await composer.type("line two");
  await expect(composer).toHaveValue("line one\nline two");
  const heightWithNewline = await composer.evaluate((el) => el.getBoundingClientRect().height);
  expect(heightWithNewline).toBeGreaterThan(heightBeforeNewline);

  await composer.press("Enter");
  const multilineMessage = page
    .getByTestId("transcript")
    .getByText("line one\nline two", { exact: true });
  await expect(multilineMessage).toBeVisible();
  await expect(multilineMessage).toHaveCSS("white-space", "pre-wrap");

  const message = "Fake composer regression check.";
  await composer.fill(message);
  // The transcript is optimistic; wait for the previous send to finish before
  // testing Enter again, just as the enabled Send control requires.
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await captureScreenshot(page, testInfo, "40-restored-auth-session");
  await composer.press("Enter");
  await expect(composer).toHaveValue("");
  // Scope to the transcript: the sidebar activity row can echo the same text.
  await expect(page.getByTestId("transcript").getByText(message, { exact: true })).toBeVisible();
});

test("changes and recovers an email password", async ({ page }, testInfo) => {
  const stamp = Date.now();
  const email = `password-recovery-${stamp}@mycellios.test`;
  const originalPassword = "password12";
  const changedPassword = "changed-password12";
  const resetPassword = "reset-password12";
  const userName = "Password Recovery";

  await signup(page, email, originalPassword, userName);
  await completeOnboarding(page);
  await page.waitForURL(/\/app\/[^/]+$/);

  // The desktop trigger opens search in a dialog, outside the credential form.
  await expect(page.getByTestId("sidebar-search")).toHaveAttribute("aria-haspopup", "dialog");
  await expect(page.locator('input[name="sidebar-search"]')).toHaveCount(0);

  const settings = await openUserSettings(page);
  await expect(settings.getByLabel("Current password")).toHaveCount(0);
  await captureScreenshot(page, testInfo, "general-settings");
  await settings.getByTestId("settings-nav-profile").click();
  await settings.getByRole("button", { name: "Change password" }).click();
  await expect(settings.locator('input[name="username"]')).toHaveAttribute(
    "autocomplete",
    "username",
  );
  await expect(settings.locator('input[name="username"]')).toHaveValue(email);
  await expect(settings.getByLabel("Current password")).toHaveAttribute(
    "autocomplete",
    "current-password",
  );
  await expect(settings.getByLabel("New password")).toHaveAttribute("autocomplete", "new-password");
  await expect(settings.getByLabel("New password")).toHaveAttribute("minlength", "8");
  await expect(settings.getByLabel("Current password")).not.toHaveAttribute("minlength");
  await expect(settings.getByLabel("Confirm password")).toHaveAttribute(
    "autocomplete",
    "new-password",
  );
  await settings.getByLabel("Current password").fill(originalPassword);
  await settings.getByLabel("New password").fill(changedPassword);
  await settings.getByLabel("Confirm password").fill(changedPassword);
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await expect(settings.getByText("Password updated")).toBeVisible();
  await expect(settings.getByLabel("Current password")).toHaveCount(0);
  await captureScreenshot(page, testInfo, "41-password-changed");
  await settings.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("link", { name: "Forgot password?" })).toBeVisible();
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await expect(page.getByRole("heading", { name: "Reset your password" })).toBeVisible();
  await page.getByLabel("Email").fill(email);
  await expect(page.getByLabel("Email")).toHaveValue(email);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Reset your password" })).not.toBeVisible();
  await captureScreenshot(page, testInfo, "42-password-reset-requested");

  const emailApi = process.env.API_URL ?? "http://127.0.0.1:3110";
  // Workers share one outbox, so read only this user's mail.
  const sentToUser = async () => {
    const response = await page.request.get(`${emailApi}/__e2e/emails`);
    expect(response.headers()["cache-control"]).toBe("no-store");
    const messages = (await response.json()) as Array<{
      to: string;
      subject: string;
      text: string;
      html: string;
    }>;
    return messages.filter(
      (message) => message.to === email && message.subject === "Reset your Mycellios password",
    );
  };
  await expect.poll(async () => (await sentToUser()).length).toBeGreaterThan(0);
  const resetMessage = (await sentToUser()).at(-1)!;
  const resetUrl = resetMessage.text.match(/https?:\/\/\S+/)?.[0];
  expect(resetUrl).toBeTruthy();

  const emailPreview = await page.context().newPage();
  try {
    await emailPreview.setContent(resetMessage.html);
    const resetLink = emailPreview.getByRole("link", { name: "Reset password", exact: true });
    await expect(resetLink).toHaveAttribute("href", resetUrl!);
    for (const width of [800, 390]) {
      await emailPreview.setViewportSize({ width, height: 480 });
      await expect(resetLink).toBeVisible();
      expect(
        await emailPreview.locator("body").evaluate((body) => body.scrollWidth),
      ).toBeLessThanOrEqual(width);
      await captureScreenshot(emailPreview, testInfo, `password-reset-email-${width}`);
    }
  } finally {
    await emailPreview.close();
  }

  await page.goto(resetUrl!);
  await expect(page.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
  await page.getByLabel("New password").fill(resetPassword);
  await page.getByLabel("Confirm password").fill(resetPassword);
  await page.getByRole("button", { name: "Reset password" }).click();
  await expect(page.getByText("Password updated")).toBeVisible();
  await page.getByRole("link", { name: "Sign in" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(resetPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL(/\/app(?:\/|$)/);
});

test("password-off account settings hide password changes and retain password deletion", async ({
  page,
}, testInfo) => {
  await signup(page, `password-off-${Date.now()}@mycellios.test`, "password12", "Password Off");
  await completeOnboarding(page);
  await page.waitForURL(/\/app\/[^/]+$/);
  await page.route("**/api/auth/account-security", (route) =>
    route.fulfill({
      json: {
        hasPassword: true,
        passwordChangeEnabled: false,
        freshOidcAuth: false,
        ssoLinked: true,
        emailDeletion: true,
        sso: { name: "Example" },
      },
    }),
  );
  const settings = await openUserSettings(page);
  await settings.getByTestId("settings-nav-profile").click();
  await expect(settings.getByRole("heading", { name: "Account access" })).toBeVisible();
  await expect(settings.getByRole("button", { name: "Change password", exact: true })).toHaveCount(
    0,
  );
  await settings.getByRole("button", { name: "Delete account", exact: true }).click();
  await expect(settings.getByLabel("Current password", { exact: true })).toBeVisible();
  await expect(settings.getByLabel("New password", { exact: true })).toHaveCount(0);
  await expect(settings.getByRole("button", { name: "Send deletion code" })).toHaveCount(0);
  await captureScreenshot(page, testInfo, "password-off-account-settings");
});
