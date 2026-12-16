import type {
  AdapterContext,
  ArtifactStore,
  ComputerRef,
  SandboxProvider,
} from "@mycellios/adapter-kit";
import type { MessageBlock } from "@mycellios/contracts";
import { ATTACHMENT_MAX_COUNT } from "@mycellios/contracts";
import type { PrismaClient } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import {
  attachWorkspaceFileToThread,
  currentTurnFilesInstruction,
  listRecentThreadFiles,
  materializeCurrentTurnFiles,
  materializeRecentThreadFiles,
  recentThreadFilesInstruction,
} from "./thread-artifacts.js";

describe("current-turn thread files", () => {
  it("rejects generated output above a lower configured attachment limit before storage", async () => {
    const put = vi.fn();
    await expect(
      attachWorkspaceFileToThread(
        {
          prisma: {} as PrismaClient,
          artifacts: { put } as unknown as ArtifactStore,
          maxUploadSizeBytes: 3,
        },
        {
          spaceId: "space",
          userId: "owner",
          botId: "bot",
          runId: "run",
          filePath: "generated.mp4",
          bytes: new Uint8Array(4),
          operationId: "op",
        },
      ),
    ).rejects.toThrow("attachment limit");
    expect(put).not.toHaveBeenCalled();
  });
  it("does not start the computer for a turn without attachments", async () => {
    const computer = vi.fn(async () => ({}) as ComputerRef);
    const files = await materializeCurrentTurnFiles(
      {
        prisma: {} as PrismaClient,
        artifacts: {} as ArtifactStore,
        sandbox: {} as SandboxProvider,
      },
      [{ kind: "text", text: "Sweep the inbox" }],
      {
        context: {
          operationId: "run-1",
          traceId: "run-1",
          spaceId: "space-1",
          userId: "user-1",
          botId: "bot-1",
          signal: new AbortController().signal,
        },
        computer,
        computerMode: "team",
      },
    );
    expect(files).toEqual([]);
    expect(computer).not.toHaveBeenCalled();
  });
  it("materializes uploads above 10 MiB when allowed by the server", async () => {
    const bytes = new Uint8Array(11 * 1024 * 1024);
    const writeFile = vi.fn().mockResolvedValue(undefined);
    const deps = {
      prisma: {
        artifact: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: "file-1",
              storageKey: "stored-1",
              name: "notes.txt",
              mimeType: "text/plain",
              size: bytes.length,
            },
          ]),
        },
      } as unknown as PrismaClient,
      artifacts: { get: vi.fn().mockResolvedValue(bytes) } as unknown as ArtifactStore,
      sandbox: { writeFile } as unknown as SandboxProvider,
      maxUploadSizeBytes: 12 * 1024 * 1024,
    };
    const blocks: MessageBlock[] = [
      {
        kind: "file",
        artifactId: "file-1",
        name: "notes.txt",
        mimeType: "text/plain",
        size: bytes.length,
      },
    ];
    const input = {
      context: {
        operationId: "run-1",
        traceId: "run-1",
        spaceId: "space-1",
        userId: "user-1",
        botId: "bot-1",
        signal: new AbortController().signal,
      },
      computer: async () =>
        ({ id: "computer-1", kind: "fake", providerRef: "fake-1" }) as ComputerRef,
      computerMode: "team" as const,
    };
    await expect(materializeCurrentTurnFiles(deps, blocks, input)).resolves.toHaveLength(1);
    expect(writeFile).toHaveBeenCalledOnce();
    writeFile.mockClear();
    await expect(
      materializeCurrentTurnFiles({ ...deps, maxUploadSizeBytes: 2 * 1024 * 1024 }, blocks, input),
    ).rejects.toThrow("2 MiB limit");
    expect(writeFile).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "checkpoints attachment creation in its transaction (failure: %s)",
    async (fail) => {
      const row = {
        id: "artifact",
        name: "generated.mp4",
        mimeType: "video/mp4",
        size: 4,
        storageKey: "stored",
      };
      const artifact = {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue(row),
      };
      const tx = { artifact, $queryRaw: vi.fn().mockResolvedValue([]) };
      const remove = vi.fn().mockResolvedValue(undefined);
      const onAttached = vi.fn(async (client, attached) => {
        expect(client).toBe(tx);
        expect(attached).toBe(row);
        if (fail) throw new Error("checkpoint failed");
      });
      const result = attachWorkspaceFileToThread(
        {
          prisma: {
            artifact,
            $transaction: async (work: (client: typeof tx) => Promise<unknown>) => work(tx),
          } as unknown as PrismaClient,
          artifacts: {
            put: vi.fn().mockResolvedValue({ id: "stored" }),
            remove,
          } as unknown as ArtifactStore,
        },
        {
          spaceId: "space",
          userId: "owner",
          botId: "bot",
          runId: "run",
          filePath: "generated.mp4",
          bytes: new Uint8Array([1, 2, 3, 4]),
          operationId: "op",
          onAttached,
        },
      );
      if (fail) {
        await expect(result).rejects.toThrow("checkpoint failed");
        expect(remove).toHaveBeenCalledWith("stored", expect.anything());
      } else {
        await expect(result).resolves.toMatchObject({
          artifactId: "artifact",
          block: { kind: "file", mimeType: "video/mp4" },
        });
        expect(remove).not.toHaveBeenCalled();
      }
      expect(onAttached).toHaveBeenCalledTimes(1);
    },
  );
  it("removes stored bytes when artifact metadata cannot be created", async () => {
    const remove = vi.fn().mockResolvedValue(undefined);
    const failure = new Error("database unavailable");
    const artifact = {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockRejectedValue(failure),
    };
    const tx = { artifact, $queryRaw: vi.fn().mockResolvedValue([{ lock: "1" }]) };

    await expect(
      attachWorkspaceFileToThread(
        {
          prisma: {
            artifact,
            $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx),
          } as unknown as PrismaClient,
          artifacts: {
            put: vi.fn().mockResolvedValue({ id: "stored-1", hash: "hash" }),
            remove,
          } as unknown as ArtifactStore,
        },
        {
          spaceId: "workspace-1",
          userId: "user-1",
          botId: "bot-1",
          runId: "run-1",
          filePath: "report.pdf",
          bytes: new Uint8Array([1, 2, 3]),
          operationId: "attach-1",
        },
      ),
    ).rejects.toBe(failure);
    expect(remove).toHaveBeenCalledWith(
      "stored-1",
      expect.objectContaining({ spaceId: "workspace-1", botId: "bot-1" }),
    );
  });

  it.each([
    ["video/mp4", ".mp4"],
    ["audio/mpeg", ".mp3"],
    ["audio/wav", ".wav"],
    ["audio/ogg", ".ogg"],
    ["audio/mp4", ".m4a"],
    ["application/pdf", ".pdf"],
    ["application/zip", ".zip"],
    ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".docx"],
    ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".xlsx"],
    // Opaque files keep their own suffix so tools that choose a reader by extension work.
    ["application/octet-stream", ".xls"],
  ])(
    "copies %s attachments into the bot workspace and describes their paths",
    async (mimeType, extension) => {
      const findMany = vi.fn().mockResolvedValue([
        {
          id: "artifact-1",
          spaceId: "workspace-1",
          botId: "bot-1",
          name: `../quarterly report${extension}`,
          mimeType,
          size: 4,
          storageKey: "stored-1",
        },
      ]);
      const get = vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
      const writeFile = vi.fn().mockResolvedValue(undefined);
      const markWorkspaceDirty = vi.fn();
      const context: AdapterContext & { botId: string } = {
        operationId: "run-1",
        traceId: "run-1",
        spaceId: "workspace-1",
        userId: "user-1",
        botId: "bot-1",
        runId: "run-1",
        signal: new AbortController().signal,
      };
      const computer: ComputerRef = {
        id: "computer-1",
        botId: "bot-1",
        kind: "fake",
        providerRef: "fake-1",
      };
      const blocks: MessageBlock[] = [
        {
          kind: "file",
          artifactId: "artifact-1",
          name: `../quarterly report${extension}`,
          mimeType,
          size: 4,
        },
      ];

      const files = await materializeCurrentTurnFiles(
        {
          prisma: { artifact: { findMany } } as unknown as PrismaClient,
          artifacts: { get } as unknown as ArtifactStore,
          sandbox: { writeFile } as unknown as SandboxProvider,
        },
        blocks,
        { context, computer: async () => computer, computerMode: "team", markWorkspaceDirty },
      );

      expect(get).toHaveBeenCalledWith("stored-1", context);
      expect(writeFile).toHaveBeenCalledWith(
        computer,
        {
          path: `bots/bot-1/attachments/artifact-1${extension}`,
          content: new Uint8Array([1, 2, 3, 4]),
        },
        context,
      );
      expect(markWorkspaceDirty).toHaveBeenCalledOnce();
      expect(markWorkspaceDirty.mock.invocationCallOrder[0]).toBeLessThan(
        writeFile.mock.invocationCallOrder[0]!,
      );
      expect(files).toEqual([
        {
          name: `../quarterly report${extension}`,
          mimeType,
          size: 4,
          path: `attachments/artifact-1${extension}`,
        },
      ]);
      expect(currentTurnFilesInstruction(files)).toContain(`"attachments/artifact-1${extension}"`);
    },
  );

  it("also materializes image attachments, not just files", async () => {
    // A photo attached in chat is only handed to the model as inline vision
    // content otherwise (loadCurrentTurnImages) — a bot that needs the actual
    // bytes (to forward, re-attach, or hand to a shell tool) needs this too.
    const findMany = vi.fn().mockResolvedValue([
      {
        id: "image-1",
        spaceId: "workspace-1",
        botId: "bot-1",
        name: "photo.png",
        mimeType: "image/png",
        size: 4,
        storageKey: "stored-image-1",
      },
    ]);
    const get = vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
    const writeFile = vi.fn().mockResolvedValue(undefined);
    const files = await materializeCurrentTurnFiles(
      {
        prisma: { artifact: { findMany } } as unknown as PrismaClient,
        artifacts: { get } as unknown as ArtifactStore,
        sandbox: { writeFile } as unknown as SandboxProvider,
      },
      [
        {
          kind: "image",
          artifactId: "image-1",
          name: "photo.png",
          mimeType: "image/png",
        },
      ],
      {
        context: {
          operationId: "run-1",
          traceId: "run-1",
          spaceId: "workspace-1",
          userId: "user-1",
          botId: "bot-1",
          signal: new AbortController().signal,
        },
        computer: async () => ({
          id: "computer-1",
          botId: "bot-1",
          kind: "fake",
          providerRef: "fake-1",
        }),
        computerMode: "team",
      },
    );

    expect(get).toHaveBeenCalledWith("stored-image-1", expect.objectContaining({ botId: "bot-1" }));
    expect(writeFile).toHaveBeenCalledWith(
      expect.objectContaining({ id: "computer-1" }),
      { path: "bots/bot-1/attachments/image-1.png", content: new Uint8Array([1, 2, 3, 4]) },
      expect.objectContaining({ botId: "bot-1" }),
    );
    expect(files).toEqual([
      { name: "photo.png", mimeType: "image/png", size: 4, path: "attachments/image-1.png" },
    ]);
  });
});

describe("recent thread files", () => {
  it.each(["team", "dedicated"] as const)(
    "preserves edited recent files and lists them in %s mode",
    async (computerMode) => {
      const block = {
        kind: "file" as const,
        artifactId: "notes",
        name: "notes.txt",
        mimeType: "text/plain",
        size: 8,
      };
      const get = vi.fn().mockRejectedValue(new Error("original unavailable"));
      const readFile = vi.fn().mockResolvedValue(new TextEncoder().encode("edited"));
      const writeFile = vi.fn();
      const markWorkspaceDirty = vi.fn();
      const files = await materializeRecentThreadFiles(
        {
          prisma: {
            artifact: {
              findMany: vi
                .fn()
                .mockResolvedValue([{ ...block, id: "notes", storageKey: "stored" }]),
            },
          } as unknown as PrismaClient,
          artifacts: { get } as unknown as ArtifactStore,
          sandbox: { readFile, writeFile } as unknown as SandboxProvider,
        },
        [{ id: "earlier", role: "user" }],
        [{ id: "earlier", blocks: [block] }],
        {
          context: {
            operationId: "run",
            traceId: "run",
            spaceId: "space",
            userId: "user",
            botId: "bot",
            signal: new AbortController().signal,
          },
          computer: async () =>
            ({ id: "computer", kind: "fake", providerRef: "fake" }) as ComputerRef,
          computerMode,
          maxTurns: 3,
          markWorkspaceDirty,
        },
      );
      expect(readFile).toHaveBeenCalledWith(
        expect.anything(),
        computerMode === "team" ? "bots/bot/attachments/notes.txt" : "attachments/notes.txt",
        expect.anything(),
      );
      expect(get).not.toHaveBeenCalled();
      expect(writeFile).not.toHaveBeenCalled();
      expect(markWorkspaceDirty).not.toHaveBeenCalled();
      expect(recentThreadFilesInstruction(files)).toContain('"attachments/notes.txt"');
    },
  );

  it.each([1, 3])("counts successful files within %s eligible turns", async (maxTurns) => {
    const block = (id: string): MessageBlock => ({
      kind: "file",
      artifactId: id,
      name: `${id}.txt`,
      mimeType: "text/plain",
      size: 3,
    });
    const findMany = vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.map((id) => ({
        id,
        name: `${id}.txt`,
        mimeType: "text/plain",
        size: 3,
        storageKey: id,
      })),
    );
    const get = vi.fn(async (id: string) => {
      if (id.startsWith("missing")) throw new Error("unreadable");
      return new Uint8Array([1, 2, 3]);
    });
    const readFile = vi.fn(async (_computer, path: string) => {
      if (path.endsWith("existing.txt")) return new Uint8Array();
      throw new Error("existence check failed");
    });
    const writeFile = vi.fn().mockResolvedValue(undefined);
    const markWorkspaceDirty = vi.fn();
    // One fewer readable file than the budget so the cap still binds after the
    // unreadable newest turn is skipped, whatever ATTACHMENT_MAX_COUNT is.
    const readable = Array.from({ length: ATTACHMENT_MAX_COUNT - 1 }, (_, index) =>
      block(`file-${index}`),
    ) as Array<Extract<MessageBlock, { kind: "file" }>>;
    const files = await materializeRecentThreadFiles(
      {
        prisma: { artifact: { findMany } } as unknown as PrismaClient,
        artifacts: { get } as unknown as ArtifactStore,
        sandbox: { readFile, writeFile } as unknown as SandboxProvider,
      },
      ["outside", "old", "middle", "new", "current"].map((id) => ({ id, role: "user" })),
      [
        { id: "outside", blocks: [block("outside")] },
        { id: "old", blocks: [block("extra"), block("last")] },
        { id: "middle", blocks: [block("existing"), ...readable] },
        {
          id: "new",
          blocks: Array.from({ length: ATTACHMENT_MAX_COUNT }, (_, i) => block(`missing-${i}`)),
        },
        { id: "current", blocks: [block("current")] },
      ],
      {
        context: {
          operationId: "run",
          traceId: "run",
          spaceId: "space",
          userId: "user",
          botId: "bot",
          signal: new AbortController().signal,
        },
        computer: async () =>
          ({ id: "computer", kind: "fake", providerRef: "fake" }) as ComputerRef,
        computerMode: "team",
        maxTurns,
        skipMessageId: "current",
        markWorkspaceDirty,
      },
    );
    const newestFirst = [...readable].reverse().map((file) => file.name);
    expect(files.map((file) => file.name)).toEqual(
      maxTurns === 1 ? [] : [...newestFirst, "existing.txt"],
    );
    expect(files).toHaveLength(maxTurns === 1 ? 0 : ATTACHMENT_MAX_COUNT);
    expect(writeFile).toHaveBeenCalledTimes(maxTurns === 1 ? 0 : newestFirst.length);
    expect(markWorkspaceDirty).not.toHaveBeenCalled();
    expect(get.mock.calls.map(([id]) => id)).toEqual([
      ...Array.from(
        { length: ATTACHMENT_MAX_COUNT },
        (_, index) => `missing-${ATTACHMENT_MAX_COUNT - 1 - index}`,
      ),
      ...(maxTurns === 1 ? [] : newestFirst.map((name) => name.replace(/\.txt$/, ""))),
    ]);
  });

  it("copies attachments from earlier turns the run is answering, skipping unreadable ones", async () => {
    const findMany = vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in[0] === "image-1"
        ? [
            {
              id: "image-1",
              name: "screenshot.png",
              mimeType: "image/png",
              size: 3,
              storageKey: "stored-image-1",
            },
          ]
        : [],
    );
    const writeFile = vi.fn().mockResolvedValue(undefined);
    const context = {
      operationId: "run-1",
      traceId: "run-1",
      spaceId: "space-1",
      userId: "user-1",
      botId: "bot-1",
      signal: new AbortController().signal,
    };
    const files = await materializeRecentThreadFiles(
      {
        prisma: { artifact: { findMany } } as unknown as PrismaClient,
        artifacts: {
          get: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
        } as unknown as ArtifactStore,
        sandbox: {
          writeFile,
          readFile: vi.fn().mockRejectedValue(new Error("missing")),
        } as unknown as SandboxProvider,
      },
      [
        { id: "transcript-image", role: "user" },
        { id: "reply", role: "assistant" },
        { id: "transcript-request", role: "user" },
        { id: "run-message", role: "user" },
      ],
      [
        {
          id: "transcript-image",
          blocks: [
            { kind: "text", text: "here it is" },
            { kind: "image", artifactId: "image-1", name: "screenshot.png", mimeType: "image/png" },
            { kind: "image", artifactId: "deleted-1", name: "old.png", mimeType: "image/png" },
          ],
        },
        { id: "reply", blocks: [{ kind: "text", text: "I can see it" }] },
        { id: "transcript-request", blocks: [{ kind: "text", text: "put it in Linear" }] },
        { id: "run-message", blocks: [{ kind: "text", text: "Slack message: put it in Linear" }] },
      ],
      {
        context,
        computer: async () =>
          ({ id: "computer-1", kind: "fake", providerRef: "fake-1" }) as ComputerRef,
        computerMode: "team",
        maxTurns: 3,
      },
    );

    expect(writeFile).toHaveBeenCalledOnce();
    expect(writeFile).toHaveBeenCalledWith(
      expect.objectContaining({ id: "computer-1" }),
      { path: "bots/bot-1/attachments/image-1.png", content: new Uint8Array([1, 2, 3]) },
      context,
    );
    expect(recentThreadFilesInstruction(files)).toBe(
      [
        "Files attached earlier in this conversation are also on your computer:",
        '- "screenshot.png" (image/png, 3 bytes): "attachments/image-1.png"',
      ].join("\n"),
    );
  });
});

describe("pictures the Mico generated are found next to the files it was sent", () => {
  const context = {
    operationId: "run",
    traceId: "run",
    spaceId: "space",
    userId: "user",
    botId: "bot",
    signal: new AbortController().signal,
  };
  const row = (id: string, name: string) => ({ id, name, mimeType: "image/png", size: 3 });
  const prisma = (rows: ReturnType<typeof row>[]) =>
    ({
      artifact: {
        findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
          rows.filter((item) => where.id.in.includes(item.id)),
        ),
      },
    }) as unknown as PrismaClient;
  const image = (artifactId: string, name: string) =>
    ({ kind: "image", artifactId, name }) as unknown as MessageBlock;

  it("lists an image the Mico made in answer to a message that had no attachment", async () => {
    const files = await listRecentThreadFiles(
      { prisma: prisma([row("gen-1", "generated-1.png")]) },
      [
        { id: "u1", role: "user" },
        { id: "a1", role: "assistant" },
        { id: "u2", role: "user" },
      ],
      [
        { id: "u1", blocks: [] },
        { id: "a1", blocks: [image("gen-1", "generated-1.png")] },
        { id: "u2", blocks: [] },
      ],
      { context, skipMessageId: "u2", maxTurns: 3 },
    );
    expect(files.map((file) => file.path)).toEqual(["attachments/gen-1.png"]);
  });

  it("only looks back as far as the last user messages, so a long chat does not copy every old picture", async () => {
    const history = [
      { id: "a0", role: "assistant" },
      { id: "u1", role: "user" },
      { id: "a1", role: "assistant" },
      { id: "u2", role: "user" },
      { id: "a2", role: "assistant" },
      { id: "u3", role: "user" },
      { id: "a3", role: "assistant" },
      { id: "u4", role: "user" },
    ];
    const messages = [
      { id: "a0", blocks: [image("old", "old.png")] },
      { id: "a1", blocks: [image("gen-1", "generated-1.png")] },
      { id: "a2", blocks: [image("gen-2", "generated-2.png")] },
      { id: "a3", blocks: [image("gen-3", "generated-3.png")] },
    ];
    const files = await listRecentThreadFiles(
      {
        prisma: prisma([
          row("old", "old.png"),
          row("gen-1", "generated-1.png"),
          row("gen-2", "generated-2.png"),
          row("gen-3", "generated-3.png"),
        ]),
      },
      history,
      messages,
      { context, skipMessageId: "u4", maxTurns: 3 },
    );
    expect(files.map((file) => file.path)).toEqual([
      "attachments/gen-3.png",
      "attachments/gen-2.png",
      "attachments/gen-1.png",
    ]);
  });

  it("keeps the user's own attachments counted as before alongside generated ones", async () => {
    const files = await listRecentThreadFiles(
      { prisma: prisma([row("up-1", "photo.png"), row("gen-1", "generated-1.png")]) },
      [
        { id: "u1", role: "user" },
        { id: "a1", role: "assistant" },
        { id: "u2", role: "user" },
      ],
      [
        { id: "u1", blocks: [image("up-1", "photo.png")] },
        { id: "a1", blocks: [image("gen-1", "generated-1.png")] },
        { id: "u2", blocks: [] },
      ],
      { context, skipMessageId: "u2", maxTurns: 3 },
    );
    expect(files.map((file) => file.path)).toEqual([
      "attachments/up-1.png",
      "attachments/gen-1.png",
    ]);
  });

  it("never lets a generated picture push out a file the user sent", async () => {
    const uploads = Array.from({ length: 20 }, (_, index) => row(`up-${index}`, `f${index}.png`));
    const files = await listRecentThreadFiles(
      { prisma: prisma([...uploads, row("gen-1", "generated-1.png")]) },
      [
        { id: "u1", role: "user" },
        { id: "a1", role: "assistant" },
        { id: "u2", role: "user" },
      ],
      [
        { id: "u1", blocks: uploads.map((item) => image(item.id, item.name)) },
        { id: "a1", blocks: [image("gen-1", "generated-1.png")] },
        { id: "u2", blocks: [] },
      ],
      { context, skipMessageId: "u2", maxTurns: 3 },
    );
    expect(files).toHaveLength(20);
    expect(files.every((file) => file.path.startsWith("attachments/up-"))).toBe(true);
  });

  it("ignores a generated block without an artifact id instead of failing the lookup", async () => {
    const files = await listRecentThreadFiles(
      { prisma: prisma([row("gen-1", "generated-1.png")]) },
      [
        { id: "a1", role: "assistant" },
        { id: "u1", role: "user" },
      ],
      [
        {
          id: "a1",
          blocks: [
            { kind: "image", name: "broken.png" } as unknown as MessageBlock,
            image("gen-1", "generated-1.png"),
          ],
        },
        { id: "u1", blocks: [] },
      ],
      { context, skipMessageId: "u1", maxTurns: 3 },
    );
    expect(files.map((file) => file.path)).toEqual(["attachments/gen-1.png"]);
  });
});
