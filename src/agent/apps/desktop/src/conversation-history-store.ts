import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import type { DesktopConversationScope, DesktopConversationText } from "@mycellios/contracts";
import { osSecretStoreUsable, type OsSecretStore } from "./local-data-key.js";
import { readPrivateFile, writePrivateFile } from "./setup-store.js";

export const CONVERSATION_HISTORY_FILE = "conversation-history-v1.enc";
const MAX_ENTRIES = 24;
const MAX_MESSAGES = 3;
const MAX_TEXT = 2500;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_FILE_BYTES = 1024 * 1024;

type Entry = { recorded: number; recent: DesktopConversationText[] };
type Stored = { v: 1; session: string; entries: Record<string, Entry> };

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

export function parseConversationScope(input: unknown): DesktopConversationScope | null {
  if (!input || typeof input !== "object") return null;
  const { userId, spaceId, botId, threadId } = input as Partial<DesktopConversationScope>;
  const valid = (value: unknown): value is string =>
    typeof value === "string" && /^[\w-]{1,160}$/.test(value);
  return valid(userId) && valid(spaceId) && valid(botId) && valid(threadId)
    ? { userId, spaceId, botId, threadId } : null;
}

function parseRecent(input: unknown): DesktopConversationText[] {
  if (!Array.isArray(input) || input.length > MAX_MESSAGES) return [];
  const valid = input.every(row => row && typeof row === "object" && typeof row.id === "string" &&
    row.id.length <= 200 && (row.role === "user" || row.role === "bot") &&
    typeof row.text === "string" && row.text.length <= MAX_TEXT);
  return valid ? input.map(({ id, role, text }) => ({ id, role, text })) : [];
}

/**
 * The last few plain-text messages of recently opened conversations, so Desktop can paint a
 * conversation while its authorized history read is pending. Never the source of truth: the
 * server snapshot replaces it, and actions, paging and full history always come from the server.
 *
 * The whole file is sealed with the OS secret store (DPAPI, Keychain, libsecret/kwallet) and
 * nothing is written without one. It belongs to one sign-in session: a record written by another
 * session is never read and is replaced on the next save; sign-out deletes the file.
 */
export function createConversationHistoryStore(profile: string, platform: NodeJS.Platform, secret: OsSecretStore) {
  const file = path.join(profile, CONVERSATION_HISTORY_FILE);
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = tail.then(operation);
    tail = result.catch(() => undefined);
    return result;
  };
  const readStored = async (session: string): Promise<Record<string, Entry>> => {
    if (!osSecretStoreUsable(platform, secret)) return {};
    try {
      const raw = await readPrivateFile(file, MAX_FILE_BYTES);
      if (!raw) return {};
      const parsed = JSON.parse(secret.decryptString(Buffer.from(raw, "base64"))) as Partial<Stored>;
      if (parsed?.v !== 1 || parsed.session !== digest(session) || !parsed.entries ||
        typeof parsed.entries !== "object" || Array.isArray(parsed.entries)) return {};
      return parsed.entries;
    } catch {
      return {};
    }
  };
  const key = (scope: DesktopConversationScope) =>
    digest(JSON.stringify([scope.userId, scope.spaceId, scope.botId, scope.threadId]));
  const fresh = (entry: Entry | undefined, now: number): entry is Entry =>
    Boolean(entry && typeof entry.recorded === "number" && now - entry.recorded >= 0 && now - entry.recorded <= MAX_AGE_MS);

  return {
    read(session: string, scope: DesktopConversationScope): Promise<DesktopConversationText[]> {
      return serial(async () => {
        const entry = (await readStored(session))[key(scope)];
        return fresh(entry, Date.now()) ? parseRecent(entry.recent) : [];
      });
    },
    save(session: string, scope: DesktopConversationScope, input: unknown): Promise<void> {
      const recent = parseRecent(input);
      const chat = key(scope);
      return serial(async () => {
        if (!osSecretStoreUsable(platform, secret)) return;
        const now = Date.now();
        const entries = await readStored(session);
        const previous = entries[chat];
        if (!recent.length && !previous) return;
        if (fresh(previous, now) && JSON.stringify(previous.recent) === JSON.stringify(recent)) return;
        if (recent.length) entries[chat] = { recent, recorded: now };
        else delete entries[chat];
        const kept = Object.entries(entries)
          .filter(([, entry]) => fresh(entry, now))
          .sort(([, a], [, b]) => b.recorded - a.recorded)
          .slice(0, MAX_ENTRIES);
        // Long multi-byte text can exceed the file bound: drop the oldest conversations first.
        for (; kept.length; kept.pop()) {
          const stored: Stored = { v: 1, session: digest(session), entries: Object.fromEntries(kept) };
          const encrypted = secret.encryptString(JSON.stringify(stored)).toString("base64");
          if (encrypted.length <= MAX_FILE_BYTES) return writePrivateFile(file, encrypted);
        }
        await rm(file, { force: true });
      });
    },
    /** Sign-out: nothing of the previous account's conversations stays on this PC. */
    clear(): Promise<void> {
      return serial(() => rm(file, { force: true }));
    },
  };
}
