import { productBrand } from "@mycellios/contracts";
import { expect, test } from "@playwright/test";
import { completeOnboarding, signup } from "./helpers";

test("New chat leaves the Mico draft alone and sends only to a selected connection", async ({ page }) => {
  await signup(page, `direct-${Date.now()}@mycellios.test`, "password12", "Direct Sample");
  await completeOnboarding(page);
  const mico = page.getByRole("combobox", { name: `Message ${productBrand.companionName}` });
  await mico.fill("Private unsent Mico note");
  const newChat = page.getByRole("button", { name: "New chat", exact: true }).first();
  await newChat.click();
  const composer = page.getByRole("textbox", { name: "Write to start" });
  await expect(composer).toHaveValue("");
  await expect(mico).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Connect provider", exact: true })).toBeVisible();
  await composer.fill("Without connection");
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
  await page.goBack();
  await expect(mico).toHaveValue("Private unsent Mico note");
  await page.goForward();
  await expect(composer).toHaveValue("Without connection");
  await page.goBack();

  // Simulate the personal connection at the RPC boundary. Never contact a provider.
  const model = { provider: "openai", id: "example", credentialId: "personal" };
  await page.route("**/rpc/development/directModels", route =>
    route.fulfill({ json: { json: [{ ...model, label: "Example model" }] } }));
  const payloads: unknown[] = [];
  const reply = { model, revision: 1, messages: [
    { role: "user", text: "Independent question" }, { role: "assistant", text: "Independent answer" },
  ] };
  await page.route("**/rpc/development/directSend", route => {
    payloads.push(route.request().postDataJSON().json);
    return route.fulfill({ json: { json: reply } });
  });
  await page.route("**/rpc/development/directRead", route => route.fulfill({ json: { json: reply } }));
  await newChat.click();
  await expect(page.getByText("Example model", { exact: true }).first()).toBeVisible();
  await composer.fill("Independent question");
  await composer.press("Enter");
  await expect(page.getByText("Independent answer", { exact: true })).toBeVisible();
  expect(payloads).toEqual([{ id: expect.any(String), revision: 0, projectId: null, model, text: "Independent question" }]);
});

test("direct conversations stay inside their project", async ({ page }) => {
  const projectId = "d140fa2d-666e-42db-91a1-ca920479aaf7";
  const id = "66661a2d-666e-42db-91a1-ca920479aaf7";
  await page.route("**/rpc/development/projects", route => route.fulfill({
    json: { json: [{ id: projectId, name: "Sample folder", conversations: [] }] },
  }));
  await page.route("**/rpc/development/directList", route => route.fulfill({
    json: { json: [{ id, projectId, title: "Folder question" }] },
  }));
  await signup(page, `folder-${Date.now()}@mycellios.test`, "password12", "Project Sample");
  await completeOnboarding(page);
  await page.getByText("Account and projects", { exact: true }).first().click();
  await page.getByRole("button", { name: "New conversation in Sample folder" }).click();
  await page.getByRole("button", { name: "New chat without a Mico" }).click();
  await expect(page.getByRole("textbox", { name: "Write to start" })).toBeVisible();
  expect(new URL(page.url()).searchParams.get("project")).toBe(projectId);
  const folders = page.getByRole("region", { name: "Chat folders" });
  await expect(folders.getByText("Folder question", { exact: true })).toBeVisible();
  await expect(page.getByText("Folder question", { exact: true })).toHaveCount(1);
});

test("connecting a provider returns to the same direct draft", async ({ page }) => {
  await signup(page, `connect-${Date.now()}@mycellios.test`, "password12", "Connection Sample");
  await completeOnboarding(page);
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  const composer = page.getByRole("textbox", { name: "Write to start" });
  await composer.fill("Do not drop this draft");
  const directUrl = page.url();
  await page.getByRole("button", { name: "Connect provider", exact: true }).click();
  const settings = page.getByTestId("user-settings");
  await expect(settings).toBeVisible();
  await settings.getByRole("button", { name: /^Close .*settings$/ }).click();
  await expect(page).toHaveURL(directUrl);
  await expect(composer).toHaveValue("Do not drop this draft");
});
