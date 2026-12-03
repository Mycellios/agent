import { describe, expect, it, vi } from "vitest";
import { WorkflowGraphSchema, type WorkflowStep } from "@mycellios/contracts";
import { IsolationError } from "@mycellios/db";
import { resolveWorkflowAttachments, workflowStepAttachmentIds } from "./workflow-attachments.js";

describe("workflow attachments", () => {
  it("takes distinct files only from this Mico and reached Instructions on enabled paths", () => {
    const graph = WorkflowGraphSchema.parse({
      nodes: [
        { id: "card", kind: "prompt", x: 0, y: 0, attachmentIds: ["photo"] },
        { id: "condition", kind: "condition", x: 1, y: 0 },
        { id: "skipped", kind: "prompt", x: 0, y: 1, attachmentIds: ["skipped-file"] },
        { id: "unreachable", kind: "prompt", x: 0, y: 2, attachmentIds: ["unreachable-file"] },
        { id: "mico", kind: "agent", x: 2, y: 0, attachmentIds: ["photo", "notes"] },
      ],
      edges: [
        { id: "a", from: "card", to: "condition" },
        { id: "b", from: "condition", to: "mico", branch: "yes" },
        { id: "c", from: "skipped", to: "mico" },
      ],
    });
    const steps: Record<string, WorkflowStep> = {
      card: { status: "completed" }, condition: { status: "completed", branch: "yes" },
      skipped: { status: "skipped" }, unreachable: { status: "completed" },
    };
    const mico = graph.nodes[4]!;
    expect(workflowStepAttachmentIds(graph, mico, steps)).toEqual(["photo", "notes"]);
    expect(workflowStepAttachmentIds(graph, { ...mico, attachmentIds: [] }, steps)).toEqual(["photo"]);
    steps.condition = { status: "completed", branch: "no" };
    expect(workflowStepAttachmentIds(graph, { ...mico, attachmentIds: [] }, steps)).toEqual([]);
  });

  it("requires owner, Space and an ordinary private Library artifact for each ID", async () => {
    const findMany = vi.fn(async () => []);
    const db = { artifact: { findMany } } as unknown as Parameters<typeof resolveWorkflowAttachments>[0];
    const scope = { userId: "owner", spaceId: "space" };
    await expect(resolveWorkflowAttachments(db, scope, ["foreign-id"])).rejects.toBeInstanceOf(IsolationError);
    expect(findMany).toHaveBeenCalledWith({
      where: { ...scope, id: { in: ["foreign-id"] }, groupId: null, memberUserId: null },
    });
  });
});
