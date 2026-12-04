import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CONVERSATION_HISTORY_FILE, createConversationHistoryStore, parseConversationScope } from "./conversation-history-store.js";

const scope = { userId: "owner", spaceId: "personal", botId: "mico", threadId: "thread" };
const recent = [{ id: "a", role: "bot" as const, text: "Recent message" }];
const secret = {
  isEncryptionAvailable: () => true,
  encryptString: vi.fn((plain: string) => Buffer.from(plain).reverse()),
  decryptString: (bytes: Buffer) => Buffer.from(bytes).reverse().toString(),
};
const folders: string[] = [];
async function profile() {
  const folder = await mkdtemp(path.join(os.tmpdir(), "mycellios-history-test-"));
  folders.push(folder);
  return folder;
}
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true })));
});

describe("Desktop conversation history", () => {
  it("reads only the authenticated session and exact conversation after reopening the store", async () => {
    const folder = await profile();
    const first = createConversationHistoryStore(folder, "win32", secret);
    await first.save("session", scope, recent);
    const file = await readFile(path.join(folder, CONVERSATION_HISTORY_FILE), "utf8");
    expect(file).not.toContain(recent[0]!.text);
    expect(file).not.toContain("session");
    const reopened = createConversationHistoryStore(folder, "win32", secret);
    await expect(reopened.read("session", scope)).resolves.toEqual(recent);
    await expect(reopened.read("other-session", scope)).resolves.toEqual([]);
    await expect(reopened.read("session", { ...scope, userId: "other-user" })).resolves.toEqual([]);
    await expect(reopened.read("session", { ...scope, spaceId: "other-space" })).resolves.toEqual([]);
    await expect(reopened.read("session", { ...scope, threadId: "other-thread" })).resolves.toEqual([]);
    await reopened.save("session", scope, []);
    await expect(first.read("session", scope)).resolves.toEqual([]);
  });

  it("replaces another session's records and deletes everything on sign-out", async () => {
    const folder = await profile();
    const store = createConversationHistoryStore(folder, "darwin", secret);
    await store.save("old-session", scope, recent);
    await store.save("new-session", { ...scope, threadId: "other" }, recent);
    // The new session never reads the old one, and the old one's text is gone from the file.
    await expect(store.read("old-session", scope)).resolves.toEqual([]);
    await expect(store.read("new-session", { ...scope, threadId: "other" })).resolves.toEqual(recent);
    await store.clear();
    await expect(stat(path.join(folder, CONVERSATION_HISTORY_FILE))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(store.read("new-session", { ...scope, threadId: "other" })).resolves.toEqual([]);
  });

  it("keeps at most 24 conversations for seven days and refuses oversized input", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    const folder = await profile();
    const store = createConversationHistoryStore(folder, "win32", secret);
    for (let index = 0; index < 26; index += 1) {
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 1, 0, index)));
      await store.save("session", { ...scope, threadId: `thread-${index}` }, recent);
    }
    await expect(store.read("session", { ...scope, threadId: "thread-0" })).resolves.toEqual([]);
    await expect(store.read("session", { ...scope, threadId: "thread-1" })).resolves.toEqual([]);
    await expect(store.read("session", { ...scope, threadId: "thread-2" })).resolves.toEqual(recent);
    vi.setSystemTime(new Date("2026-12-09T00:00:00Z"));
    await expect(store.read("session", { ...scope, threadId: "thread-25" })).resolves.toEqual([]);
    await store.save("session", scope, [...recent, ...recent, ...recent, ...recent]);
    await store.save("session", { ...scope, threadId: "long" }, [{ ...recent[0]!, text: "x".repeat(2501) }]);
    await expect(store.read("session", scope)).resolves.toEqual([]);
    await expect(store.read("session", { ...scope, threadId: "long" })).resolves.toEqual([]);
  });

  it("does not store message content without an OS secret store", async () => {
    const folder = await profile();
    const unprotected = createConversationHistoryStore(folder, "linux", {
      ...secret, getSelectedStorageBackend: () => "basic_text",
    });
    await unprotected.save("session", scope, recent);
    await expect(unprotected.read("session", scope)).resolves.toEqual([]);
    await expect(readFile(path.join(folder, CONVERSATION_HISTORY_FILE))).rejects.toMatchObject({ code: "ENOENT" });
    expect(parseConversationScope({ ...scope, threadId: "../other" })).toBeNull();
    expect(parseConversationScope({ ...scope, botId: undefined })).toBeNull();
  });
});
