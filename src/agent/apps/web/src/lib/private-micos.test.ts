import type { ExportManifest, PrivateCloudCopy, PrivateMicosBridge } from "@mycellios/contracts";
import { PRIVATE_NOTE_MAX_LENGTH } from "@mycellios/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertNoPrivateMicoReference,
  cloudImportFromManifest,
  cloudNotesFromCopy,
  moveCloudMicoToPrivate,
  movePrivateMicoToCloud,
  parseMcpServerForm,
  PrivateMicoBoundaryError,
  privateActivityText,
  privateErrorText,
} from "./private-micos";
import { rpc } from "./rpc";

vi.mock("./auth", () => ({ authClient: { $store: { notify: vi.fn() } } }));

const MICO = `pmico_${"1".repeat(32)}`, CONVERSATION = `pconv_${"2".repeat(32)}`;
const device = { kind: "device" as const, modelId: "qwen3.5-2b" };

afterEach(() => vi.unstubAllGlobals());

describe("local tools and Desktop's own lines", () => {
  it("reads MCP arguments one per line and environment as NAME=value", () => {
    expect(parseMcpServerForm("-y\n  local-mcp \n\n--root=C:/Notes", "TOKEN=abc=def\n\nMODE=1")).toEqual({
      args: ["-y", "local-mcp", "--root=C:/Notes"],
      env: { TOKEN: "abc=def", MODE: "1" },
    });
    expect(parseMcpServerForm("", "not a variable")).toBeNull();
  });

  it("shows Desktop's errors and notices in the person's language", () => {
    expect(privateErrorText(new Error("Error invoking remote method 'desktop.privateMicos.send': Error: Mycellios Credits are not available for Private Micos yet.")))
      .toBe("Mycellios Credits are not available for Private Micos yet.");
    expect(privateActivityText("Did not start: Notes, Calendar")).toBe("Did not start: Notes, Calendar");
    expect(privateActivityText("read_file")).toBe("read_file");
  });
});

describe("cloud boundary", () => {
  it("refuses any value that names a Private Mico, anywhere in it", () => {
    for (const value of [
      MICO,
      { botId: MICO },
      { nested: [{ text: `see ${CONVERSATION} later` }] },
      { [MICO]: true },
      { message: { id: `pmsg_${"3".repeat(32)}` } },
      { serverId: `pmcp_${"5".repeat(32)}` },
    ])
      expect(() => assertNoPrivateMicoReference(value)).toThrow(PrivateMicoBoundaryError);
    for (const value of [undefined, null, "pmico_short", { botId: "c1a2b3c4-0000-4000-8000-000000000000" }, [1, 2, { text: "hello" }], new Uint8Array(8)])
      expect(() => assertNoPrivateMicoReference(value)).not.toThrow();
  });

  it("stops an RPC that names a Private Mico before it reaches the network", async () => {
    const fetch = vi.fn(async () => Response.json({ json: {} }));
    vi.stubGlobal("fetch", fetch);
    await expect(rpc.bots.get({ botId: MICO })).rejects.toBeInstanceOf(PrivateMicoBoundaryError);
    await expect(rpc.threads.messages({ botId: "a-cloud-mico", around: { messageId: `pmsg_${"4".repeat(32)}` } })).rejects.toBeInstanceOf(PrivateMicoBoundaryError);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("moves between Cloud and Private", () => {
  const manifest: ExportManifest = {
    version: 1,
    exportedAt: "2026-11-01T00:00:00.000Z",
    bot: { name: "Writer", title: "Editor", description: "Edits drafts", instructions: "Be concise." },
    memory: [{ path: "MEMORY.md", content: "Prefers British spelling." }, { path: "../escape.md", content: "x" }],
    routines: [{ name: "Daily", prompt: "Summarize", crons: ["0 9 * * *"], timezone: "UTC" }],
    files: [],
    history: [
      { id: "m1", threadId: "t", seq: 1, role: "user", blocks: [{ kind: "text", text: "Draft an intro" }], createdAt: "2026-11-01T10:00:00.000Z" },
      { id: "m2", threadId: "t", seq: 2, role: "bot", blocks: [{ kind: "text", text: "Here it is." }], createdAt: "2026-11-01T10:00:05.000Z" },
      { id: "m3", threadId: "t", seq: 3, role: "system", blocks: [{ kind: "text", text: "internal" }], createdAt: "2026-11-01T10:00:06.000Z" },
      { id: "m4", threadId: "t", seq: 4, role: "bot", progress: true, blocks: [{ kind: "text", text: "working" }], createdAt: "2026-11-01T10:00:07.000Z" },
    ],
  } as ExportManifest;

  it("keeps a cloud Mico's profile, notes and conversation, and drops cloud-only parts", () => {
    const value = cloudImportFromManifest(manifest, device);
    expect(value).toEqual({
      name: "Writer",
      instructions: "Be concise.",
      engine: device,
      notes: [{ path: "MEMORY.md", content: "Prefers British spelling." }, { path: "_/escape.md", content: "x" }],
      messages: [
        { role: "user", text: "Draft an intro", createdAt: "2026-11-01T10:00:00.000Z" },
        { role: "assistant", text: "Here it is.", createdAt: "2026-11-01T10:00:05.000Z" },
      ],
    });
    expect(JSON.stringify(value)).not.toContain("Daily");
  });

  it("removes the cloud copy only after the private copy is stored and read back", async () => {
    const calls: string[] = [];
    const bridge = {
      importFromCloud: vi.fn(async () => { calls.push("import"); return { id: MICO }; }),
      list: vi.fn(async () => { calls.push("list"); return [{ id: MICO }]; }),
    } as unknown as PrivateMicosBridge;
    const client = {
      export: { bot: vi.fn(async () => { calls.push("export"); return manifest; }) },
      bots: { remove: vi.fn(async () => { calls.push("remove"); return { ok: true as const }; }), create: vi.fn() },
      memory: { create: vi.fn() },
    };
    await expect(moveCloudMicoToPrivate(client as never, "cloud-bot", device, bridge)).resolves.toMatchObject({ cloudRemoved: true });
    expect(calls).toEqual(["export", "import", "list", "remove"]);
    expect(client.bots.remove).toHaveBeenCalledWith({ botId: "cloud-bot", deleteMemories: true });

    const failing = { ...bridge, importFromCloud: vi.fn(async () => { throw new Error("disk full"); }) } as unknown as PrivateMicosBridge;
    client.bots.remove.mockClear();
    await expect(moveCloudMicoToPrivate(client as never, "cloud-bot", device, failing)).rejects.toThrow("disk full");
    expect(client.bots.remove).not.toHaveBeenCalled();
  });

  it("uploads nothing until Desktop's own confirmation, and keeps the private copy if an upload fails", async () => {
    const copy: PrivateCloudCopy = {
      name: "Diary",
      instructions: "Private notes.",
      notes: [{ path: "MEMORY.md", content: "Likes tea." }],
      conversations: [{ title: "June", messages: [{ role: "user", text: "Dear diary", createdAt: "2026-06-01T00:00:00.000Z" }] }],
    };
    const finishCloudMove = vi.fn(async () => undefined);
    const declined = { prepareCloudMove: vi.fn(async () => null), finishCloudMove } as unknown as PrivateMicosBridge;
    const client = {
      export: { bot: vi.fn() },
      bots: { remove: vi.fn(), create: vi.fn(async () => ({ id: "new-cloud-bot" })) },
      memory: { create: vi.fn(async () => ({})) },
    };
    await expect(movePrivateMicoToCloud(client as never, MICO, declined)).resolves.toBeNull();
    expect(client.bots.create).not.toHaveBeenCalled();
    expect(client.memory.create).not.toHaveBeenCalled();

    const confirmed = { prepareCloudMove: vi.fn(async () => copy), finishCloudMove } as unknown as PrivateMicosBridge;
    await expect(movePrivateMicoToCloud(client as never, MICO, confirmed)).resolves.toEqual({ id: "new-cloud-bot" });
    expect(client.bots.create).toHaveBeenCalledWith(expect.objectContaining({ name: "Diary", instructions: "Private notes." }));
    expect(JSON.stringify(client.bots.create.mock.calls)).not.toContain(MICO);
    expect((client.memory.create.mock.calls as unknown as Array<[{ path: string }]>).map(([input]) => input.path)).toEqual(["MEMORY.md", "conversations/1-june.md"]);
    expect(finishCloudMove).toHaveBeenCalledWith(MICO);

    finishCloudMove.mockClear();
    client.memory.create.mockRejectedValueOnce(new Error("offline"));
    await expect(movePrivateMicoToCloud(client as never, MICO, confirmed)).rejects.toThrow("offline");
    expect(finishCloudMove).not.toHaveBeenCalled();
  });

  it("splits long conversations into notes within the note limit", () => {
    const long = "word ".repeat(30_000);
    const notes = cloudNotesFromCopy({ name: "M", instructions: "", notes: [], conversations: [
      { title: "", messages: [{ role: "user", text: long, createdAt: "x" }, { role: "assistant", text: long, createdAt: "y" }] },
    ] });
    expect(notes.length).toBeGreaterThan(2);
    for (const note of notes) expect(note.content.length).toBeLessThanOrEqual(PRIVATE_NOTE_MAX_LENGTH);
    expect(notes[0]!.path).toBe("conversations/1-conversation-1.md");
  });
});

it("shows main-process refusals without Electron's wrapper", () => {
  expect(privateErrorText(new Error("Error invoking remote method 'desktop.privateMicos.send': Error: Sign in on this PC to use Private Micos.")))
    .toBe("Sign in on this PC to use Private Micos.");
  expect(privateErrorText(new Error(`trace\n${"x".repeat(400)}`))).toBe("Something went wrong. Try again.");
});
