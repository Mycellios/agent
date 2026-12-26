import type { RoutineRunOutcome, ThreadMessage } from "@mycellios/contracts";
import type { ThreadItem } from "@mycellios/core";
import { expect, it } from "vitest";
import { routineRunGroups } from "./routine-run-groups";

const at = new Date(0).toISOString();
const marker = (
  id: string,
  routineId: string,
  outcome: RoutineRunOutcome = "reported",
  { name = `Routine ${routineId}`, bot = "mico", createdAt = at } = {},
): ThreadItem<ThreadMessage> => ({
  kind: "message",
  message: {
    id,
    threadId: "main",
    seq: 1,
    role: "system",
    createdAt,
    blocks: [
      {
        kind: "routine_run",
        fromBotId: bot,
        routineId,
        routineName: name,
        taskId: `thread-${routineId}`,
        runId: `run-${id}`,
        status: outcome,
      },
    ],
  },
});
const reply = (id: string): ThreadItem<ThreadMessage> => ({
  kind: "message",
  message: {
    id,
    threadId: "main",
    seq: 1,
    role: "bot",
    createdAt: at,
    blocks: [{ kind: "text", text: "Done." }],
  },
});

it("folds consecutive runs of one routine into one line, quiet runs included", () => {
  const groups = routineRunGroups([
    marker("a", "r1"),
    marker("b", "r1", "quiet"),
    marker("c", "r1", "failed"),
    reply("d"),
  ]);
  const group = groups.get("a");
  expect(group?.key).toBe("a");
  expect(group?.memberIds).toEqual(["a", "b", "c"]);
  expect(group?.runs.map((run) => run.block.status)).toEqual(["reported", "quiet", "failed"]);
  expect(groups.get("c")).toBe(group);
  expect(groups.has("d")).toBe(false);
});

it("starts a new line for another routine or after any other message", () => {
  const groups = routineRunGroups([
    marker("a", "r1"),
    marker("b", "r2"),
    marker("c", "r1"),
    reply("d"),
    marker("e", "r1"),
    marker("f", "r1"),
  ]);
  expect(groups.get("a")?.memberIds).toEqual(["a"]);
  expect(groups.get("b")?.memberIds).toEqual(["b"]);
  expect(groups.get("c")?.memberIds).toEqual(["c"]);
  expect(groups.get("e")?.memberIds).toEqual(["e", "f"]);
  expect(groups.get("e")).toBe(groups.get("f"));
});

it("leaves ordinary messages ungrouped", () => {
  expect(routineRunGroups([reply("a"), reply("b")]).size).toBe(0);
});

it("uses only an explicit shared issue prefix and keeps the original task for each run", () => {
  const groups = routineRunGroups([
    marker("a", "r1", "failed", { name: "AD-5472 · Check" }),
    marker("b", "r2", "failed", { name: "AD-5472 · Compare" }),
    marker("c", "r3", "reported", { name: "AD-5472 · Verify" }),
    marker("d", "r4", "reported", { name: "AD-54720 · Other" }),
    marker("e", "r5", "reported", { name: "AD-54720" }),
    marker("f", "r6", "reported", { name: "Check AD-54720 · Verify" }),
    marker("g", "r7", "reported", { name: "Check AD-54720 · Verify" }),
  ]);
  const group = groups.get("a");
  expect(group?.reference).toBe("AD-5472");
  expect(group?.memberIds).toEqual(["a", "b", "c"]);
  expect(group?.runs.map(run => run.block.taskId)).toEqual(["thread-r1", "thread-r2", "thread-r3"]);
  for (const id of ["d", "e", "f", "g"]) expect(groups.get(id)?.memberIds).toEqual([id]);
});

it("keeps a local midnight, unread boundary or different Mico between matching references", () => {
  const name = "AD-5472 · Review";
  const before = new Date(2026, 10, 22, 23, 59).toISOString();
  const createdAt = new Date(2026, 10, 23, 0, 1).toISOString();
  const groups = routineRunGroups([
    marker("a", "r1", "failed", { name, createdAt: before }),
    marker("b", "r1", "failed", { name, createdAt }),
    marker("c", "r2", "paused", { name, createdAt }),
    marker("d", "r2", "reported", { name, createdAt, bot: "other" }),
  ], "c");
  for (const id of ["a", "b", "c", "d"]) expect(groups.get(id)?.memberIds).toEqual([id]);
});
