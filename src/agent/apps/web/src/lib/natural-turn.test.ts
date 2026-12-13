import { expect, it } from "vitest";
import type { ThreadMessage } from "@mycellios/contracts";
import { earlierProgressNotes, latestTurnNote, naturalTurnLayout, projectTurnActivity } from "./natural-turn";

const steps = (label: string, durationMs?: number) => ({ kind: "steps" as const, steps: [{ label, count: 1 }], durationMs });

it("merges every steps block into one summary with the total duration", () => {
  const layout = naturalTurnLayout([steps("A", 1000), { kind: "text", text: "Note one." }, steps("B", 500), { kind: "text", text: "Done." }], false);
  expect(layout.steps?.steps.map(step => step.label)).toEqual(["A", "B"]);
  expect(layout.steps?.durationMs).toBe(1500);
  expect(layout.notes).toEqual(["Note one."]);
  expect(layout.answer.map(block => block.text)).toEqual(["Done."]);
});

it("drops filler and repeated notes, and a placeholder answer", () => {
  const layout = naturalTurnLayout([
    { kind: "text", text: "x" },
    { kind: "text", text: "Checking  the build." },
    { kind: "text", text: "Checking the build." },
    steps("Build"),
    { kind: "text", text: "∅" },
  ], false);
  expect(layout.notes).toEqual([]);
  expect(layout.answer.map(block => block.text)).toEqual(["Checking  the build."]);
});

it("keeps a turn without tools as a plain answer and holds it while live", () => {
  expect(naturalTurnLayout([{ kind: "text", text: "Hola." }], false)).toEqual({ notes: [], steps: null, answer: [{ kind: "text", text: "Hola." }] });
  expect(naturalTurnLayout([{ kind: "progress", text: "Ho" }], true).answer).toEqual([]);
});

it("keeps a completed emoji-only answer in natural style", () => {
  const answer = { kind: "text" as const, text: "✅" };
  expect(naturalTurnLayout([steps("Check"), answer], false).answer).toEqual([answer]);
});

it("leaves provider tool status lines out of the notes", () => {
  const layout = naturalTurnLayout([{ kind: "progress", text: "Running shell", activity: true }, steps("Shell"), { kind: "text", text: "Ok." }], false);
  expect(layout.notes).toEqual([]);
});

it("joins a note a step split mid-word and hides it while it is still being written", () => {
  const split = [
    { kind: "text" as const, text: "Sigo" },
    steps("Search"),
    { kind: "text" as const, text: " donde lo dejé." },
    steps("Read"),
    { kind: "progress" as const, text: "Ahora" },
  ];
  // The first piece alone is half a sentence: nothing shows until it ends.
  expect(naturalTurnLayout(split.slice(0, 2), true).notes).toEqual([]);
  expect(naturalTurnLayout(split, true).notes).toEqual(["Sigo donde lo dejé."]);
  // A finished turn shows every note it wrote, complete or not.
  expect(naturalTurnLayout([{ kind: "text", text: "Reviso el código" }, steps("Read"), { kind: "text", text: "Listo." }], false).notes)
    .toEqual(["Reviso el código"]);
});

it("does not join two separate notes or repeat a note an earlier progress message showed", () => {
  const layout = naturalTurnLayout([
    { kind: "text", text: "Reviso el código" },
    steps("Read"),
    { kind: "text", text: "Sigo donde lo dejé." },
    steps("Search"),
    { kind: "text", text: "Compruebo la instalación." },
    steps("Run"),
  ], true, ["Sigo  donde lo dejé."]);
  expect(layout.notes).toEqual(["Reviso el código", "Compruebo la instalación."]);
});

it("lists the notes each message's turn already showed in progress messages", () => {
  const notes = earlierProgressNotes([
    { id: "a", role: "bot", runId: "r1", progress: true, blocks: [{ kind: "text", text: "Sigo donde lo dejé." }] },
    { id: "b", role: "bot", runId: "r2", blocks: [{ kind: "text", text: "Otra." }] },
    { id: "progress:r1", role: "bot", runId: "r1", blocks: [{ kind: "progress", text: "Sigo" }] },
  ]);
  expect(notes.get("a")).toBeUndefined();
  expect(notes.get("b")).toBeUndefined();
  expect(notes.get("progress:r1")).toEqual(["Sigo donde lo dejé."]);
});

const turnMessage = (id: string, runId: string, blocks: ThreadMessage["blocks"], options: Partial<ThreadMessage> = {}): ThreadMessage =>
  ({ id, runId, threadId: "main", seq: 1, role: "bot", createdAt: "2026-11-30T10:00:00.000Z", blocks, ...options });

it("folds same-run activity while keeping questions, errors and activity without a reply", () => {
  const note = turnMessage("note", "r1", [{ kind: "text", text: "Reading logs." }], { progress: true });
  const orphan = turnMessage("orphan", "r2", note.blocks, { progress: true });
  const foreign = turnMessage("foreign", "r1", note.blocks, { progress: true, threadId: "side" });
  const sent = turnMessage("sent", "r1", [
    { kind: "bot_message_sent", toBotId: "peer", toBotName: "Peer", text: "Can you check?" },
  ]);
  const update = turnMessage("update", "peer-run", [
    { kind: "bot_message_received", fromBotId: "peer", fromBotName: "Peer", intent: "result", text: "Checked.", returnToMessageId: "sent" },
  ]);
  const question = turnMessage("question", "r1", [
    { kind: "bot_message_received", fromBotId: "peer", fromBotName: "Peer", intent: "question", text: "Which branch?" },
  ]);
  const error = turnMessage("error", "r1", [{ kind: "meta", text: "The build failed." }]);
  const reply = turnMessage("reply", "r1", [{ kind: "text", text: "Fixed." }]);
  const messages = [note, orphan, foreign, sent, update, question, error, reply];
  const history = projectTurnActivity(messages);
  expect([...history.folded].sort()).toEqual(["note", "update"]);
  expect(history.history.get("reply")).toEqual({ messages: [note], updates: update.blocks });
  expect(projectTurnActivity(messages, undefined, "note").folded.has("note")).toBe(false);
  expect(projectTurnActivity(messages, { id: "r1", threadId: "main" }).history.get("progress:r1")?.messages).toEqual([note]);
});

it("shows a running turn's latest finished milestone, never a held answer or another run's note", () => {
  const durable = turnMessage("note", "r1", [{ kind: "text", text: "Checked the deploy job." }], { progress: true });
  expect(latestTurnNote([durable], "r1")).toBe("Checked the deploy job.");
  expect(latestTurnNote([durable], "r2")).toBeUndefined();
  const live = turnMessage("progress:r1", "r1", [
    { kind: "text", text: "The registry is reachable." },
    steps("Read the job log"),
    { kind: "text", text: "Now rerunning the bui" },
  ]);
  expect(latestTurnNote([durable, live], "r1")).toBe("The registry is reachable.");
  // Text after the last step is the held answer, not a milestone, until another step follows.
  const growing = turnMessage("progress:r1", "r1", [{ kind: "progress", text: "Looking at the" }]);
  expect(latestTurnNote([durable, growing], "r1")).toBe("Checked the deploy job.");
  // A repeated note keeps the one already shown; filler never counts.
  const repeated = turnMessage("progress:r1", "r1", [
    { kind: "text", text: "Checked the deploy job." }, steps("Build"), { kind: "text", text: "…" }, steps("Build"),
  ]);
  expect(latestTurnNote([durable, repeated], "r1")).toBe("Checked the deploy job.");
  expect(latestTurnNote([turnMessage("filler", "r1", [{ kind: "text", text: "." }], { progress: true })], "r1")).toBeUndefined();
});
