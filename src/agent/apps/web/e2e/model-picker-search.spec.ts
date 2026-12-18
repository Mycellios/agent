import { expect, test } from "@playwright/test";
import type { Bot, ModelRoleSettings } from "@mycellios/contracts";
import { LANGUAGE_ENTRY_KEY } from "../src/lib/language-entry";
import { captureScreenshot, createNamedBot, openUserSettings, rpc, signup } from "./helpers";

test("models are searched and selected directly in the Mico header", async ({ page }, testInfo) => {
  page.setDefaultTimeout(15_000);
  const stamp = Date.now();
  await page.addInitScript(key => localStorage.setItem(key, "en"), LANGUAGE_ENTRY_KEY);
  await signup(page, `model-picker-${stamp}@mycellios.test`, "password12", `Model picker ${stamp}`);
  await rpc(page, "models/connect", {
    provider: "openai-compatible",
    baseUrl: "https://ollama.com/v1",
    apiKey: "fake-ollama-key",
    modelId: "fixture-model",
    makeDefault: true,
  });
  const original = await rpc<ModelRoleSettings>(page, "models/role", { role: "main" });
  await rpc(page, "models/connect", {
    provider: "openrouter",
    apiKey: "fake-picker-api-key",
    makeDefault: false,
  });
  const botId = await createNamedBot(page, "Model picker Mico");

  await openUserSettings(page, "models");
  await expect(page.getByTestId("model-providers")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Default model" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Backup models" })).toBeVisible();
  await expect(page.getByTestId("model-role-main")).toHaveCount(0);
  await expect(page.getByRole("searchbox", { name: "Search providers" })).toBeVisible();
  await page.goto(`/app/${botId}`);

  const header = page.getByTestId("chat-header-model").getByRole("button", { name: "Model", exact: true });
  await header.click();
  const search = page.getByRole("combobox", { name: "Search models" });
  await expect(search).toBeVisible();
  const provider = page.getByRole("combobox", { name: "Provider", exact: true });
  await provider.click();
  await page.getByRole("option", { name: /^OpenRouter$/i }).click();
  await expect(provider).toHaveText(/^OpenRouter$/i);
  await search.fill("claude");
  const options = page.locator('[data-slot="command-list"]').getByRole("option");
  await expect(options.first()).toBeVisible();
  await captureScreenshot(page, testInfo, "mico-model-picker-filtered");
  await search.press("Enter");
  await expect(search).toBeHidden();
  await expect.poll(async () =>
    (await rpc<Bot[]>(page, "bots/list", {})).find((bot) => bot.id === botId)?.modelProvider,
  ).toBe("openrouter");
  expect(await rpc<ModelRoleSettings>(page, "models/role", { role: "main" })).toEqual(original);

  await header.click();
  await search.fill("no-model-matches-this");
  await expect(page.getByText("No matching models")).toBeVisible();
  await expect(options).toHaveCount(0);

  await page.getByRole("button", { name: /^Use general model/ }).click();
  await expect(search).toBeHidden();
  await expect.poll(async () =>
    (await rpc<Bot[]>(page, "bots/list", {})).find((bot) => bot.id === botId)?.modelProvider,
  ).toBeNull();
  expect(await rpc<ModelRoleSettings>(page, "models/role", { role: "main" })).toEqual(original);
});
