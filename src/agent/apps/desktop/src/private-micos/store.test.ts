import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openPrivateExport, PrivateExportError, sealPrivateExport } from "./export-file.js";
import { loadSqlite, PrivateMicoStore, PrivateStoreError, removePrivateStores, type SqliteOpen } from "./store.js";

const SCOPE = "a".repeat(64), OTHER = "b".repeat(64);
const engine = { kind: "device" as const, modelId: "qwen3.5-2b" };
const roots: string[] = [];
let sqlite: SqliteOpen;

async function fixture(scope = SCOPE, key = randomBytes(32)) {
  sqlite ??= (await loadSqlite())!;
  const dir = await mkdtemp(path.join(tmpdir(), "private-micos-"));
  roots.push(dir);
  return { dir, key, store: await PrivateMicoStore.open({ dir, scope, key, sqlite }) };
}

async function rawBytes(dir: string) {
  const files = await readdir(dir);
  return Buffer.concat(await Promise.all(files.filter((name) => name.includes(".db")).map((name) => readFile(path.join(dir, name)))));
}

afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("private Mico store", () => {
  it("is available in this Node build", async () => {
    expect(await loadSqlite()).toBeTypeOf("function");
  });

  it("keeps Micos, conversations by sequence, notes and revisions", async () => {
    const { store } = await fixture();
    const mico = store.createMico({ name: "Ledger", instructions: "Keep my accounts.", engine });
    expect(mico).toMatchObject({ name: "Ledger", revision: 1, engine });
    expect(mico.id).toMatch(/^pmico_[a-f0-9]{32}$/);
    const updated = store.updateMico({ id: mico.id, expectedRevision: 1, name: "Ledger 2" });
    expect(updated).toMatchObject({ name: "Ledger 2", instructions: "Keep my accounts.", revision: 2 });
    expect(() => store.updateMico({ id: mico.id, expectedRevision: 1, name: "stale" })).toThrow(PrivateStoreError);

    const conversation = store.createConversation(mico.id);
    const first = store.appendMessage(conversation.id, { role: "user", text: "Budget for March\nmore", clientId: "c1" });
    const repeated = store.appendMessage(conversation.id, { role: "user", text: "Budget for March\nmore", clientId: "c1" });
    expect(first.created).toBe(true);
    expect(repeated).toEqual({ message: first.message, created: false });
    store.appendMessage(conversation.id, { role: "assistant", text: "Done." });
    store.appendMessage(conversation.id, { role: "assistant", text: "Half", incomplete: true });
    expect(store.messages(conversation.id).map((message) => [message.seq, message.role, message.text])).toEqual([
      [1, "user", "Budget for March\nmore"], [2, "assistant", "Done."], [3, "assistant", "Half"],
    ]);
    expect(store.messages(conversation.id, 2)).toHaveLength(1);
    expect(store.messages(conversation.id, 2)[0]!.incomplete).toBe(true);
    expect(store.recentMessages(conversation.id, 2).map((message) => message.seq)).toEqual([2, 3]);
    expect(store.getConversation(conversation.id)).toMatchObject({ title: "Budget for March", lastSeq: 3 });

    store.saveNote(mico.id, "people/ana.md", "Ana pays rent.");
    store.saveNote(mico.id, "people/ana.md", "Ana pays rent on the 1st.");
    expect(store.listNotes(mico.id)).toEqual([expect.objectContaining({ path: "people/ana.md", content: "Ana pays rent on the 1st." })]);
    store.removeNote(mico.id, "people/ana.md");
    expect(store.listNotes(mico.id)).toEqual([]);

    store.deleteMico(mico.id);
    expect(store.listMicos()).toEqual([]);
    expect(() => store.getConversation(conversation.id)).toThrow(PrivateStoreError);
    store.close();
  });

  it("stores no content in plaintext and refuses another key or account", async () => {
    const { dir, key, store } = await fixture();
    const mico = store.createMico({ name: "Secret Garden", instructions: "Plant tulips quietly.", engine });
    const conversation = store.createConversation(mico.id);
    store.appendMessage(conversation.id, { role: "user", text: "My bank PIN hint is lighthouse" });
    store.saveNote(mico.id, "diary/june.md", "Visited the orchard");
    store.setSecret("key:openai", new Uint8Array([1, 2, 3]));
    store.close();
    const raw = await rawBytes(dir);
    for (const secret of ["Secret Garden", "Plant tulips", "lighthouse", "diary/june.md", "Visited the orchard", "qwen3.5-2b"])
      expect(raw.includes(Buffer.from(secret)), secret).toBe(false);

    await expect(PrivateMicoStore.open({ dir, scope: SCOPE, key: randomBytes(32), sqlite })).rejects.toThrow(PrivateStoreError);
    const reopened = await PrivateMicoStore.open({ dir, scope: SCOPE, key, sqlite });
    expect(reopened.listMicos()[0]!.name).toBe("Secret Garden");
    expect(reopened.getSecret("key:openai")).toEqual(new Uint8Array([1, 2, 3]));
    reopened.close();
  });

  it("seals local MCP servers, attachments and Credits consent like every other value", async () => {
    const { dir, key, store } = await fixture();
    const mico = store.createMico({ name: "Desk", instructions: "", engine });
    const server = store.addMcpServer({ name: "Calendar files", command: "calendar-mcp", args: ["--vault", "C:/Vault"], env: { CAL_TOKEN: "very-secret-token" } });
    expect(server.id).toMatch(/^pmcp_[a-f0-9]{32}$/);
    const updated = store.updateMico({ id: mico.id, expectedRevision: 1, mcpServerIds: [server.id, server.id] });
    expect(updated).toMatchObject({ mcpServerIds: [server.id], creditsAllowedAt: null, revision: 2 });
    const allowed = store.setCredits(mico.id, true);
    expect(allowed).toMatchObject({ revision: 3, creditsAllowedAt: expect.any(String), mcpServerIds: [server.id] });
    // Ordinary edits keep the consent and the servers.
    expect(store.updateMico({ id: mico.id, expectedRevision: 3, name: "Desk 2" })).toMatchObject({ creditsAllowedAt: allowed.creditsAllowedAt, mcpServerIds: [server.id] });
    const conversation = store.createConversation(mico.id);
    const file = { path: "attachments/tax-return.pdf", name: "tax-return.pdf", mimeType: "application/pdf" as const, bytes: 42 };
    store.appendMessage(conversation.id, { role: "user", text: "", attachments: [file] });
    expect(store.messages(conversation.id)[0]!.attachments).toEqual([file]);
    expect(store.getConversation(conversation.id).title).toBe("tax-return.pdf");
    store.close();
    const raw = await rawBytes(dir);
    for (const secret of ["calendar-mcp", "very-secret-token", "C:/Vault", "tax-return"]) expect(raw.includes(Buffer.from(secret)), secret).toBe(false);

    const reopened = await PrivateMicoStore.open({ dir, scope: SCOPE, key, sqlite });
    expect(reopened.mcpLaunches()).toEqual([expect.objectContaining({ id: server.id, env: { CAL_TOKEN: "very-secret-token" } })]);
    reopened.removeMcpServer(server.id);
    expect(reopened.getMico(mico.id).mcpServerIds).toEqual([]);
    expect(reopened.setCredits(mico.id, false).creditsAllowedAt).toBeNull();
    reopened.close();
  });

  it("removes other accounts' stores and folders", async () => {
    const { dir, store } = await fixture();
    store.close();
    const other = await PrivateMicoStore.open({ dir, scope: OTHER, key: randomBytes(32), sqlite });
    other.close();
    await removePrivateStores(dir, OTHER);
    expect((await readdir(dir)).filter((name) => name.startsWith(SCOPE))).toEqual([]);
    expect((await readdir(dir)).some((name) => name.startsWith(OTHER))).toBe(true);
    await removePrivateStores(dir);
    expect((await readdir(dir)).filter((name) => name.includes(".db"))).toEqual([]);
  });

  it("exports an encrypted backup that imports as a new Mico", async () => {
    const { store } = await fixture();
    const mico = store.createMico({ name: "Travel", instructions: "Plan trips.", engine });
    const conversation = store.createConversation(mico.id);
    store.appendMessage(conversation.id, { role: "user", text: "Lisbon in May" });
    store.appendMessage(conversation.id, { role: "assistant", text: "Booked." });
    store.saveNote(mico.id, "MEMORY.md", "Prefers trains.");
    const archive = store.archive(mico.id);
    const sealed = await sealPrivateExport(archive, "correct horse battery");
    expect(sealed).not.toContain("Lisbon");
    expect(sealed).not.toContain("Travel");
    await expect(openPrivateExport(sealed, "wrong passphrase")).rejects.toThrow(PrivateExportError);
    await expect(openPrivateExport(sealed.replace("mycellios-private-mico", "other"), "correct horse battery")).rejects.toThrow(PrivateExportError);

    const { store: target } = await fixture(SCOPE);
    const imported = target.importArchive(await openPrivateExport(sealed, "correct horse battery"));
    expect(imported.id).not.toBe(mico.id);
    expect(target.archive(imported.id)).toEqual(archive);
    store.close();
    target.close();
  });
});
