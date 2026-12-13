import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { Workflow, WorkflowGraph } from "@mycellios/contracts";
import { ATTACHMENT_MAX_BYTES, workflowBindingsNeeded } from "@mycellios/contracts";
import { IsolationError } from "@mycellios/db";
import { exportWorkflowDraft, importWorkflowDraft } from "./workflow-transfer.js";

const owner = { userId: "source-user", spaceId: "source-space" };
const recipient = { userId: "other-user", spaceId: "other-space" };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aSg0AAAAASUVORK5CYII=", "base64");
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const image = {
  ...owner, id: "original-image", name: "sample.png", mimeType: "image/png", size: png.byteLength,
  hash: digest(png), storageKey: "source-private-key", groupId: null, memberUserId: null, botId: "original-mico",
};
const draft = {
  name: "Describe a photo",
  graph: {
    nodes: [
      { id: "event", kind: "trigger", x: 0, y: 0, title: "Incoming mentions", text: "", trigger: "slack",
        slackChannelId: "CPRIVATE", slackWorkspaceId: "TOWNER" },
      { id: "input", kind: "prompt", x: 300, y: 0, title: "", text: "Use the sample image.", attachmentIds: [image.id] },
      { id: "agent", kind: "agent", x: 600, y: 0, title: "", text: "Describe the image.", botId: "original-mico",
        attachmentIds: [image.id] },
    ],
    edges: [{ id: "a", from: "event", to: "input" }, { id: "b", from: "input", to: "agent" }],
  },
} satisfies Pick<Workflow, "name" | "graph">;

function fixtures() {
  const blobs = new Map<string, Uint8Array>([[image.storageKey, png]]);
  const rows = [image];
  const created = { workflows: [] as { graph: WorkflowGraph }[] };
  const put = vi.fn(async ({ bytes }: { bytes: Uint8Array }) => {
    const id = `new-storage-${blobs.size}`;
    blobs.set(id, bytes);
    return { id };
  });
  const get = vi.fn(async (key: string) => blobs.get(key)!);
  const remove = vi.fn(async (key: string) => { blobs.delete(key); });
  const createMany = vi.fn(async ({ data }: { data: (typeof rows)[number][] }) => { rows.push(...data); });
  const createWorkflow = vi.fn(async ({ data }: { data: { graph: WorkflowGraph } }) => {
    created.workflows.push(data);
    return { ...data, updatedAt: new Date(0), version: 1, nextRunAt: null };
  });
  const createVersion = vi.fn(async () => undefined);
  const prisma = {
    artifact: { findMany: vi.fn(async ({ where }: {
      where: { userId: string; spaceId: string; id: { in: string[] }; groupId: null; memberUserId: null };
    }) => rows.filter(row => row.userId === where.userId && row.spaceId === where.spaceId &&
      (row.memberUserId ?? null) === where.memberUserId && (row.groupId ?? null) === where.groupId && where.id.in.includes(row.id))) },
    bot: { findMany: vi.fn(async ({ where }: { where: { userId: string; spaceId: string } }) =>
      where.userId === owner.userId && where.spaceId === owner.spaceId ? [{ id: "original-mico", name: "Photo Mico" }] : []) },
    workflow: { findFirst: vi.fn(async () => null) },
    $transaction: vi.fn(async (work: (tx: unknown) => unknown) => {
      const before = rows.length;
      const workflows = created.workflows.length;
      try {
        return await work({
          artifact: { createMany }, workflow: { create: createWorkflow },
          workflowVersion: { createMany: createVersion, findFirst: async () => null },
        });
      } catch (error) {
        rows.length = before;
        created.workflows.length = workflows;
        throw error;
      }
    }),
  };
  const deps = { prisma, artifacts: { put, get, remove }, maxUploadSizeBytes: ATTACHMENT_MAX_BYTES };
  return { deps: deps as unknown as Parameters<typeof importWorkflowDraft>[0],
    prisma, put, get, remove, rows, blobs, created, createVersion };
}

describe("portable workflow transfer", () => {
  it("round trips one embedded image used twice into fresh owner-scoped references and a paused draft", async () => {
    const f = fixtures();
    const actor = { ...owner, email: "unused@example.invalid" };
    const file = await exportWorkflowDraft(f.deps, actor, draft);
    expect(file.assets).toEqual([{
      key: "file-1", name: image.name, mimeType: image.mimeType, size: image.size,
      sha256: image.hash, contentBase64: png.toString("base64"),
    }]);
    expect(file.micos).toEqual({ agent: "Photo Mico" });
    expect(JSON.stringify(file)).not.toMatch(/original-|source-|CPRIVATE|TOWNER/);
    const imported = await importWorkflowDraft(f.deps, recipient, JSON.parse(JSON.stringify(file)));
    const [event, input, mico] = imported.graph.nodes;
    expect(imported).toMatchObject({ active: false, nextRunAt: null, version: 1 });
    expect(event).toMatchObject({ trigger: "slack", title: "Incoming mentions" });
    expect(workflowBindingsNeeded(imported.graph)).toEqual({ micos: ["agent"], channels: ["event"] });
    expect(mico?.attachmentIds).toEqual(input?.attachmentIds);
    expect(input?.attachmentIds).not.toEqual([image.id]);
    expect(f.rows[1]).toMatchObject({ ...recipient, id: input?.attachmentIds?.[0], hash: image.hash });
    expect(f.get).toHaveBeenCalledTimes(1);
    expect(f.put).toHaveBeenCalledWith(expect.objectContaining({ bytes: new Uint8Array(png) }), expect.objectContaining(recipient));
    expect(f.createVersion).toHaveBeenCalledOnce();
    const again = await exportWorkflowDraft(f.deps, recipient, imported);
    expect(again.assets).toEqual(file.assets);
  });

  it("round trips an opaque attachment such as a legacy Excel workbook", async () => {
    const f = fixtures();
    const bytes = new TextEncoder().encode("legacy workbook");
    f.rows[0] = { ...image, name: "budget.xls", mimeType: "application/octet-stream", size: bytes.byteLength, hash: digest(bytes) };
    f.blobs.set(image.storageKey, bytes);
    const file = await exportWorkflowDraft(f.deps, owner, draft);
    expect(file.assets[0]).toMatchObject({ name: "budget.xls", mimeType: "application/octet-stream" });
    await importWorkflowDraft(f.deps, recipient, JSON.parse(JSON.stringify(file)));
    expect(f.rows[1]).toMatchObject({ ...recipient, name: "budget.xls", mimeType: "application/octet-stream" });
  });

  it("refuses foreign owner, foreign Space, group and member files before reading storage", async () => {
    const f = fixtures();
    for (const actor of [{ ...owner, userId: "other" }, { ...owner, spaceId: "other" }]) {
      await expect(exportWorkflowDraft(f.deps, actor, draft)).rejects.toBeInstanceOf(IsolationError);
    }
    f.rows[0] = { ...image, memberUserId: "member" } as unknown as typeof image;
    await expect(exportWorkflowDraft(f.deps, owner, draft)).rejects.toBeInstanceOf(IsolationError);
    f.rows[0] = { ...image, groupId: "group" } as unknown as typeof image;
    await expect(exportWorkflowDraft(f.deps, owner, draft)).rejects.toBeInstanceOf(IsolationError);
    expect(f.get).not.toHaveBeenCalled();
  });

  it("retains attachments and requires a new channel binding for a portable messaging output", async () => {
    const f = fixtures();
    const output = {
      id: "output", kind: "output", x: 900, y: 0, title: "Send the result", text: "",
      outputDestination: { kind: "channel", id: "source-channel-binding" },
    } as const;
    const graph = {
      nodes: [...draft.graph.nodes, output],
      edges: [...draft.graph.edges, { id: "c", from: "agent", to: "output" }],
    };
    const file = await exportWorkflowDraft(f.deps, owner, { ...draft, graph });
    expect(file.assets[0]?.contentBase64).toBe(png.toString("base64"));
    expect(JSON.stringify(file)).not.toContain("source-channel-binding");
    expect(file.graph.nodes.at(-1)).toMatchObject({ outputNeedsDestination: true });

    const withForeignBinding = { ...file, graph: { ...file.graph, nodes: [...file.graph.nodes.slice(0, -1), output] } };
    const imported = await importWorkflowDraft(f.deps, recipient, withForeignBinding);
    expect(imported.active).toBe(false);
    expect(workflowBindingsNeeded(imported.graph).channels).toEqual(["event", "output"]);
    expect(imported.graph.nodes.at(-1)).not.toHaveProperty("outputDestination");
    expect(await exportWorkflowDraft(f.deps, recipient, imported)).toMatchObject({
      assets: file.assets,
      graph: { nodes: expect.arrayContaining([expect.objectContaining({ id: "output", outputNeedsDestination: true })]) },
    });
  });

  it("refuses tampered bytes, an unknown reference, unreachable assets and private values before writing", async () => {
    const f = fixtures();
    const file = await exportWorkflowDraft(f.deps, owner, draft);
    const asset = file.assets[0]!;
    for (const edited of [
      { ...file, assets: [{ ...asset, contentBase64: "A" + asset.contentBase64.slice(1) }] },
      { ...file, assets: [{ ...asset, key: "file-2" }] },
      { ...file, assets: [asset, { ...asset, key: "file-2" }] },
      { ...file, assets: [{ ...asset, size: ATTACHMENT_MAX_BYTES + 1 }] },
      { ...file, assets: [{ ...asset, mimeType: "image/svg+xml" }] },
      { ...file, name: "http://127.0.0.1/private" },
      { ...file, name: "Authorization: Bearer placeholder0123" },
    ]) {
      await expect(importWorkflowDraft(f.deps, recipient, edited)).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    await expect(exportWorkflowDraft(f.deps, owner, { ...draft, name: "https://files.example.net/path?sig=private" }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.put).not.toHaveBeenCalled();
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("cleans every staged blob if a later upload or the database transaction fails", async () => {
    const f = fixtures();
    const file = await exportWorkflowDraft(f.deps, owner, draft);
    const [event, input, agent] = file.graph.nodes;
    const batch = { ...file, graph: { ...file.graph, nodes: [event, { ...input, attachmentIds: ["file-1", "file-2"] }, agent] },
      assets: [file.assets[0], { ...file.assets[0], key: "file-2" }] };
    const failure = new Error("Synthetic write failure");
    const realPut = f.put.getMockImplementation()!;
    f.put.mockImplementationOnce(realPut).mockRejectedValueOnce(failure);
    await expect(importWorkflowDraft(f.deps, recipient, batch)).rejects.toBe(failure);
    expect(f.remove).toHaveBeenCalledTimes(1);
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
    f.createVersion.mockRejectedValueOnce(failure);
    await expect(importWorkflowDraft(f.deps, recipient, batch)).rejects.toBe(failure);
    expect(f.remove).toHaveBeenCalledTimes(3);
    expect(f.rows).toEqual([image]);
    expect(f.created.workflows).toEqual([]);
    expect([...f.blobs.keys()]).toEqual([image.storageKey]);
  });

  it("opens v1 and legacy exports with fresh paused identities and explicit bindings", async () => {
    const f = fixtures();
    const graph = { ...draft.graph, nodes: draft.graph.nodes.map(({ attachmentIds: _, ...node }) => node) };
    for (const input of [
      { format: "mycellios-workflow/1", name: draft.name, graph, micos: { agent: "Photo Mico" } },
      { name: draft.name, graph, id: "origin-id", version: 3, updatedAt: "2026-01-01", nextRunAt: null, active: true },
    ]) {
      const result = await importWorkflowDraft(f.deps, owner, input);
      expect(result).toMatchObject({ active: false, version: 1, nextRunAt: null });
      expect(result.id).not.toBe("origin-id");
      expect(workflowBindingsNeeded(result.graph)).toEqual({ micos: ["agent"], channels: ["event"] });
    }
    await expect(importWorkflowDraft(f.deps, owner, { format: "mycellios-workflow/99", graph }))
      .rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(f.put).not.toHaveBeenCalled();
  });
});
