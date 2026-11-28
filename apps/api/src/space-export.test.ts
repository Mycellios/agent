import type { ArtifactStore } from "@mycellios/adapter-kit";
import type { Actor } from "@mycellios/contracts";
import {
  SPACE_ARCHIVE_LIMITS,
  SPACE_ARCHIVE_REDACTED,
  SpaceArchiveSchema,
} from "@mycellios/contracts";
import type { PrismaClient } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import { assertSpaceRoleAllows } from "./routes/context.js";
import type {
  SpaceExportBotRow,
  SpaceExportLimits,
  SpaceExportMessageRow,
  SpaceExportReader,
} from "./space-export.js";
import {
  buildSpaceArchive,
  exportSpaceForOwner,
  messageAttachmentIds,
  prismaSpaceExportReader,
  SpaceExportForbiddenError,
  SpaceExportNotFoundError,
} from "./space-export.js";

// Assembled at run time so no credential-shaped literal sits in the source.
const OPENAI_KEY = ["sk", "proj", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4"].join("-");
const GITHUB_TOKEN = `ghp_${"aB3".repeat(12)}`;

const created = new Date("2026-11-01T10:00:00.000Z");

function bot(overrides: Partial<SpaceExportBotRow> = {}): SpaceExportBotRow {
  return {
    id: "bot-1",
    name: "Ada",
    title: "Researcher",
    description: "Finds things",
    instructions: "Be precise.",
    color: "#336699",
    archivedAt: null,
    parentBotId: null,
    modelProvider: "openrouter",
    modelId: "some/model",
    thinkingLevel: "low",
    agentEngine: "pi",
    taskConcurrency: 4,
    notifyOnFinish: true,
    autoSpeak: false,
    voiceId: null,
    selfUpdateInstructions: false,
    disabledBuiltinTools: [],
    teamChatRules: "",
    memoryScope: null,
    ...overrides,
  };
}

function textMessage(seq: number, text: string, extra: unknown[] = []): SpaceExportMessageRow {
  return {
    seq,
    role: seq % 2 ? "assistant" : "user",
    botId: seq % 2 ? "bot-1" : null,
    createdAt: new Date(created.getTime() + seq * 1000),
    blocks: [{ kind: "text", text }, ...extra],
  };
}

function reader(overrides: Partial<SpaceExportReader> = {}): SpaceExportReader {
  const messages = [textMessage(0, "hello"), textMessage(1, "hi there")];
  return {
    space: async () => ({ id: "space-1", name: "Work" }),
    counts: async () => ({
      micos: 1,
      skills: 1,
      routines: 1,
      workflows: 1,
      memoryNotes: 1,
      conversations: 1,
    }),
    bots: async () => [bot()],
    skillPins: async () => [{ botId: "bot-1", skillId: "skill-1", revision: 2 }],
    skills: async () => [
      {
        id: "skill-1",
        name: "triage",
        description: "Sort issues",
        content: "---\nname: triage\ndescription: Sort issues\n---\nSteps.\n",
        revision: 2,
      },
    ],
    routines: async () => [
      {
        id: "routine-1",
        botId: "bot-1",
        name: "Daily",
        prompt: "Summarise",
        crons: ["0 9 * * *"],
        timezone: "UTC",
        active: true,
        notify: true,
        isolatedBrowser: false,
        webhookEnabled: true,
        webhookEventType: null,
        webhookFilters: null,
        watch: null,
        modelProvider: null,
        modelId: null,
        thinkingLevel: null,
      },
    ],
    workflows: async () => [
      {
        id: "wf-1",
        name: "Flow",
        version: 3,
        active: false,
        archivedAt: null,
        graph: { steps: [{ botId: "bot-1", prompt: "go" }] },
      },
    ],
    memory: async () => [
      {
        id: "note-1",
        botId: "bot-1",
        taskThreadId: null,
        scope: "bot",
        path: "people.md",
        inclusion: "searchable",
        userControlled: false,
        content: "Alice likes tea.",
        updatedAt: created,
      },
    ],
    groups: async () => [],
    threads: async () => [
      {
        id: "thread-1",
        botId: "bot-1",
        taskBotId: null,
        groupId: null,
        title: null,
        startedBy: null,
        archivedAt: null,
        createdAt: created,
      },
    ],
    messages: async (_threadId, take) => ({
      rows: [...messages].reverse().slice(0, take),
      total: messages.length,
    }),
    artifacts: async () => [],
    artifactBytes: async () => new Uint8Array(),
    ...overrides,
  };
}

describe("buildSpaceArchive", () => {
  it("produces an archive that matches the versioned schema", async () => {
    const archive = await buildSpaceArchive(reader());
    expect(SpaceArchiveSchema.parse(archive)).toEqual(archive);
    expect(archive.complete).toBe(true);
    expect(archive.micos[0]).toMatchObject({
      id: "bot-1",
      model: { provider: "openrouter", modelId: "some/model", thinkingLevel: "low" },
      skills: [{ skillId: "skill-1", revision: 2 }],
    });
    expect(archive.conversations[0]!.messages.map((message) => message.text)).toEqual([
      "hello",
      "hi there",
    ]);
    expect(archive.routines[0]).toMatchObject({ micoId: "bot-1", webhookEnabled: true });
  });

  it("never carries fields outside its allowlist, even when a reader returns them", async () => {
    const leaky = {
      ...bot(),
      webhookSecretId: "secret-row-1",
      nativeConfig: { apiKey: "native-value" },
      computerId: "computer-1",
    };
    const archive = await buildSpaceArchive(
      reader({
        bots: async () => [leaky],
        routines: async () => [
          {
            ...(await reader().routines(1))[0]!,
            ...{ webhookSecret: "whsec_value", secretId: "routine-secret" },
          },
        ],
      }),
    );
    const text = JSON.stringify(archive);
    for (const value of [
      "secret-row-1",
      "native-value",
      "computer-1",
      "whsec_value",
      "routine-secret",
    ])
      expect(text).not.toContain(value);
    expect(Object.keys(archive.micos[0]!)).not.toContain("nativeConfig");
  });

  it("replaces credential-shaped text everywhere and counts it", async () => {
    const archive = await buildSpaceArchive(
      reader({
        bots: async () => [bot({ instructions: `Use ${OPENAI_KEY} for calls.` })],
        workflows: async () => [
          {
            id: "wf-1",
            name: "Flow",
            version: 1,
            active: false,
            archivedAt: null,
            graph: { steps: [{ command: `curl -H "Authorization: token ${GITHUB_TOKEN}"` }] },
          },
        ],
        messages: async () => ({ rows: [textMessage(0, `my key is ${OPENAI_KEY}`)], total: 1 }),
      }),
    );
    const text = JSON.stringify(archive);
    expect(text).not.toContain(OPENAI_KEY);
    expect(text).not.toContain(GITHUB_TOKEN);
    expect(archive.micos[0]!.instructions).toBe(`Use ${SPACE_ARCHIVE_REDACTED} for calls.`);
    expect(archive.redactedCredentials).toBe(3);
  });

  it("exports message text only, never tool traces or secret prompts", async () => {
    const archive = await buildSpaceArchive(
      reader({
        messages: async () => ({
          rows: [
            {
              seq: 0,
              role: "assistant",
              botId: "bot-1",
              createdAt: created,
              blocks: [
                { kind: "progress", text: "running a command" },
                { kind: "ask", question: "Paste the token", answer: "typed-secret-answer" },
                { kind: "text", text: "Done." },
              ],
            },
          ],
          total: 1,
        }),
      }),
    );
    const text = JSON.stringify(archive);
    expect(text).not.toContain("typed-secret-answer");
    expect(text).not.toContain("running a command");
    expect(archive.conversations[0]!.messages[0]!.text).toBe("Done.");
  });

  it("keeps the newest messages within the bounds and reports what it left out", async () => {
    const many = Array.from({ length: 10 }, (_, seq) => textMessage(seq, `message ${seq}`));
    const limits: SpaceExportLimits = { ...SPACE_ARCHIVE_LIMITS, messagesPerConversation: 4 };
    const archive = await buildSpaceArchive(
      reader({
        messages: async (_id, take) => ({
          rows: [...many].reverse().slice(0, take),
          total: many.length,
        }),
      }),
      { limits },
    );
    const conversation = archive.conversations[0]!;
    expect(conversation.messages.map((message) => message.seq)).toEqual([6, 7, 8, 9]);
    expect(conversation.omittedMessages).toBe(6);
    expect(archive.omitted.messages).toBe(6);
    expect(archive.complete).toBe(false);
  });

  it("stops at the text budget instead of growing without bound", async () => {
    const many = Array.from({ length: 10 }, (_, seq) => textMessage(seq, "x".repeat(100)));
    const limits: SpaceExportLimits = { ...SPACE_ARCHIVE_LIMITS, textLength: 450 };
    const archive = await buildSpaceArchive(
      reader({
        bots: async () => [bot({ instructions: "" })],
        skills: async () => [],
        memory: async () => [],
        workflows: async () => [],
        routines: async () => [],
        messages: async (_id, take) => ({
          rows: [...many].reverse().slice(0, take),
          total: many.length,
        }),
      }),
      { limits },
    );
    const sent = archive.conversations[0]!.messages;
    expect(sent.reduce((sum, message) => sum + message.text.length, 0)).toBeLessThanOrEqual(450);
    expect(sent.at(-1)!.seq).toBe(9);
    expect(archive.omitted.messages).toBe(10 - sent.length);
  });

  it("embeds attachment bytes only within the per-file and total budgets", async () => {
    const limits: SpaceExportLimits = {
      ...SPACE_ARCHIVE_LIMITS,
      attachmentFileBytes: 10,
      attachmentBytes: 12,
    };
    const rows = [
      { id: "a-small", size: 8 },
      { id: "a-large", size: 50 },
      { id: "a-over", size: 8 },
    ].map((row) => ({
      ...row,
      botId: "bot-1",
      name: `${row.id}.txt`,
      mimeType: "text/plain",
      hash: "h",
      storageKey: `key-${row.id}`,
    }));
    const artifactBytes = vi.fn(async (row: { size: number }) => new Uint8Array(row.size));
    const archive = await buildSpaceArchive(
      reader({
        messages: async () => ({
          rows: [
            textMessage(
              0,
              "files",
              rows.map((row) => ({ kind: "file", artifactId: row.id })),
            ),
          ],
          total: 1,
        }),
        artifacts: async () => rows,
        artifactBytes,
      }),
      { limits },
    );
    expect(archive.attachments.map((item) => [item.id, item.omitted ?? "included"])).toEqual([
      ["a-small", "included"],
      ["a-large", "file_too_large"],
      ["a-over", "archive_budget"],
    ]);
    expect(artifactBytes).toHaveBeenCalledTimes(1);
    expect(archive.omitted.attachmentBytes).toBe(2);
    expect(archive.complete).toBe(false);
  });

  it("stops reading at the time limit and says so", async () => {
    let clock = 0;
    const limits: SpaceExportLimits = { ...SPACE_ARCHIVE_LIMITS, durationMs: 10 };
    const archive = await buildSpaceArchive(
      reader({
        counts: async () => ({
          micos: 1,
          skills: 1,
          routines: 1,
          workflows: 1,
          memoryNotes: 1,
          conversations: 2,
        }),
        threads: async () => {
          clock = 100;
          const thread = (await reader().threads(1))[0]!;
          return [thread, { ...thread, id: "thread-2" }];
        },
      }),
      { limits, now: () => clock },
    );
    expect(archive.omitted.timedOut).toBe(true);
    expect(archive.conversations).toHaveLength(0);
    expect(archive.omitted.conversations).toBe(2);
    expect(archive.complete).toBe(false);
  });

  it("finds attachment ids in image, file and generated image blocks only", () => {
    expect(
      messageAttachmentIds([
        { kind: "image", artifactId: "a" },
        { kind: "file", artifactId: "b" },
        { kind: "image_generation", artifactId: "c" },
        { kind: "text", text: "x", artifactId: "d" },
        { kind: "file", artifactId: "a" },
      ]),
    ).toEqual(["a", "b", "c"]);
  });
});

describe("exportSpaceForOwner", () => {
  const actor = {
    spaceId: "space-current",
    userId: "user-1",
    email: "user@mycellios.test",
    isDeploymentOwner: false,
  } satisfies Actor;
  const artifacts = { get: vi.fn() } as unknown as ArtifactStore;

  function prisma(membership: unknown) {
    return {
      spaceMember: { findFirst: vi.fn(async () => membership) },
      bot: { findMany: vi.fn() },
    } as unknown as PrismaClient;
  }

  it.each(["member", "admin"])("refuses a %s of the Space", async (role) => {
    const db = prisma({ role, space: { deletingAt: null } });
    await expect(exportSpaceForOwner({ prisma: db, artifacts }, actor, "space-2")).rejects.toThrow(
      SpaceExportForbiddenError,
    );
    expect(
      (db as unknown as { bot: { findMany: ReturnType<typeof vi.fn> } }).bot.findMany,
    ).not.toHaveBeenCalled();
  });

  it("answers not found without a membership or while the Space is being deleted", async () => {
    await expect(
      exportSpaceForOwner({ prisma: prisma(null), artifacts }, actor, "space-2"),
    ).rejects.toThrow(SpaceExportNotFoundError);
    await expect(
      exportSpaceForOwner(
        { prisma: prisma({ role: "owner", space: { deletingAt: new Date() } }), artifacts },
        actor,
        "space-2",
      ),
    ).rejects.toThrow(SpaceExportNotFoundError);
  });

  it("is refused before the handler for anyone but the owner of the request's Space", () => {
    expect(() => assertSpaceRoleAllows("admin", ["spaces", "export"])).toThrow();
    expect(() => assertSpaceRoleAllows("member", ["spaces", "export"])).toThrow();
    expect(() => assertSpaceRoleAllows("owner", ["spaces", "export"])).not.toThrow();
  });
});

describe("prismaSpaceExportReader", () => {
  it("reads only the owner's rows and leaves members' conversations and uploads out", async () => {
    const calls: Record<string, unknown[]> = {};
    const model = (name: string) => ({
      findMany: vi.fn(async (args: unknown) => {
        calls[name] = [...(calls[name] ?? []), args];
        return [];
      }),
    });
    const db = {
      thread: model("thread"),
      artifact: model("artifact"),
      bot: model("bot"),
    } as unknown as PrismaClient;
    const read = prismaSpaceExportReader(db, { get: vi.fn() } as unknown as ArtifactStore, {
      spaceId: "space-1",
      userId: "user-1",
    });
    await read.threads(10);
    await read.artifacts(["a"]);
    await read.bots(5);
    expect(calls.thread![0]).toMatchObject({
      where: { spaceId: "space-1", userId: "user-1", memberUserId: null, deleteAfter: null },
    });
    expect(calls.artifact![0]).toMatchObject({
      where: { spaceId: "space-1", userId: "user-1", memberUserId: null },
    });
    const select = (calls.bot![0] as { select: Record<string, boolean> }).select;
    for (const field of ["webhookSecretId", "nativeConfig", "computerId", "micoPreferences"])
      expect(select).not.toHaveProperty(field);
  });
});
