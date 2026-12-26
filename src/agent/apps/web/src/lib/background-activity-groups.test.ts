import type { ThreadMessage } from "@mycellios/contracts";
import type { ThreadItem } from "@mycellios/core";
import { expect, it } from "vitest";
import { backgroundActivityGroups, isBackgroundActivity, outsideBackground } from "./background-activity-groups";
import { peerExchanges } from "./peer-exchange-groups";
import { routineRunGroups } from "./routine-run-groups";

const at = new Date(0).toISOString();
const msg = (id: string, blocks: ThreadMessage["blocks"], role: ThreadMessage["role"] = "bot"): ThreadItem<ThreadMessage> => ({
  kind: "message",
  message: { id, threadId: "t", seq: 1, role, createdAt: at, blocks },
});
const routine = (id: string, status: "reported" | "quiet" | "failed" | "paused" = "reported") =>
  msg(id, [{ kind: "routine_run", fromBotId: "mico", routineId: "r1", routineName: "Check", taskId: "task", runId: `run-${id}`, status }], "system");
const peerUpdate = (id: string, intent: "fyi" | "result" | "request" | "question" | null = "fyi") =>
  msg(id, [{ kind: "bot_message_received", fromBotId: "peer", fromBotName: "Peer", text: "done", ...(intent ? { intent } : {}) }], "user");
const reply = (id: string) => msg(id, [{ kind: "text", text: "Done." }]);

it("folds consecutive successful routine runs and peer updates", () => {
  const groups = backgroundActivityGroups([reply("a"), routine("b"), peerUpdate("c"), routine("d", "quiet"), reply("e")]);
  expect(groups.get("b")?.memberIds).toEqual(["b", "c", "d"]);
  expect(groups.get("c")).toBe(groups.get("b"));
  expect(groups.has("a")).toBe(false);
  expect(groups.has("e")).toBe(false);
});

it("folds consecutive successes from different routines without an issue prefix", () => {
  const backup = msg("b", [{ kind: "routine_run", fromBotId: "mico", routineId: "r2",
    routineName: "Backup", taskId: "backup", runId: "run-b", status: "reported" }], "system");
  const groups = backgroundActivityGroups([routine("a"), backup]);
  expect(groups.get("a")?.memberIds).toEqual(["a", "b"]);
  expect(groups.get("b")).toBe(groups.get("a"));
});

it("leaves a single background row unfolded", () => {
  expect(backgroundActivityGroups([reply("a"), routine("b"), reply("c")]).size).toBe(0);
});

it("never folds failures, paused runs, requests or questions", () => {
  for (const items of [
    [routine("a", "failed"), routine("b")],
    [routine("a", "paused"), routine("b")],
    [peerUpdate("a", "request"), peerUpdate("b")],
    [peerUpdate("a", "question"), routine("b")],
    [peerUpdate("a"), peerUpdate("b", "request")],
  ]) {
    expect(backgroundActivityGroups(items).size).toBe(0);
  }
  const asMessage = (item: ThreadItem<ThreadMessage>) => (item as { kind: "message"; message: ThreadMessage }).message;
  expect(isBackgroundActivity(asMessage(peerUpdate("a")))).toBe(true);
  expect(isBackgroundActivity(asMessage(peerUpdate("a", null)))).toBe(false);
});

it("breaks a run at an unread or day boundary", () => {
  const items = [routine("a"), peerUpdate("b"), routine("c")];
  const splitAtB = backgroundActivityGroups(items, (message) => message.id === "b");
  expect(splitAtB.has("a")).toBe(false);
  expect(splitAtB.get("b")?.memberIds).toEqual(["b", "c"]);
  expect(backgroundActivityGroups(items, (message) => message.id === "c").get("a")?.memberIds).toEqual(["a", "b"]);
});

it("keeps a failure or a request out of the lines that the fold replaces", () => {
  const runs = [routine("a"), routine("b"), routine("c", "failed")];
  const routines = routineRunGroups(outsideBackground(runs, backgroundActivityGroups(runs)));
  expect(routines.get("c")?.memberIds).toEqual(["c"]);
  const peers = [peerUpdate("a"), peerUpdate("b"), peerUpdate("c", "request")];
  expect(peerExchanges(outsideBackground(peers, backgroundActivityGroups(peers))).has("c")).toBe(false);
});
