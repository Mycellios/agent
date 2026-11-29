import type { AdapterContext } from "@mycellios/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { MarkdownMemoryStore } from "./index.js";

const context: AdapterContext = {
  operationId: "read-memory",
  traceId: "read-memory",
  spaceId: "workspace-1",
  userId: "user-1",
  signal: new AbortController().signal,
};

describe("memory store contract shape", () => {
  it("reads the most recently updated documents first", async () => {
    const updatedAt = new Date("2026-08-16T10:00:00.000Z");
    const findMany = vi
      .fn()
      .mockResolvedValue([
        { id: "memory-1", path: "facts.md", content: "A fact", revision: 3, updatedAt },
      ]);
    const store = new MarkdownMemoryStore({ memoryDocument: { findMany } } as never);

    await expect(store.read({ scope: "bot", botId: "bot-1" }, context)).resolves.toEqual({
      documents: [
        {
          id: "memory-1",
          path: "facts.md",
          content: "A fact",
          revision: 3,
          updatedAt: updatedAt.toISOString(),
        },
      ],
    });
    expect(findMany).toHaveBeenCalledWith({
      where: {
        spaceId: "workspace-1",
        userId: "user-1",
        scope: "bot",
        botId: "bot-1",
        AND:[{OR:[{taskThreadId:null}]}],
      },
      orderBy: [{ updatedAt: "desc" }, { path: "asc" }],
    });
  });

  it("reads through the configured document reader with the same filter and order", async () => {
    const updatedAt = new Date("2026-08-16T10:00:00.000Z");
    const findMany = vi.fn();
    const readDocuments = vi.fn().mockResolvedValue([
      { id: "memory-1", path: "facts.md", content: "A fact", revision: 3, updatedAt, inclusion: "essential", userControlled: false, taskThreadId: null },
    ]);
    const store = new MarkdownMemoryStore({ memoryDocument: { findMany } } as never, { readDocuments });

    const snapshot = await store.read({ scope: "bot", botId: "bot-1" }, context);
    expect(snapshot.documents).toEqual([
      expect.objectContaining({ id: "memory-1", content: "A fact", inclusion: "essential", updatedAt: updatedAt.toISOString() }),
    ]);
    expect(findMany).not.toHaveBeenCalled();
    expect(readDocuments).toHaveBeenCalledWith({
      where: {
        spaceId: "workspace-1",
        userId: "user-1",
        scope: "bot",
        botId: "bot-1",
        AND:[{OR:[{taskThreadId:null}]}],
      },
      orderBy: [{ updatedAt: "desc" }, { path: "asc" }],
      spaceId: "workspace-1",
      userId: "user-1",
    });
  });

  it("removes one document by scope, bot and path inside the caller's space", async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const store = new MarkdownMemoryStore({ memoryDocument: { deleteMany } } as never);
    await expect(
      store.remove(
        { id: "memory-9", scope: "bot", botId: "bot-1", path: "projects/retired.md" },
        context,
      ),
    ).resolves.toEqual({ removed: true });
    expect(deleteMany).toHaveBeenCalledWith({
      where: {
        id: "memory-9",
        spaceId: "workspace-1",
        userId: "user-1",
        scope: "bot",
        botId: "bot-1",
        path: "projects/retired.md",
      },
    });
  });

  it("returns false for a missing user document without touching bot memory", async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 0 });
    const store = new MarkdownMemoryStore({ memoryDocument: { deleteMany } } as never);
    await expect(
      store.remove({ id: "missing", scope: "user", path: "projects/retired.md" }, context),
    ).resolves.toEqual({ removed: false });
    expect(deleteMany).toHaveBeenCalledWith({
      where: {
        id: "missing",
        spaceId: "workspace-1",
        userId: "user-1",
        scope: "user",
        botId: null,
        path: "projects/retired.md",
      },
    });
  });
});
