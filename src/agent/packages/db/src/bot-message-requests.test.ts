import { describe, expect, it, vi } from "vitest";
import { OPEN_BOT_REQUEST_WAIT_MS, stillWorkingBotRequestRecipients } from "./bot-message-requests.js";
import type { PrismaClient } from "./client.js";

describe("stillWorkingBotRequestRecipients", () => {
  it("names only teammates actually working on this Mico's unsettled, recent requests", async () => {
    const findMany = vi.fn().mockResolvedValue([
      { bot: { name: "Álvaro" } },
      { bot: { name: "Héctor" } },
      { bot: { name: "Álvaro" } },
    ]);
    const prisma = { botMessageRecipient: { findMany } } as unknown as PrismaClient;
    const now = new Date("2026-12-11T10:00:00Z");

    const names = await stillWorkingBotRequestRecipients(
      prisma,
      { spaceId: "s", userId: "u", botId: "b", threadId: "t" },
      now,
    );

    expect(names).toEqual(["Álvaro", "Héctor"]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          spaceId: "s",
          userId: "u",
          state: "asked",
          request: {
            senderBotId: "b",
            senderThreadId: "t",
            settledAt: null,
            createdAt: { gte: new Date(now.getTime() - OPEN_BOT_REQUEST_WAIT_MS) },
          },
          run: { status: { in: ["queued", "leased", "running"] }, waitingForDevice: null },
        },
      }),
    );
  });
});
