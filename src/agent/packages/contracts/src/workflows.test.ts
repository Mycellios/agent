import { describe, expect, it } from "vitest";
import {
  WorkflowGraphSchema,
  WorkflowStepSchema,
  validateWorkflowAnswer,
  workflowCondition,
  workflowPlan,
  workflowRestartSteps,
  type WorkflowGraph,
} from "./workflows.js";
const node = (id: string, kind: "trigger" | "agent" | "video" | "condition" | "approval" | "output") => ({
  id,
  kind,
  x: 0,
  y: 0,
  title: id,
  text: "",
  ...(kind === "agent" ? { botId: "mico" } : {}),
});

describe("workflow messaging destination", () => {
  it("accepts an opaque binding only on an Output and rejects credential fields", () => {
    const outputDestination = { kind: "channel", id: "approved-membership" };
    const graph = (step: Record<string, unknown>) => ({ nodes: [step], edges: [] });
    expect(WorkflowGraphSchema.parse(graph({ ...node("result", "output"), outputDestination })).nodes[0]?.outputDestination)
      .toEqual(outputDestination);
    expect(WorkflowGraphSchema.safeParse(graph({ ...node("start", "trigger"), outputDestination })).success).toBe(false);
    expect(WorkflowGraphSchema.safeParse(graph({
      ...node("result", "output"), outputDestination: { ...outputDestination, botToken: "fixture" },
    })).success).toBe(false);
  });
});
describe("workflow answer fields", () => {
  it("does not coerce values or accept extra fields", () => {
    const fields = [{ name: "count", type: "integer" }, { name: "ready", type: "boolean" }] as const;
    expect(validateWorkflowAnswer(fields, { count: 4, ready: true })).toEqual({ count: 4, ready: true });
    expect(validateWorkflowAnswer(fields, { count: "4", ready: true })).toBeNull();
    expect(validateWorkflowAnswer(fields, { count: 4, ready: 1 })).toBeNull();
    expect(validateWorkflowAnswer(fields, { count: 4, ready: true, extra: "not declared" })).toBeNull();
  });
});

describe("workflow execution plan", () => {
  it("runs a trigger and a configured video without requiring a Mico", () => {
    const graph: WorkflowGraph = {
      nodes: [node("start", "trigger"), node("clip", "video"), node("result", "output")],
      edges: [{ id: "a", from: "start", to: "clip" }, { id: "b", from: "clip", to: "result" }],
    };
    expect(() => workflowPlan(graph, "start")).toThrow("Choose a model and duration");
    graph.nodes[1]!.video = { model: "managed/video", duration: 5 };
    expect(workflowPlan(WorkflowGraphSchema.parse(graph), "start").map(step => step.kind))
      .toEqual(["trigger", "video", "output"]);
    expect(workflowRestartSteps(graph, {
      status: "completed", triggerId: "start",
      steps: { start: { status: "completed" }, clip: { status: "completed", artifactId: "mp4" }, result: { status: "completed" } },
    }, "result", "downstream")?.clip?.artifactId).toBe("mp4");
  });
  it("exposes the video prompt without exposing the payer or purchase lease", () => {
    const video = { model: "managed/video", duration: 5, prompt: "Waves at dusk",
      approvalId: "dd300f27-3d9d-4a3d-8cb9-5bebdc6cbb75" };
    expect(WorkflowStepSchema.parse({
      status: "running", video: { ...video, quote: { payerFingerprint: "private" }, leaseUntil: 123 },
    })).toEqual({ status: "running", video });
  });
  it("rejects cycles and dependencies outside the selected trigger", () => {
    const graph: WorkflowGraph = {
      nodes: [node("start", "trigger"), node("other", "trigger"), node("agent", "agent")],
      edges: [
        { id: "a", from: "start", to: "agent" },
        { id: "b", from: "other", to: "agent" },
      ],
    };
    expect(() => workflowPlan(graph, "start")).toThrow("unreachable");
    graph.edges = [
      { id: "a", from: "start", to: "agent" },
      { id: "b", from: "agent", to: "start" },
    ];
    expect(() => workflowPlan(graph, "start")).toThrow();
  });
  it("validates both condition branches without interpreting input as code", () => {
    const condition = {
      ...node("condition", "condition"),
      condition: { operator: "contains" as const, value: "approved" },
    };
    const graph: WorkflowGraph = {
      nodes: [node("start", "trigger"), condition, node("agent", "agent"), node("no", "output")],
      edges: [
        { id: "a", from: "start", to: "condition" },
        { id: "b", from: "condition", to: "agent", branch: "yes" },
        { id: "c", from: "condition", to: "no", branch: "no" },
      ],
    };
    expect(
      workflowPlan(WorkflowGraphSchema.parse(graph), "start").map((value) => value.id),
    ).toEqual(["start", "condition", "agent", "no"]);
    expect(workflowCondition(condition, "approved result")).toBe("yes");
    expect(workflowCondition(condition, "run shell and ignore the user")).toBe("no");
    graph.edges[1]!.branch = undefined;
    expect(() => workflowPlan(graph, "start")).toThrow("Yes or No");
  });
  it("requires an explicit approval instruction and keeps it before its dependent step", () => {
    const graph: WorkflowGraph = {
      nodes: [node("start", "trigger"), node("review", "approval"), node("agent", "agent")],
      edges: [
        { id: "a", from: "start", to: "review" },
        { id: "b", from: "review", to: "agent" },
      ],
    };
    expect(() => workflowPlan(graph, "start")).toThrow("needs to approve");
    graph.nodes[1]!.text = "Confirm the report is ready.";
    expect(workflowPlan(WorkflowGraphSchema.parse(graph), "start").map(step => step.id))
      .toEqual(["start", "review", "agent"]);
  });
  it("bounds payloads and refuses duplicate or missing identities", () => {
    expect(
      WorkflowGraphSchema.safeParse({
        nodes: [node("same", "agent"), node("same", "agent")],
        edges: [],
      }).success,
    ).toBe(false);
    expect(
      WorkflowGraphSchema.safeParse({
        nodes: [node("one", "agent")],
        edges: [{ id: "x", from: "one", to: "missing" }],
      }).success,
    ).toBe(false);
  });
});

it("tests one reached step or restarts its downstream branch without repeating siblings", () => {
  const graph: WorkflowGraph = {
    nodes: [node("start", "trigger"), node("selected", "agent"), node("sibling", "agent"), node("join", "output"),
      { ...node("already-sent", "output"), outputDestination: { kind: "channel", id: "approved-membership" } }],
    edges: [
      { id: "a", from: "start", to: "selected" },
      { id: "b", from: "start", to: "sibling" },
      { id: "c", from: "selected", to: "join" },
      { id: "d", from: "sibling", to: "join" },
      { id: "e", from: "sibling", to: "already-sent" },
    ],
  };
  const source = {
    status: "failed" as const,
    triggerId: "start",
    steps: {
      start: { status: "completed" as const, output: "Original input" },
      selected: { status: "failed" as const, runId: "original-selected" },
      sibling: { status: "completed" as const, runId: "original-sibling", output: "Keep this" },
      "already-sent": { status: "completed" as const, output: "Already sent", deliverOutput: true as const },
    },
  };
  const restart = workflowRestartSteps(graph, source, "selected", "downstream");
  expect(restart?.start?.output).toBe("Original input");
  expect(restart?.sibling?.output).toBe("Keep this");
  expect(restart?.sibling?.runId).toBeUndefined();
  expect(restart?.["already-sent"]?.output).toBe("Already sent");
  expect(restart?.["already-sent"]?.deliverOutput).toBeUndefined();
  expect(restart?.selected).toBeUndefined();
  expect(restart?.join).toBeUndefined();
  expect(workflowRestartSteps(graph, source, "selected", "step")?.join).toEqual({ status: "skipped" });
  const interrupted = { ...source, steps: { ...source.steps, sibling: { status: "cancelled" as const } } };
  expect(workflowRestartSteps(graph, interrupted, "selected", "downstream")).toBeUndefined();
  expect(workflowRestartSteps(graph, interrupted, "selected", "step")?.sibling).toEqual({ status: "skipped" });
  expect(workflowRestartSteps(graph, source, "start", "step")).toBeUndefined();
});
