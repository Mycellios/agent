import type { SecretStore } from "@mycellios/adapter-kit";
import type { PrismaClient } from "@mycellios/db";
import { describe, expect, it } from "vitest";
import { installedMessaging } from "../messaging-composition.js";
import { WhatsAppAgentPollers } from "./poll-runtime.js";

const prisma = {} as PrismaClient;
const secrets = {} as SecretStore;

describe("installedMessaging with WhatsApp agents", () => {
  it("leaves them out unless the operator enables them", () => {
    const result = installedMessaging(prisma, secrets, {}, undefined, undefined, {
      whatsappAgentPolling: true,
    });
    expect(result.whatsappAgentInstallations).toBeUndefined();
    expect(result.whatsappAgentPollers).toBeUndefined();
    expect(result.messaging).toBeUndefined();
  });

  it("sends from every process but polls only where asked (the API)", async () => {
    const sendOnly = installedMessaging(
      prisma,
      secrets,
      { whatsappAgentInstallsEnabled: true },
      undefined,
      undefined,
      {},
    );
    expect(sendOnly.whatsappAgentInstallations).toBeDefined();
    expect(sendOnly.whatsappAgentPollers).toBeUndefined();
    expect(sendOnly.messaging?.platforms()).toEqual([
      expect.objectContaining({ provider: "whatsapp-agent", installedOnly: true }),
    ]);

    const polling = installedMessaging(
      prisma,
      secrets,
      { whatsappAgentInstallsEnabled: true },
      undefined,
      undefined,
      { whatsappAgentPolling: true },
    );
    expect(polling.whatsappAgentPollers).toBeInstanceOf(WhatsAppAgentPollers);
    expect(polling.messaging).toBe(polling.whatsappAgentPollers);
    await sendOnly.messaging?.shutdown?.();
    await polling.messaging?.shutdown?.();
  });

  it("does not need a public URL, unlike Discord", () => {
    const result = installedMessaging(
      prisma,
      secrets,
      { whatsappAgentInstallsEnabled: true, apiUrl: "http://localhost:3000" },
      undefined,
      undefined,
      {},
    );
    expect(result.whatsappAgentInstallations).toBeDefined();
  });
});
