import type { RealtimeFanout } from "@mycellios/adapter-kit";
import { APP_LAUNCH_DECLINED, type AppLaunchAsk } from "@mycellios/contracts";
import { describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClient } from "./client.js";
import type { RunSecretWriter } from "./events.js";
import {
  answerRunInput,
  answerWaitingRunWithTextInTransaction,
  retireWaitingQuestionInTransaction,
} from "./events.js";

const fanout: RealtimeFanout = {
  describe: () => ({
    id: "test",
    contractVersion: "1",
    adapterVersion: "1",
    capabilities: { distributed: false, push: true },
  }),
  publish: async () => undefined,
  subscribe: async () => async () => undefined,
  close: async () => undefined,
};

const appLaunch: AppLaunchAsk = {
  appId: "io.mycellios.demo.video-studio", version: "0.1.0", digest: "b".repeat(64), name: "Estudio de vídeo",
  inputs: [
    { id: "topic", label: "Topic", required: true, type: "text", maxLength: 100 },
    { id: "seconds", label: "Length", required: true, type: "number", min: 10, max: 90 },
  ],
  launch: {
    version: "1", summary: "Make a video.", primary: "topic",
    sections: [{ id: "look", label: "Look", collapsed: false, fields: ["seconds"] }],
    presentation: { seconds: { default: 30 } },
    quote: { step: "render", inputs: ["seconds"] }, submit: { label: "Create", step: "script" },
  },
  demo: { priceInput: "seconds", perUnitMicrounits: 5_200 },
};
const card = {
  id: "message-1",
  blocks: [{ kind: "ask", text: "Make a video.", status: "pending", appLaunch }],
};

function harness() {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: "thread-1" }]),
    message: {
      findFirst: vi.fn().mockResolvedValue(card),
      findMany: vi.fn().mockResolvedValue([card]),
      update: vi.fn().mockResolvedValue({ id: "message-1" }),
    },
    run: {
      findFirst: vi
        .fn()
        .mockResolvedValue({ botId: "bot-1", userId: "user-1", trigger: "user", taskId: "task-1" }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      findUnique: vi.fn().mockResolvedValue({
        status: "queued",
        createdAt: new Date("2026-11-24T12:00:00.000Z"),
        threadId: "thread-1",
      }),
    },
    task: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    thread: { update: vi.fn().mockResolvedValue({ nextEventSeq: 7 }) },
    externalEffect: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    secret: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
    attempt: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    event: {
      create: vi.fn(async ({ data }: { data: { seq: number; type: string } }) => ({
        id: `event-${data.seq}`,
        spaceId: "workspace-1",
        threadId: "thread-1",
        botId: "bot-1",
        seq: data.seq,
        type: data.type,
        payload: {},
        runId: "run-1",
        createdAt: new Date("2026-11-24T12:00:00.000Z"),
      })),
      findFirst: vi.fn().mockResolvedValue(null),
    },
  };
  const prisma = {
    $transaction: vi.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
  } as unknown as PrismaClient;
  const stored: Array<Parameters<RunSecretWriter["store"]>[0]> = [];
  const writer: RunSecretWriter = {
    store: async (input) => {
      stored.push(input);
    },
  };
  const answer = (value: string, answeredByUserId = "user-1", withWriter = true) =>
    answerRunInput(
      prisma,
      {
        spaceId: "workspace-1",
        threadId: "thread-1",
        runId: "run-1",
        messageId: "message-1",
        answeredByUserId,
        answer: value,
      },
      fanout,
      withWriter ? writer : undefined,
    );
  const savedBlock = () => tx.message.update.mock.calls[0]?.[0].data.blocks[0];
  const resumedPrompt = () => tx.task.updateMany.mock.calls[0]?.[0].data.prompt as string;
  const asTx = tx as unknown as Prisma.TransactionClient;
  return { tx, asTx, stored, answer, savedBlock, resumedPrompt };
}


const approval = (values: Record<string, unknown>, maximumMicrounits: number) =>
  JSON.stringify({ appLaunch: { values, maximumMicrounits } });
const ok = { topic: "A lighthouse", seconds: 30 };

describe("answering an app launch card", () => {
  it("records the exact approval, stores no secret and tells the turn nothing was launched", async () => {
    const { stored, answer, savedBlock, resumedPrompt, tx } = harness();
    await expect(answer(approval(ok, 156_000), "user-1", false)).resolves.toBe(true);
    expect(stored).toEqual([]);
    expect(savedBlock()).toMatchObject({
      status: "answered",
      answer: "",
      appLaunch: { appId: appLaunch.appId, approved: { values: ok, maximumMicrounits: 156_000 } },
    });
    expect(resumedPrompt()).toContain("[App launch]");
    expect(resumedPrompt()).toContain("nothing was launched or charged");
    expect(resumedPrompt()).toContain("A lighthouse");
    expect(tx.externalEffect.deleteMany).not.toHaveBeenCalled();
  });

  it.each([
    ["a tampered ceiling", approval(ok, 1)],
    ["a missing required value", approval({ seconds: 30 }, 156_000)],
    ["a value that is not on the card", approval({ ...ok, extra: "x" }, 156_000)],
    ["plain text", "allow"],
  ])("refuses %s and leaves the card waiting", async (_name, value) => {
    const { tx, answer } = harness();
    await expect(answer(value)).resolves.toBe(false);
    expect(tx.message.update).not.toHaveBeenCalled();
    expect(tx.task.updateMany).not.toHaveBeenCalled();
  });

  it("is answered only by the run's own user", async () => {
    const { tx, answer } = harness();
    await expect(answer(approval(ok, 156_000), "user-2")).resolves.toBe(false);
    expect(tx.message.update).not.toHaveBeenCalled();
  });

  it("closes without an approval when the person declines", async () => {
    const { answer, savedBlock, resumedPrompt } = harness();
    await expect(answer(APP_LAUNCH_DECLINED)).resolves.toBe(true);
    expect(savedBlock().appLaunch.approved).toBeUndefined();
    expect(savedBlock().status).toBe("answered");
    expect(resumedPrompt()).toContain("without launching");
  });

  it("is not answered by a composer message, which retires it instead", async () => {
    const { asTx } = harness();
    await expect(
      answerWaitingRunWithTextInTransaction(asTx, {
        spaceId: "workspace-1", threadId: "thread-1", runId: "run-1", answeredByUserId: "user-1", answer: "approve",
      } as never),
    ).resolves.toBeNull();
  });
});
