import { expect, test } from "@playwright/test";
import { captureScreenshot, rpc, signup, useEnglishLocale } from "./helpers";

test.beforeEach(async ({ page }) => { await useEnglishLocale(page); });

test("onboarding skips model connect when a default model is already available", async ({
  page,
}, testInfo) => {
  await page.route("**/rpc/me", async (route) => {
    const response = await route.fetch();
    const body = (await response.json()) as { json: Record<string, unknown> };
    await route.fulfill({
      response,
      json: { json: { ...body.json, needsModel: false } },
    });
  });

  await page.route("**/rpc/integrationSetup/get", (route) =>
    route.fulfill({
      json: {
        json: {
          canConfigure: false,
          needsSetup: false,
          webUrl: "https://example.test/integrations/setup",
          providers: [],
        },
      },
    }),
  );

  const stamp = Date.now();
  await signup(
    page,
    `model-auto-skip-${stamp}@mycellios.test`,
    "password12",
    `Model auto skip ${stamp}`,
  );

  await expect(page.getByRole("heading", { name: "Connect a model" })).toBeHidden();
  await expect(page.getByRole("heading", { name: "Server integrations" })).toBeHidden();
  const composer = page.getByRole("combobox", { name: "Message Coordinator" });
  await expect(composer).toBeVisible({ timeout: 20_000 });
  const profiles = await rpc<Array<{ id: string }>>(page, "bots/list", {});
  expect(profiles).toHaveLength(3);
  await page.reload();
  await expect(composer).toBeVisible();
  const restored = await rpc<Array<{ id: string }>>(page, "bots/list", {});
  expect(restored.map(bot => bot.id).sort()).toEqual(profiles.map(bot => bot.id).sort());
  await captureScreenshot(page, testInfo, "onboarding-model-auto-skip");
});

test("all providers down still opens the chat, then welcomes once without sending the draft", async ({ page }) => {
  let online = false;
  let welcomes = 0;
  const setup = () => ({ needsModel: !online, defaultModel: online ? "mycellios/managed/free" : null });
  for (const routeName of ["me", "bootstrap"]) {
    await page.route("**/rpc/" + routeName, async route => {
      const response = await route.fetch();
      const data = await response.json();
      Object.assign(routeName === "me" ? data.json : data.json.me, setup());
      await route.fulfill({ response, json: data });
    });
  }
  await page.route("**/rpc/models/connectFreeMycellios", route => route.fulfill({
    status: 503, json: { json: { defined: false, code: "SERVICE_UNAVAILABLE", status: 503, message: "Offline" } },
  }));
  await page.route("**/rpc/bots/welcome", async route => {
    welcomes++;
    await route.fulfill({ json: { json: { queued: true } } });
  });
  await signup(page, `offline-${Date.now()}@mycellios.test`, "password12", "Offline");
  const composer = page.getByRole("combobox", { name: "Message Coordinator" });
  await expect(composer).toBeVisible();
  const retry = page.getByRole("button", { name: "Retry", exact: true });
  await expect(retry).toBeVisible();
  await composer.fill("Keep my draft");
  await composer.press("Enter");
  await expect(composer).toHaveValue("Keep my draft");
  expect(welcomes).toBe(0);
  online = true;
  await retry.click();
  await expect.poll(() => welcomes).toBe(1);
  await expect(composer).toHaveValue("Keep my draft");
  await expect(retry).toBeHidden();
});
