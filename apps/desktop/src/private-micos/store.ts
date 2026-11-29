import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { mkdir, readdir, rm } from "node:fs/promises";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type {
  PrivateAttachment,
  PrivateConversation,
  PrivateMcpServerInput,
  PrivateMessage,
  PrivateMico,
  PrivateMicoArchive,
  PrivateMicoEngine,
  PrivateNote,
} from "@mycellios/contracts";

/**
 * The encrypted local store of Private Micos (specs/private-mico/spec.md): one SQLite file per
 * account scope in the Desktop profile. Every value that carries content (names, instructions,
 * engine choices, conversation titles, messages, note names and notes) is sealed row by row
 * with AES-256-GCM, bound to its table and row identity. Only identifiers, sequence numbers and
 * timestamps are readable without the key, which the OS keychain wraps (local-data-key.ts).
 * Nothing in this module logs; errors never include stored content.
 */

export type SqliteOpen = (file: string) => DatabaseSync;

/** node:sqlite when this Node/Electron build has it; null means Private Micos are unavailable. */
export async function loadSqlite(): Promise<SqliteOpen | null> {
  try {
    const { DatabaseSync } = await import("node:sqlite");
    return (file) => new DatabaseSync(file);
  } catch {
    return null;
  }
}

const SCHEMA_VERSION = "1";
const SEAL_VERSION = 1;
const SCOPE = /^[a-f0-9]{64}$/;

export class PrivateStoreError extends Error {
  constructor(readonly code: "not_found" | "revision" | "corrupt" | "scope") {
    super(
      code === "not_found" ? "This private item no longer exists."
        : code === "revision" ? "This Private Mico changed since you opened it. Reopen it and try again."
        : code === "scope" ? "The private store belongs to another account."
        : "The private store could not be read.",
    );
  }
}

/** Seals one value; the associated data binds it to the row it belongs to. */
export function sealValue(key: Buffer, aad: string, plaintext: string): Uint8Array {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([SEAL_VERSION]), iv, cipher.getAuthTag(), body]);
}

export function openValue(key: Buffer, aad: string, sealed: Uint8Array): string {
  const value = Buffer.from(sealed);
  if (value.length < 29 || value[0] !== SEAL_VERSION) throw new PrivateStoreError("corrupt");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, value.subarray(1, 13));
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(value.subarray(13, 29));
    return Buffer.concat([decipher.update(value.subarray(29)), decipher.final()]).toString("utf8");
  } catch {
    throw new PrivateStoreError("corrupt");
  }
}

const newId = (prefix: "pmico" | "pconv" | "pmsg" | "pmcp") => `${prefix}_${randomBytes(16).toString("hex")}`;
const iso = (ms: number) => new Date(ms).toISOString();

type MicoBody = {
  name: string;
  instructions: string;
  engine: PrivateMicoEngine;
  mcpServerIds?: string[];
  /** Milliseconds when the person allowed Credits in Desktop's dialog. */
  creditsAllowedAt?: number;
};
type MessageBody = { role: "user" | "assistant"; text: string; incomplete?: true; attachments?: PrivateAttachment[] };
/** A local MCP server as it launches; only native main ever reads the environment values. */
export type PrivateMcpLaunch = { id: string; name: string; command: string; args: string[]; env: Record<string, string>; createdAt: string };
type McpBody = Required<PrivateMcpServerInput>;
type Row = Record<string, string | number | bigint | Uint8Array | null>;

export function privateStoreFile(dir: string, scope: string) {
  if (!SCOPE.test(scope)) throw new PrivateStoreError("scope");
  return path.join(dir, `${scope}.db`);
}

/** Deletes every private store except the one for `keepScope` (all of them when absent). */
export async function removePrivateStores(dir: string, keepScope?: string) {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  for (const name of names) {
    const match = /^([a-f0-9]{64})\.db(?:-wal|-shm|-journal)?$/.exec(name);
    if (match && match[1] !== keepScope) await rm(path.join(dir, name), { force: true });
    if (name === "workspaces") {
      for (const scope of await readdir(path.join(dir, name)).catch(() => [] as string[]))
        if (scope !== keepScope) await rm(path.join(dir, name, scope), { recursive: true, force: true });
    }
  }
}

export class PrivateMicoStore {
  private readonly rowKey: Buffer;
  private readonly indexKey: Buffer;

  private constructor(
    private readonly db: DatabaseSync,
    readonly scope: string,
    key: Buffer,
    private readonly now: () => number,
  ) {
    this.rowKey = createHmac("sha256", key).update("mycellios/private-micos/rows/v1").digest();
    this.indexKey = createHmac("sha256", key).update("mycellios/private-micos/index/v1").digest();
  }

  static async open(options: { dir: string; scope: string; key: Buffer; sqlite: SqliteOpen; now?: () => number }) {
    if (options.key.length !== 32) throw new PrivateStoreError("corrupt");
    await mkdir(options.dir, { recursive: true, mode: 0o700 });
    const db = options.sqlite(privateStoreFile(options.dir, options.scope));
    try {
      db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        PRAGMA secure_delete = ON;
        CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS micos (
          id TEXT PRIMARY KEY, revision INTEGER NOT NULL,
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, body BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS conversations (
          id TEXT PRIMARY KEY, mico_id TEXT NOT NULL REFERENCES micos(id) ON DELETE CASCADE,
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
          last_seq INTEGER NOT NULL DEFAULT 0, body BLOB NOT NULL);
        CREATE INDEX IF NOT EXISTS conversations_mico ON conversations (mico_id, updated_at);
        CREATE TABLE IF NOT EXISTS messages (
          conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL, id TEXT NOT NULL UNIQUE, client_digest TEXT,
          created_at INTEGER NOT NULL, body BLOB NOT NULL,
          PRIMARY KEY (conversation_id, seq));
        CREATE UNIQUE INDEX IF NOT EXISTS messages_client
          ON messages (conversation_id, client_digest) WHERE client_digest IS NOT NULL;
        CREATE TABLE IF NOT EXISTS notes (
          mico_id TEXT NOT NULL REFERENCES micos(id) ON DELETE CASCADE,
          path_digest TEXT NOT NULL, updated_at INTEGER NOT NULL, body BLOB NOT NULL,
          PRIMARY KEY (mico_id, path_digest));
        CREATE TABLE IF NOT EXISTS secrets (name TEXT PRIMARY KEY, body BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS mcp_servers (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, body BLOB NOT NULL);
      `);
      const store = new PrivateMicoStore(db, options.scope, options.key, options.now ?? Date.now);
      store.checkMeta();
      return store;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  close() {
    if (this.db.isOpen) this.db.close();
  }

  /** The file must belong to this scope and open with this key; anything else is refused. */
  private checkMeta() {
    const get = this.db.prepare("SELECT value FROM meta WHERE key = ?");
    const scope = get.get("scope") as Row | undefined;
    const probe = get.get("probe") as Row | undefined;
    if (!scope) {
      const set = this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
      this.transaction(() => {
        set.run("schema", SCHEMA_VERSION);
        set.run("scope", this.scope);
        set.run("probe", Buffer.from(sealValue(this.rowKey, "meta:probe", this.scope)).toString("base64"));
      });
      return;
    }
    if (scope.value !== this.scope) throw new PrivateStoreError("scope");
    if (!probe || openValue(this.rowKey, "meta:probe", Buffer.from(String(probe.value), "base64")) !== this.scope)
      throw new PrivateStoreError("corrupt");
  }

  private transaction<T>(work: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  private seal(aad: string, value: unknown) {
    return sealValue(this.rowKey, aad, JSON.stringify(value));
  }

  private open<T>(aad: string, value: unknown): T {
    if (!(value instanceof Uint8Array)) throw new PrivateStoreError("corrupt");
    return JSON.parse(openValue(this.rowKey, aad, value)) as T;
  }

  private digest(...parts: string[]) {
    return createHmac("sha256", this.indexKey).update(parts.join("\0")).digest("hex");
  }

  private mico(row: Row): PrivateMico {
    const id = String(row.id);
    const body = this.open<MicoBody>(`micos:${id}`, row.body);
    return {
      id,
      name: body.name,
      instructions: body.instructions,
      engine: body.engine,
      mcpServerIds: body.mcpServerIds ?? [],
      creditsAllowedAt: body.creditsAllowedAt === undefined ? null : iso(body.creditsAllowedAt),
      revision: Number(row.revision),
      createdAt: iso(Number(row.created_at)),
      updatedAt: iso(Number(row.updated_at)),
    };
  }

  listMicos(): PrivateMico[] {
    const rows = this.db.prepare("SELECT * FROM micos ORDER BY created_at, id").all() as Row[];
    return rows.map((row) => this.mico(row));
  }

  getMico(id: string): PrivateMico {
    const row = this.db.prepare("SELECT * FROM micos WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new PrivateStoreError("not_found");
    return this.mico(row);
  }

  createMico(input: MicoBody): PrivateMico {
    const id = newId("pmico"), now = this.now();
    this.db
      .prepare("INSERT INTO micos (id, revision, created_at, updated_at, body) VALUES (?, 1, ?, ?, ?)")
      .run(id, now, now, this.seal(`micos:${id}`, input));
    return this.getMico(id);
  }

  private micoBody(id: string): { body: MicoBody; revision: number } {
    const row = this.db.prepare("SELECT * FROM micos WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new PrivateStoreError("not_found");
    return { body: this.open<MicoBody>(`micos:${id}`, row.body), revision: Number(row.revision) };
  }

  /** Name, instructions, engine and enabled MCP servers; Credits change only through setCredits. */
  updateMico(
    input: { id: string; expectedRevision: number } & Partial<Pick<MicoBody, "name" | "instructions" | "engine" | "mcpServerIds">>,
  ): PrivateMico {
    return this.transaction(() => {
      const current = this.micoBody(input.id);
      if (current.revision !== input.expectedRevision) throw new PrivateStoreError("revision");
      if (input.mcpServerIds?.some((id) => !this.hasMcpServer(id))) throw new PrivateStoreError("not_found");
      const body: MicoBody = {
        ...current.body,
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
        ...(input.engine !== undefined ? { engine: input.engine } : {}),
        ...(input.mcpServerIds !== undefined ? { mcpServerIds: [...new Set(input.mcpServerIds)] } : {}),
      };
      this.writeMico(input.id, current.revision, body);
      return this.getMico(input.id);
    });
  }

  /** Records or withdraws the person's consent to Credits for one Mico (a new revision either way). */
  setCredits(id: string, allowed: boolean): PrivateMico {
    return this.transaction(() => {
      const current = this.micoBody(id);
      const { creditsAllowedAt: _previous, ...rest } = current.body;
      this.writeMico(id, current.revision, allowed ? { ...rest, creditsAllowedAt: this.now() } : rest);
      return this.getMico(id);
    });
  }

  private writeMico(id: string, revision: number, body: MicoBody) {
    this.db
      .prepare("UPDATE micos SET revision = revision + 1, updated_at = ?, body = ? WHERE id = ? AND revision = ?")
      .run(this.now(), this.seal(`micos:${id}`, body), id, revision);
  }

  private mcpServer(row: Row): PrivateMcpLaunch {
    const id = String(row.id);
    const body = this.open<McpBody>(`mcp_servers:${id}`, row.body);
    return { id, name: body.name, command: body.command, args: body.args, env: body.env, createdAt: iso(Number(row.created_at)) };
  }

  private hasMcpServer(id: string) {
    return Boolean(this.db.prepare("SELECT 1 FROM mcp_servers WHERE id = ?").get(id));
  }

  /** Local MCP servers with their launch settings, environment values included: native main only. */
  mcpLaunches(): PrivateMcpLaunch[] {
    return (this.db.prepare("SELECT * FROM mcp_servers ORDER BY created_at, id").all() as Row[]).map((row) => this.mcpServer(row));
  }

  addMcpServer(input: McpBody): PrivateMcpLaunch {
    const id = newId("pmcp"), now = this.now();
    this.db
      .prepare("INSERT INTO mcp_servers (id, created_at, body) VALUES (?, ?, ?)")
      .run(id, now, this.seal(`mcp_servers:${id}`, input));
    return this.mcpServer(this.db.prepare("SELECT * FROM mcp_servers WHERE id = ?").get(id) as Row);
  }

  /** Removes a server and disables it for every Mico that had it, in one transaction. */
  removeMcpServer(id: string) {
    this.transaction(() => {
      if (!this.db.prepare("DELETE FROM mcp_servers WHERE id = ?").run(id).changes) throw new PrivateStoreError("not_found");
      for (const row of this.db.prepare("SELECT id FROM micos").all() as Row[]) {
        const micoId = String(row.id), current = this.micoBody(micoId);
        if (current.body.mcpServerIds?.includes(id))
          this.writeMico(micoId, current.revision, { ...current.body, mcpServerIds: current.body.mcpServerIds.filter((item) => item !== id) });
      }
    });
  }

  deleteMico(id: string) {
    const result = this.db.prepare("DELETE FROM micos WHERE id = ?").run(id);
    if (!result.changes) throw new PrivateStoreError("not_found");
  }

  private conversation(row: Row): PrivateConversation {
    const id = String(row.id);
    const body = this.open<{ title: string }>(`conversations:${id}:${String(row.mico_id)}`, row.body);
    return {
      id,
      micoId: String(row.mico_id),
      title: body.title,
      createdAt: iso(Number(row.created_at)),
      updatedAt: iso(Number(row.updated_at)),
      lastSeq: Number(row.last_seq),
    };
  }

  listConversations(micoId: string): PrivateConversation[] {
    this.getMico(micoId);
    const rows = this.db
      .prepare("SELECT * FROM conversations WHERE mico_id = ? ORDER BY updated_at DESC, id")
      .all(micoId) as Row[];
    return rows.map((row) => this.conversation(row));
  }

  getConversation(id: string): PrivateConversation {
    const row = this.db.prepare("SELECT * FROM conversations WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new PrivateStoreError("not_found");
    return this.conversation(row);
  }

  createConversation(micoId: string, title = "", createdAt?: number): PrivateConversation {
    this.getMico(micoId);
    const id = newId("pconv"), now = createdAt ?? this.now();
    this.db
      .prepare("INSERT INTO conversations (id, mico_id, created_at, updated_at, last_seq, body) VALUES (?, ?, ?, ?, 0, ?)")
      .run(id, micoId, now, now, this.seal(`conversations:${id}:${micoId}`, { title }));
    return this.getConversation(id);
  }

  private message(row: Row): PrivateMessage {
    const id = String(row.id), conversationId = String(row.conversation_id), seq = Number(row.seq);
    const body = this.open<MessageBody>(`messages:${conversationId}:${seq}:${id}`, row.body);
    return {
      id,
      conversationId,
      seq,
      role: body.role,
      text: body.text,
      ...(body.attachments?.length ? { attachments: body.attachments } : {}),
      createdAt: iso(Number(row.created_at)),
      ...(body.incomplete ? { incomplete: true as const } : {}),
    };
  }

  /**
   * Appends at the next sequence number. A repeated client id returns the stored message, so a
   * renderer that retries a send never stores it twice. The first person message names a new
   * conversation.
   */
  appendMessage(
    conversationId: string,
    input: MessageBody & { clientId?: string; createdAt?: number },
  ): { message: PrivateMessage; created: boolean } {
    return this.transaction(() => {
      const conversation = this.getConversation(conversationId);
      const clientDigest = input.clientId ? this.digest("client", conversationId, input.clientId) : null;
      if (clientDigest) {
        const existing = this.db
          .prepare("SELECT * FROM messages WHERE conversation_id = ? AND client_digest = ?")
          .get(conversationId, clientDigest) as Row | undefined;
        if (existing) return { message: this.message(existing), created: false };
      }
      const id = this.insertMessage(conversation, input, clientDigest);
      if (!conversation.title && input.role === "user") {
        const title = (input.text.split("\n").find((line) => line.trim())?.trim() ?? input.attachments?.[0]?.name ?? "").slice(0, 80);
        this.db
          .prepare("UPDATE conversations SET body = ? WHERE id = ?")
          .run(this.seal(`conversations:${conversationId}:${conversation.micoId}`, { title }), conversationId);
      }
      return { message: this.message(this.db.prepare("SELECT * FROM messages WHERE id = ?").get(id) as Row), created: true };
    });
  }

  /** Messages after `afterSeq`, oldest first. */
  messages(conversationId: string, afterSeq = 0, limit = 500): PrivateMessage[] {
    this.getConversation(conversationId);
    const rows = this.db
      .prepare("SELECT * FROM messages WHERE conversation_id = ? AND seq > ? ORDER BY seq LIMIT ?")
      .all(conversationId, afterSeq, limit) as Row[];
    return rows.map((row) => this.message(row));
  }

  /** The newest `limit` messages, oldest first: a conversation's context window. */
  recentMessages(conversationId: string, limit: number): PrivateMessage[] {
    this.getConversation(conversationId);
    const rows = this.db
      .prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq DESC LIMIT ?")
      .all(conversationId, limit) as Row[];
    return rows.reverse().map((row) => this.message(row));
  }

  listNotes(micoId: string): PrivateNote[] {
    this.getMico(micoId);
    const rows = this.db.prepare("SELECT * FROM notes WHERE mico_id = ?").all(micoId) as Row[];
    return rows
      .map((row) => {
        const body = this.open<{ path: string; content: string }>(`notes:${micoId}:${String(row.path_digest)}`, row.body);
        return { path: body.path, content: body.content, updatedAt: iso(Number(row.updated_at)) };
      })
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  saveNote(micoId: string, notePath: string, content: string): PrivateNote {
    this.getMico(micoId);
    const digest = this.digest("note", micoId, notePath), now = this.now();
    this.db
      .prepare(
        "INSERT INTO notes (mico_id, path_digest, updated_at, body) VALUES (?, ?, ?, ?) " +
          "ON CONFLICT (mico_id, path_digest) DO UPDATE SET updated_at = excluded.updated_at, body = excluded.body",
      )
      .run(micoId, digest, now, this.seal(`notes:${micoId}:${digest}`, { path: notePath, content }));
    return { path: notePath, content, updatedAt: iso(now) };
  }

  removeNote(micoId: string, notePath: string) {
    this.db.prepare("DELETE FROM notes WHERE mico_id = ? AND path_digest = ?").run(micoId, this.digest("note", micoId, notePath));
  }

  /** Secrets arrive already wrapped by the OS keychain; this only keeps the wrapped bytes. */
  getSecret(name: string): Uint8Array | null {
    const row = this.db.prepare("SELECT body FROM secrets WHERE name = ?").get(name) as Row | undefined;
    return row?.body instanceof Uint8Array ? row.body : null;
  }

  setSecret(name: string, wrapped: Uint8Array) {
    this.db
      .prepare("INSERT INTO secrets (name, body) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET body = excluded.body")
      .run(name, wrapped);
  }

  removeSecret(name: string) {
    this.db.prepare("DELETE FROM secrets WHERE name = ?").run(name);
  }

  secretNames(): string[] {
    return (this.db.prepare("SELECT name FROM secrets ORDER BY name").all() as Row[]).map((row) => String(row.name));
  }

  /** Everything of one Mico, for an encrypted export or a confirmed move to the cloud. */
  archive(id: string): PrivateMicoArchive {
    const mico = this.getMico(id);
    return {
      name: mico.name,
      instructions: mico.instructions,
      engine: mico.engine,
      notes: this.listNotes(id).map(({ path: notePath, content }) => ({ path: notePath, content })),
      conversations: this.listConversations(id)
        .reverse()
        .map((conversation) => {
          const messages: PrivateMicoArchive["conversations"][number]["messages"] = [];
          for (let after = 0; ;) {
            const page = this.messages(conversation.id, after, 1000);
            for (const message of page)
              messages.push({
                role: message.role,
                text: message.text,
                createdAt: message.createdAt,
                ...(message.incomplete ? { incomplete: true as const } : {}),
              });
            if (page.length < 1000) break;
            after = page.at(-1)!.seq;
          }
          return { title: conversation.title, createdAt: conversation.createdAt, messages };
        }),
    };
  }

  /** Stores a whole Mico in one transaction: an interrupted import leaves nothing behind. */
  importArchive(archive: PrivateMicoArchive): PrivateMico {
    return this.transaction(() => {
      const mico = this.createMico({ name: archive.name, instructions: archive.instructions, engine: archive.engine });
      for (const note of archive.notes) this.saveNote(mico.id, note.path, note.content);
      for (const source of archive.conversations) {
        const started = Date.parse(source.createdAt);
        const conversation = this.createConversation(mico.id, source.title, Number.isFinite(started) ? started : undefined);
        for (const message of source.messages) {
          const at = Date.parse(message.createdAt);
          this.insertMessage(this.getConversation(conversation.id), { ...message, createdAt: Number.isFinite(at) ? at : undefined });
        }
      }
      return this.getMico(mico.id);
    });
  }

  /** Inserts at the next sequence number, inside the caller's transaction. */
  private insertMessage(
    conversation: PrivateConversation,
    input: MessageBody & { createdAt?: number },
    clientDigest: string | null = null,
  ) {
    const seq = conversation.lastSeq + 1, id = newId("pmsg"), now = input.createdAt ?? this.now();
    const body: MessageBody = {
      role: input.role,
      text: input.text,
      ...(input.incomplete ? { incomplete: true } : {}),
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
    };
    this.db
      .prepare("INSERT INTO messages (conversation_id, seq, id, client_digest, created_at, body) VALUES (?, ?, ?, ?, ?, ?)")
      .run(conversation.id, seq, id, clientDigest, now, this.seal(`messages:${conversation.id}:${seq}:${id}`, body));
    this.db
      .prepare("UPDATE conversations SET last_seq = ?, updated_at = MAX(updated_at, ?) WHERE id = ?")
      .run(seq, now, conversation.id);
    return id;
  }
}
