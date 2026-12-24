import { expect, test } from "@playwright/test";
import { captureScreenshot, rpc, signup } from "./helpers";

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
