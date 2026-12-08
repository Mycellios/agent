import type { ThreadMessage } from "@mycellios/contracts";
import type { ThreadItem } from "@mycellios/core";
import { expect, it } from "vitest";
import { isStandaloneTurnActivity } from "./natural-turn";
import { peerExchanges } from "./peer-exchange-groups";

const at = new Date(0).toISOString();
const sent = (id: string, to: string): ThreadItem<ThreadMessage> => ({
  kind: "message",
  message: { id, threadId: "t", seq: 1, role: "bot", createdAt: at, blocks: [{ kind: "bot_message_sent", toBotId: to, toBotName: to, text: "x" }] },
});
const received = (id: string, from: string): ThreadItem<ThreadMessage> => ({
  kind: "message",
  message: { id, threadId: "t", seq: 1, role: "bot", createdAt: at, blocks: [{ kind: "bot_message_received", fromBotId: from, fromBotName: from, text: "x" }] },
});
const reply = (id: string): ThreadItem<ThreadMessage> => ({
  kind: "message",
  message: { id, threadId: "t", seq: 1, role: "bot", createdAt: at, blocks: [{ kind: "text", text: "Done." }] },
});

it("folds runs of two or more consecutive Mico messages and names the other Micos", () => {
  const groups = peerExchanges([sent("a", "DevOps"), sent("b", "Developer"), received("c", "DevOps"), reply("d"), sent("e", "DevOps")]);
  const exchange = groups.get("a");
  expect(exchange).toEqual({
    key: "a",
    memberIds: ["a", "b", "c"],
    peers: [{ id: "DevOps", name: "DevOps" }, { id: "Developer", name: "Developer" }],
    receiptCount: 3,
    includesActivity: false,
  });
  expect(groups.get("c")).toBe(exchange);
  expect(groups.has("d")).toBe(false);
  expect(groups.has("e")).toBe(false);
});

it("leaves a single Mico message as it is", () => {
  expect(peerExchanges([reply("a"), sent("b", "DevOps"), reply("c")]).size).toBe(0);
});

it("never folds a task report into a run of Mico messages", () => {
  const report: ThreadItem<ThreadMessage> = {
    kind: "message",
    message: {
      id: "r", threadId: "t", seq: 1, role: "user", createdAt: at,
      blocks: [{ kind: "task_report", fromBotId: "mico", fromBotName: "Mico", taskId: "task", title: "Forum", outcome: "completed", text: "Drafted" }],
    },
  };
  const groups = peerExchanges([sent("a", "DevOps"), report, received("b", "DevOps")]);
  expect(groups.size).toBe(0);
});

it("groups interleaved activity while keeping failures, unread boundaries and replies distinct", () => {
  const steps = (id: string, outcome: "succeeded" | "error"): ThreadItem<ThreadMessage> => ({
    kind: "message",
    message: {
      id, threadId: "t", seq: 1, role: "bot", createdAt: at,
      blocks: [{ kind: "steps", steps: [{ label: "Read the log", count: 2 }], tools: [{ id, name: "Read", outcome }] }],
    },
  });
  const groups = peerExchanges([
    steps("earlier", "succeeded"),
    received("a", "DevOps"), steps("ab", "succeeded"), received("b", "Analyst"),
    steps("failed", "error"),
    received("c", "DevOps"), steps("cd", "succeeded"),
    received("d", "DevOps"), steps("de", "succeeded"), reply("answer"),
  ], isStandaloneTurnActivity, "d");
  expect(groups.get("ab")).toMatchObject({
    key: "a", memberIds: ["a", "ab", "b"], receiptCount: 2, includesActivity: true,
  });
  expect(groups.get("c")?.memberIds).toEqual(["c", "cd"]);
  expect(groups.get("d")?.memberIds).toEqual(["d", "de"]);
  for (const id of ["earlier", "failed", "answer"]) expect(groups.has(id)).toBe(false);
});
