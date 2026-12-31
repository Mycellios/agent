import { expect, test } from "@playwright/test";
import { buildApprovalAskBlock } from "../../../packages/adapters/src/approval-ask";
import { captureScreenshot } from "./helpers";

for (const decision of ["approve", "decline"] as const) {
  test(`connection card identifies the requester and ${decision} decision`, async ({
    page,
  }, testInfo) => {
    // Build in Node as the server does. The adapter also imports server-only networking code.
    const block = buildApprovalAskBlock(
      "fixture-effect",
      "respond_agent_connection",
      {
        accept: decision !== "decline",
        connection_id: "fixture-request",
        connection_version: 1,
        requester_name: "Helper",
        requester_address: "+15551234567",
        requester_provider: "sendblue",
      },
      [],
    );

    if (block.kind !== "ask") throw new Error("Expected approval card");
    await page.addInitScript((ask) => {
      Object.assign(window, { approvalFixture: ask });
    }, block);
    await page.goto("/e2e/fixtures/agent-connection-approval.html");
    await expect(
      page.getByText(
        `${decision === "approve" ? "Approve" : "Decline"} connection with “Helper”?`,
        { exact: true },
      ),
    ).toBeVisible();
    await expect(page.getByText("iMessage: +15551234567", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Allow once", exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Always allow this tool", exact: true }),
    ).toHaveCount(0);
    await captureScreenshot(page, testInfo, `agent-connection-${decision}-card`);
    await page.getByRole("button", { name: "Deny", exact: true }).click();
    await expect(page.getByText("Denied", { exact: true })).toBeVisible();
  });
}
