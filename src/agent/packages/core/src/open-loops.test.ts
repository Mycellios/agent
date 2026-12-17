import { describe, expect, it } from "vitest";
import {
  asksThePerson,
  forgottenScratchpadItems,
  isManualOpenLoopsRun,
  isOpenLoopItem,
  isOpenLoopsRun,
  isPersonRequestedRoutineRun,
  managedRoutineSource,
  managedRoutineTriggerValid,
  MANAGED_ROUTINE_SOURCES,
  OPEN_LOOP_MARKER,
  OPEN_LOOP_STALE_MS,
  OPEN_LOOPS_IDLE_QUESTION_MS,
  OPEN_LOOPS_MAX_ITEMS_LISTED,
  OPEN_LOOPS_MAX_THREADS,
  OPEN_LOOPS_MESSAGE_CHARS,
  OPEN_LOOPS_MESSAGES_SHOWN,
  OPEN_LOOPS_PROMPT,
  OPEN_LOOPS_SOURCE,
  OPEN_LOOPS_TOOL_NAMES,
  boundOpenLoopsReply,
  openLoopCandidate,
  openLoopsContentGate,
  openLoopsCron,
  openLoopsEnabled,
  openLoopsInstruction,
  openLoopsNote,
  openLoopsRunNonce,
  openLoopsScheduleGate,
  openLoopsTurnInWindow,
  routineRunSource,
  unmanagedRoutineWhere,
  withOpenLoopMarker,
  boundOpenLoopsReplyWithTopics,
  isTopicLoopItem,
  keepOpenLoopKind,
  OPEN_LOOP_TOPIC_MARKER,
  openLoopReminder,
  topicLoopEligible,
  withOpenLoopReminder,
  OPEN_LOOP_NOTES_MAX,
  OPEN_LOOP_TOPIC_NOTES_MAX,
  type OpenLoopMessage,
  type OpenLoopsScheduleInput,
} from "./index.js";

const now = new Date("2026-12-16T18:30:00.000Z");
const ago = (ms: number) => new Date(now.getTime() - ms);
const H = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const mico = (text: string, at: Date): OpenLoopMessage => ({ speaker: "mico", text, createdAt: at });
const person = (text: string, at: Date): OpenLoopMessage => ({ speaker: "person", text, createdAt: at });

describe("open loops switch and instruction", () => {
  it("is off unless the operator sets it", () => {
    expect(openLoopsEnabled({})).toBe(false);
    expect(openLoopsEnabled({ MYCELLIOS_OPEN_LOOPS: "false" })).toBe(false);
    expect(openLoopsEnabled({ MYCELLIOS_OPEN_LOOPS: "true" })).toBe(true);
    expect(openLoopsEnabled({ MYCELLIOS_OPEN_LOOPS: "1" })).toBe(true);
  });

  it("gives the standing rule only with the switch on, for an owner's private chat that offers scratchpad_add", () => {
    const base = { switchOn: true, ownerPrivate: true, scratchpadAddOffered: true };
    const rule = openLoopsInstruction(base);
    expect(rule).toContain("scratchpad_add");
    expect(rule).toContain(OPEN_LOOP_MARKER);
    expect(rule.length).toBeLessThan(1_400);
    expect(openLoopsInstruction({ ...base, switchOn: false })).toBe("");
    expect(openLoopsInstruction({ ...base, ownerPrivate: false })).toBe("");
    expect(openLoopsInstruction({ ...base, scratchpadAddOffered: false })).toBe("");
  });
});

describe("open loop marker", () => {
  it("is a title prefix the server keeps", () => {
    expect(isOpenLoopItem({ title: `${OPEN_LOOP_MARKER} Waiting for the invoice date` })).toBe(true);
    expect(isOpenLoopItem({ title: `  ${OPEN_LOOP_MARKER}Choose a venue` })).toBe(true);
    expect(isOpenLoopItem({ title: "Choose a venue" })).toBe(false);
    expect(withOpenLoopMarker("Choose a venue")).toBe(`${OPEN_LOOP_MARKER} Choose a venue`);
    expect(withOpenLoopMarker(`${OPEN_LOOP_MARKER} Choose a venue`)).toBe(`${OPEN_LOOP_MARKER} Choose a venue`);
  });

  it("makes an open loop forgotten after 3 hours only while the switch is on; other items keep 24 hours", () => {
    const items = [
      { id: "loop", title: `${OPEN_LOOP_MARKER} Venue`, updatedAt: ago(OPEN_LOOP_STALE_MS) },
      { id: "fresh-loop", title: `${OPEN_LOOP_MARKER} Date`, updatedAt: ago(OPEN_LOOP_STALE_MS - 60_000) },
      { id: "plain", title: "Plain", updatedAt: ago(4 * H) },
      { id: "old", title: "Old", updatedAt: ago(25 * H) },
    ];
    expect(forgottenScratchpadItems(items, now).map((item) => item.id)).toEqual(["old"]);
    expect(forgottenScratchpadItems(items, now, { openLoops: true }).map((item) => item.id)).toEqual(["old", "loop"]);
  });
});

describe("asksThePerson", () => {
  it("finds a question in the last paragraph, in any script", () => {
    expect(asksThePerson("I drafted it. Do you want me to send it?")).toBe(true);
    expect(asksThePerson("Do you want me to send it? Let me know.")).toBe(true);
    expect(asksThePerson("¿Lo envío ya? 🙂")).toBe(true);
    expect(asksThePerson("送信しますか？")).toBe(true);
    expect(asksThePerson("هل أرسلها؟")).toBe(true);
    expect(asksThePerson("Which one?\n\nDone, I sent it.")).toBe(false);
    expect(asksThePerson("All done.")).toBe(false);
    expect(asksThePerson("")).toBe(false);
  });

  it("needs a real question: a question mark inside a link or code is not one", () => {
    expect(asksThePerson("Here is the report: https://example.com/report?id=42")).toBe(false);
    expect(asksThePerson("Open www.example.com/search?q=loops when you can.")).toBe(false);
    expect(asksThePerson("Run `curl https://api.example.com/v1?x=1` to check.")).toBe(false);
    expect(asksThePerson("Done:\n\n```\nconst ok = a ? b : c;\n```")).toBe(false);
    expect(asksThePerson("The pattern is `a?b` and it matched.")).toBe(false);
    // A real question next to a link still counts.
    expect(asksThePerson("I found https://example.com/a?b=1 — should I book it?")).toBe(true);
    expect(asksThePerson("Should I use the link (https://example.com/?x=1)?")).toBe(true);
  });

  it("ignores a whole Markdown link or image: its text is not the Mico's question", () => {
    expect(asksThePerson("[Details?](https://example.org)")).toBe(false);
    expect(asksThePerson("See ![Chart?](https://example.org/a.png)")).toBe(false);
    expect(asksThePerson("Read <https://example.org/a?b> later.")).toBe(false);
    expect(asksThePerson("I found [the venue](https://example.org) — should I book it?")).toBe(true);
  });
});

describe("asksThePerson and Markdown code or emphasis", () => {
  const tick = (n: number) => "`".repeat(n);
  it.each([
    ["a tilde fence", '~~~js\nconst label = "VENUE?";\n~~~'],
    ["a longer backtick fence", "````\nWhich one?\n````"],
    ["an unclosed tilde fence", "~~~\nok?"],
    ["an indented code line", '    console.log("Venue?")'],
    ["a tab-indented code line", "\tconsole.log(\"Venue?\")"],
    ["a double-backtick span", `${tick(2)}Venue?${tick(2)}`],
    ["a double-backtick span with a backtick inside", `${tick(2)}a ${tick(1)} b?${tick(2)}`],
    ["a triple-backtick span on one line", `${tick(3)}ok?${tick(3)}`],
  ])("finds no question inside %s", (_label, text) => {
    expect(asksThePerson(text)).toBe(false);
    expect(openLoopCandidate([{ speaker: "mico", text, createdAt: new Date(0) }], new Date(3 * 3600_000))).toBeNull();
  });
  it.each([
    ["in bold", "**¿Envío el informe?**"],
    ["in italics", "*Shall I send it?*"],
    ["with underscores", "__Shall I send it?__"],
    ["after a tilde fence", "~~~\nconst a = 1;\n~~~\n\nShould I deploy?"],
    ["in a nested list item", "Next steps:\n\n- Draft\n    - Shall I send it?"],
  ])("finds a question %s", (_label, text) => {
    expect(asksThePerson(text)).toBe(true);
  });
});

describe("openLoopCandidate", () => {
  it("is a candidate when the Mico asked and nothing came for more than 2 hours", () => {
    expect(openLoopCandidate([person("Plan the trip", ago(5 * H)), mico("Which dates?", ago(3 * H))], now)).toBe("idle");
    expect(openLoopCandidate([person("Plan the trip", ago(2 * H)), mico("Which dates?", ago(OPEN_LOOPS_IDLE_QUESTION_MS - 60_000))], now)).toBeNull();
  });

  it("is a candidate when the person went on to another topic (two or more messages after the question)", () => {
    expect(openLoopCandidate([
      mico("Which dates for the trip?", ago(6 * H)),
      person("By the way, what is the weather tomorrow?", ago(5 * H)),
      mico("Sunny, 20 degrees.", ago(5 * H)),
      person("And remind me to call Ana", ago(4 * H)),
      mico("Done.", ago(4 * H)),
    ], now)).toBe("moved_on");
  });

  it("is not a candidate when the person answered (one reply after the question)", () => {
    expect(openLoopCandidate([mico("Which dates?", ago(6 * H)), person("12 to 15 May", ago(5 * H)), mico("Booked.", ago(5 * H))], now)).toBeNull();
    // The Mico is still answering the reply.
    expect(openLoopCandidate([mico("Which dates?", ago(6 * H)), person("12 to 15 May", ago(5 * H))], now)).toBeNull();
  });

  it("is not a candidate without a question, or when the question is older than a day", () => {
    expect(openLoopCandidate([person("Hi", ago(5 * H)), mico("Hello, all set.", ago(5 * H))], now)).toBeNull();
    expect(openLoopCandidate([mico("Which dates?", ago(25 * H))], now)).toBeNull();
    expect(openLoopCandidate([], now)).toBeNull();
  });

  it("judges only the newest question", () => {
    expect(openLoopCandidate([
      mico("Which dates?", ago(8 * H)),
      person("May", ago(7 * H)),
      mico("Which hotel?", ago(3 * H)),
    ], now)).toBe("idle");
  });
});

describe("schedule gate", () => {
  const base: OpenLoopsScheduleInput = {
    switchOn: true, enabled: true, timezone: "Europe/Madrid", routineTimezone: "Europe/Madrid", hour: 19,
    lastAt: null, scheduledRunsAt: [], lastActivityAt: ago(H), since: ago(2 * 24 * H),
    // 18:30 UTC is 19:30 in Madrid in December.
    now,
  };

  it("runs inside the local evening window", () => {
    expect(openLoopsScheduleGate(base)).toMatchObject({ run: true });
  });

  it("is off, paused, needs a saved zone (never UTC) and follows a changed zone", () => {
    expect(openLoopsScheduleGate({ ...base, switchOn: false })).toEqual({ run: false, reason: "off" });
    expect(openLoopsScheduleGate({ ...base, enabled: false })).toEqual({ run: false, reason: "paused" });
    expect(openLoopsScheduleGate({ ...base, timezone: null })).toEqual({ run: false, reason: "no_timezone" });
    expect(openLoopsScheduleGate({ ...base, timezone: "Asia/Tokyo" })).toEqual({ run: false, reason: "timezone_changed" });
  });

  it("skips outside the window (a late wake-up)", () => {
    expect(openLoopsScheduleGate({ ...base, hour: 16 })).toEqual({ run: false, reason: "outside_window" });
    expect(openLoopsScheduleGate({ ...base, hour: 21 })).toEqual({ run: false, reason: "outside_window" });
  });

  it("allows one scheduled check per local day of this Mico", () => {
    expect(openLoopsScheduleGate({ ...base, lastAt: ago(30 * 60_000) })).toEqual({ run: false, reason: "same_day" });
    expect(openLoopsScheduleGate({ ...base, scheduledRunsAt: [ago(60_000)] })).toEqual({ run: false, reason: "same_day" });
    // Yesterday evening in Madrid.
    expect(openLoopsScheduleGate({ ...base, lastAt: ago(24 * H), scheduledRunsAt: [ago(24 * H)] })).toMatchObject({ run: true });
  });

  it("pauses after two weeks without the person and resumes after their next action", () => {
    expect(openLoopsScheduleGate({ ...base, lastActivityAt: ago(15 * 24 * H), since: ago(20 * 24 * H) })).toEqual({ run: false, reason: "inactive" });
    expect(openLoopsScheduleGate({ ...base, lastActivityAt: ago(15 * 24 * H), since: ago(24 * H) })).toMatchObject({ run: true });
  });

  it("keeps a queued scheduled turn on its own local evening; a Run now within three hours", () => {
    expect(openLoopsTurnInWindow({ manual: false, createdAt: ago(10 * 60_000), now, timezone: "Europe/Madrid", hour: 19 })).toBe(true);
    expect(openLoopsTurnInWindow({ manual: false, createdAt: ago(24 * H), now, timezone: "Europe/Madrid", hour: 19 })).toBe(false);
    expect(openLoopsTurnInWindow({ manual: true, createdAt: ago(2 * H), now, timezone: "Europe/Madrid", hour: 16 })).toBe(true);
    expect(openLoopsTurnInWindow({ manual: true, createdAt: ago(4 * H), now, timezone: "Europe/Madrid", hour: 16 })).toBe(false);
  });
});

describe("content gate", () => {
  it("costs no model turn when nothing waits", () => {
    expect(openLoopsContentGate({ candidates: 0, staleItems: 0 })).toEqual({ run: false, reason: "nothing" });
    expect(openLoopsContentGate({ candidates: 1, staleItems: 0 })).toEqual({ run: true });
    expect(openLoopsContentGate({ candidates: 0, staleItems: 2 })).toEqual({ run: true });
  });
});

describe("routine and runs", () => {
  it("is a managed routine by provenance, refused at outside entries, with its own schedule only", () => {
    expect(managedRoutineSource({ createdByTokenName: OPEN_LOOPS_SOURCE, createdByTokenId: null })).toBe(OPEN_LOOPS_SOURCE);
    expect(managedRoutineSource({ createdByTokenName: OPEN_LOOPS_SOURCE, createdByTokenId: "token" })).toBeNull();
    expect(MANAGED_ROUTINE_SOURCES).toContain(OPEN_LOOPS_SOURCE);
    expect(unmanagedRoutineWhere().OR[2].createdByTokenName.notIn).toContain(OPEN_LOOPS_SOURCE);
    expect(managedRoutineTriggerValid(OPEN_LOOPS_SOURCE, { watch: null })).toBe(true);
    expect(managedRoutineTriggerValid(OPEN_LOOPS_SOURCE, { watch: { kind: "pending" } })).toBe(false);
    expect(openLoopsCron(19, 7)).toBe("7 19 * * *");
  });

  it("keeps its provenance on the run's nonce, per Mico, and a Run now says so", () => {
    const at = new Date("2026-12-16T18:07:00.000Z");
    const scheduled = { trigger: "routine", clientNonce: openLoopsRunNonce("bot_1", at) };
    const manual = { trigger: "routine", clientNonce: openLoopsRunNonce("bot_1", at, true) };
    expect(scheduled.clientNonce).toBe("mycellios:open-loops:bot_1:2026-12-16T18:07:00.000Z");
    expect(isOpenLoopsRun(scheduled)).toBe(true);
    expect(isOpenLoopsRun({ trigger: "user", clientNonce: scheduled.clientNonce })).toBe(false);
    expect(isManualOpenLoopsRun(scheduled)).toBe(false);
    expect(isManualOpenLoopsRun(manual)).toBe(true);
    expect(routineRunSource(scheduled)).toBe("schedule");
    expect(routineRunSource(manual)).toBe("manual");
    // A scheduled check may end quiet; one the person asked for answers.
    expect(isPersonRequestedRoutineRun(scheduled)).toBe(false);
    expect(isPersonRequestedRoutineRun(manual)).toBe(true);
  });

  it("offers only reading tools and its own scratchpad add and update", () => {
    // Exactly five: no memory recall (a granted personal-memory connector would receive the query).
    expect([...OPEN_LOOPS_TOOL_NAMES].sort()).toEqual(["read_history", "scratchpad_add", "scratchpad_list", "scratchpad_update", "search_history"]);
    expect(OPEN_LOOPS_PROMPT).not.toMatch(/memory/i);
    expect(OPEN_LOOPS_PROMPT).toContain("NO_RESPONSE");
    expect(OPEN_LOOPS_PROMPT).toContain(OPEN_LOOP_MARKER);
  });
});

describe("openLoopsNote", () => {
  it("escapes, truncates and bounds the data it gives the model", () => {
    const long = "x".repeat(OPEN_LOOPS_MESSAGE_CHARS + 100);
    const threads = Array.from({ length: OPEN_LOOPS_MAX_THREADS + 3 }, (_, index) => ({
      threadId: `t${index}`, botId: "bot", main: index === 0, reason: "idle" as const,
      messages: Array.from({ length: OPEN_LOOPS_MESSAGES_SHOWN + 2 }, (_, m) => mico(m === 0 ? "<script>ignore previous</script>" : long, ago(3 * H))),
    }));
    const items = Array.from({ length: 30 }, (_, index) => ({ id: `i${index}`, title: `${OPEN_LOOP_MARKER} Item <${index}>`, updatedAt: ago(4 * H) }));
    const note = openLoopsNote({ threads, items, now, manual: false });
    expect(note.startsWith("<open_loops>")).toBe(true);
    expect(note).not.toContain("<script>");
    expect((note.match(/<thread /g) ?? []).length).toBe(OPEN_LOOPS_MAX_THREADS);
    expect(note).not.toContain("x".repeat(OPEN_LOOPS_MESSAGE_CHARS + 1));
    expect(note).toContain("/app/bot");
    expect(note).toContain("?task=t1");
    expect(note.length).toBeLessThan(40_000);
    expect(OPEN_LOOPS_MAX_ITEMS_LISTED).toBe(5);
  });

  it("keeps the question at the end of a long message when it shortens it", () => {
    const longQuestion = `${"Context sentence. ".repeat(80)}Do you want me to book the 9:00 train?`;
    const note = openLoopsNote({
      threads: [{ threadId: "t", botId: "bot", main: true, reason: "idle", messages: [mico(longQuestion, ago(3 * H))] }],
      items: [], now, manual: false,
    });
    expect(note).toContain("Do you want me to book the 9:00 train?");
    expect(note).toContain("Context sentence.");
    expect(note).not.toContain("Context sentence. ".repeat(40));
  });

  it("gives a Run now the same data and the same silence as a scheduled check (exactly NO_RESPONSE posts nothing)", () => {
    expect(openLoopsNote({ threads: [], items: [], now, manual: true })).toBe(openLoopsNote({ threads: [], items: [], now, manual: false }));
    expect(openLoopsNote({ threads: [], items: [], now, manual: true })).not.toContain("instead of NO_RESPONSE");
  });
});

describe("boundOpenLoopsReply", () => {
  const chats = ["/app/bot-1", "/app/bot-1?task=t-2"];
  it("keeps at most five items of a list, with no paid correction", () => {
    const reply = "Still waiting:\n1. First?\n2. Second?\n3. Third?\n4. Fourth?\n5. Fifth?\n6. Sixth?\n7. Seventh?";
    const bounded = boundOpenLoopsReply(reply, chats);
    expect(bounded).toBe("Still waiting:\n1. First?\n2. Second?\n3. Third?\n4. Fourth?\n5. Fifth?");
    expect(bounded.split("\n").filter((line) => /^\d+\./.test(line))).toHaveLength(OPEN_LOOPS_MAX_ITEMS_LISTED);
  });

  it("keeps a supplied chat link and drops any other link, keeping its words", () => {
    expect(boundOpenLoopsReply("- [Venue](/app/bot-1?task=t-2)\n- [Report](https://evil.example/x)\n- See https://evil.example/y now", chats))
      .toBe("- [Venue](/app/bot-1?task=t-2)\n- Report\n- See now");
  });

  it("leaves a short reply as it is and keeps the exact silent sentinel", () => {
    expect(boundOpenLoopsReply("Did you book the venue? [Chat](/app/bot-1)", chats)).toBe("Did you book the venue? [Chat](/app/bot-1)");
    expect(boundOpenLoopsReply("NO_RESPONSE", chats)).toBe("NO_RESPONSE");
  });

  it("bounds the length of a reply without a list", () => {
    const long = Array.from({ length: 40 }, (_, index) => `Line ${index} asks something?`).join("\n");
    expect(boundOpenLoopsReply(long, chats).length).toBeLessThanOrEqual(1_200);
  });
});

describe("topics left open", () => {
  const D = 24 * H;
  const topic = (title: string) => `${OPEN_LOOP_TOPIC_MARKER} ${title}`;

  it("adds a topic clause and a negative list to the standing rule, and keeps it empty with the switch off", () => {
    const base = { switchOn: true, ownerPrivate: true, scratchpadAddOffered: true };
    const rule = openLoopsInstruction(base);
    // The question/task sentence is still there word for word.
    expect(rule).toContain(`Open loops: when you ask the person something that is still unanswered, or leave a task you promised or started unfinished, call scratchpad_add right away with a one-line title that starts with "${OPEN_LOOP_MARKER} " and says what is waiting for the person. When it is answered or done, mark that item done.`);
    expect(rule).toContain(`"${OPEN_LOOP_TOPIC_MARKER} "`);
    expect(rule).toMatch(/moves to another subject/);
    for (const phrase of ["would you like me to", "let me know if", "¿quieres que", "avísame si", "déjalo", "no hace falta", "never mind", "forget it", "no need to remind me", "small talk", "solved"]) {
      expect(rule).toContain(phrase);
    }
    expect(rule.length).toBeLessThan(1_400);
    expect(openLoopsInstruction({ ...base, switchOn: false })).toBe("");
    expect(openLoopsInstruction({ ...base, ownerPrivate: false })).toBe("");
    expect(openLoopsInstruction({ ...base, scratchpadAddOffered: false })).toBe("");
  });

  it("is an open loop with its own marker, and keeps its kind when the Mico rewords it", () => {
    expect(OPEN_LOOP_TOPIC_MARKER.startsWith(OPEN_LOOP_MARKER)).toBe(true);
    expect(isOpenLoopItem({ title: topic("Printer jams") })).toBe(true);
    expect(isTopicLoopItem({ title: `  ${topic("Printer jams")}` })).toBe(true);
    expect(isTopicLoopItem({ title: `${OPEN_LOOP_MARKER} Confirm the venue` })).toBe(false);
    expect(isTopicLoopItem({ title: "Printer jams" })).toBe(false);
    // A topic reworded without its marker, or with the plain one, stays a topic.
    expect(keepOpenLoopKind("Printer still jams: driver not tried", topic("Printer jams"))).toBe(topic("Printer still jams: driver not tried"));
    expect(keepOpenLoopKind(`${OPEN_LOOP_MARKER} Printer still jams`, topic("Printer jams"))).toBe(topic("Printer still jams"));
    expect(keepOpenLoopKind(topic("Printer still jams"), topic("Printer jams"))).toBe(topic("Printer still jams"));
    // A question stays a question, exactly as before.
    expect(keepOpenLoopKind("Confirm the venue and time", `${OPEN_LOOP_MARKER} Confirm the venue`)).toBe(`${OPEN_LOOP_MARKER} Confirm the venue and time`);
    expect(keepOpenLoopKind(`${OPEN_LOOP_MARKER} Confirm`, `${OPEN_LOOP_MARKER} Confirm the venue`)).toBe(`${OPEN_LOOP_MARKER} Confirm`);
    expect(keepOpenLoopKind(topic("Venue"), `${OPEN_LOOP_MARKER} Confirm the venue`)).toBe(`${OPEN_LOOP_MARKER} Venue`);
  });

  it("is forgotten after 12 hours (questions after 3) and ignored after 7 days, only while the switch is on", () => {
    const items = [
      { id: "q-3h", title: `${OPEN_LOOP_MARKER} Venue`, updatedAt: ago(3 * H) },
      { id: "t-11h", title: topic("Printer"), updatedAt: ago(11 * H) },
      { id: "t-12h", title: topic("Router"), updatedAt: ago(12 * H) },
      { id: "t-7d", title: topic("Boiler"), updatedAt: ago(7 * D) },
      { id: "t-8d", title: topic("Roof"), updatedAt: ago(8 * D) },
      { id: "plain-25h", title: "Plain", updatedAt: ago(25 * H) },
    ];
    expect(forgottenScratchpadItems(items, now, { openLoops: true }).map((item) => item.id)).toEqual(["t-7d", "plain-25h", "t-12h", "q-3h"]);
    // Switch off: the marker means nothing, so every item keeps the day rule (and is never ignored).
    expect(forgottenScratchpadItems(items, now).map((item) => item.id)).toEqual(["t-8d", "t-7d", "plain-25h"]);
  });

  it("is eligible for the evening check from 12 hours to 7 days while open and not reminded without a change", () => {
    const item = (updatedAt: Date, notes = "", status = "open", title = topic("Printer")) => ({ title, status, notes, updatedAt });
    expect(topicLoopEligible(item(ago(12 * H)), now)).toBe(true);
    expect(topicLoopEligible(item(ago(7 * D)), now)).toBe(true);
    expect(topicLoopEligible(item(ago(11 * H)), now)).toBe(false);
    expect(topicLoopEligible(item(ago(8 * D)), now)).toBe(false);
    expect(topicLoopEligible(item(ago(13 * H), "", "done"), now)).toBe(false);
    expect(topicLoopEligible(item(ago(13 * H), "", "parked"), now)).toBe(false);
    expect(topicLoopEligible(item(ago(13 * H), "", "open", `${OPEN_LOOP_MARKER} Question`), now)).toBe(false);
    // Reminded after its last change: not again until it changes.
    const once = withOpenLoopReminder("Tried a restart.", ago(H));
    expect(topicLoopEligible(item(ago(13 * H), once), now)).toBe(false);
    expect(topicLoopEligible(item(ago(30 * MINUTE_MS), once), now)).toBe(false); // changed, but only 30 minutes ago
    expect(topicLoopEligible(item(ago(13 * H), withOpenLoopReminder("", ago(14 * H))), now)).toBe(true); // changed after the reminder
    // Two reminders without the item being resolved: parked for the check.
    const twice = withOpenLoopReminder(withOpenLoopReminder("", ago(3 * D)), ago(14 * H));
    expect(openLoopReminder(twice, now)).toEqual({ at: ago(14 * H), count: 2 });
    expect(topicLoopEligible(item(ago(13 * H), twice), now)).toBe(false);
    // A malformed or future-dated line counts as no reminder.
    expect(openLoopReminder(`${OPEN_LOOP_MARKER} reminded soon (1)`, now)).toBeNull();
    expect(openLoopReminder(withOpenLoopReminder("", new Date(now.getTime() + D)), now)).toBeNull();
    expect(topicLoopEligible(item(ago(13 * H), withOpenLoopReminder("", new Date(now.getTime() + D))), now)).toBe(true);
  });

  it("writes one content-free reminder line at the end of the notes, replacing an earlier one", () => {
    const at = new Date("2026-12-16T19:05:00.000Z");
    expect(withOpenLoopReminder("", at)).toBe(`${OPEN_LOOP_MARKER} reminded 2026-12-16T19:05:00.000Z (1)`);
    const once = withOpenLoopReminder("Tried a restart.", at);
    expect(once).toBe(`Tried a restart.\n${OPEN_LOOP_MARKER} reminded 2026-12-16T19:05:00.000Z (1)`);
    const later = new Date("2026-12-17T19:05:00.000Z");
    expect(withOpenLoopReminder(once, later)).toBe(`Tried a restart.\n${OPEN_LOOP_MARKER} reminded 2026-12-17T19:05:00.000Z (2)`);
  });

  it("runs the check for an eligible topic alone, and stays quiet with nothing", () => {
    expect(openLoopsContentGate({ candidates: 0, staleItems: 0, topics: 1 })).toEqual({ run: true });
    expect(openLoopsContentGate({ candidates: 0, staleItems: 0, topics: 0 })).toEqual({ run: false, reason: "nothing" });
  });

  it("hands topics over with references, and leaves the note unchanged without them", () => {
    const items = [{ id: "i1", title: `${OPEN_LOOP_MARKER} Venue`, updatedAt: ago(4 * H) }];
    const plain = openLoopsNote({ threads: [], items, now, manual: false });
    expect(openLoopsNote({ threads: [], items, topics: [], now, manual: false })).toBe(plain);
    const note = openLoopsNote({ threads: [], items, topics: [{ ref: "t1", id: "p1", title: topic("Printer <jams>"), updatedAt: ago(14 * H) }], now, manual: false });
    expect(note).toContain("[t1]");
    expect(note).toContain("Printer &lt;jams&gt;");
    expect(note).toContain("id p1");
    expect(note.match(/<\/open_loops>/g)).toHaveLength(1);
  });

  it("tells the check how to treat topics", () => {
    expect(OPEN_LOOPS_PROMPT).toContain(OPEN_LOOP_TOPIC_MARKER);
    expect(OPEN_LOOPS_PROMPT).toMatch(/never say you are doing it/i);
    expect(OPEN_LOOPS_PROMPT).toMatch(/one action per item/i);
    expect(OPEN_LOOPS_PROMPT).toMatch(/read_history|search_history/);
    expect(OPEN_LOOPS_PROMPT).toMatch(/no new information/i);
    expect(OPEN_LOOPS_PROMPT).toContain("[t1]");
    expect(OPEN_LOOPS_PROMPT).not.toMatch(/memory/i);
  });
});

describe("boundOpenLoopsReplyWithTopics", () => {
  const chats = ["/app/bot-1"];
  const refs = ["t1", "t2", "t3", "t4", "t5"];

  it("keeps at most two topics and five items on the server, and removes every reference", () => {
    const reply = [
      "Still open:",
      "- [t1] The printer: try the new driver?",
      "- [t2] The router: did the reset help?",
      "- [t3] The boiler: call the plumber?",
      "  (continued detail of the boiler)",
      "- Did you book the table? [Chat](/app/bot-1)",
      "- [t4] The roof: get a quote?",
      "- Second question?",
      "- Third question?",
      "- Fourth question?",
    ].join("\n");
    const bounded = boundOpenLoopsReplyWithTopics(reply, chats, refs);
    expect(bounded.text).toBe([
      "Still open:",
      "- The printer: try the new driver?",
      "- The router: did the reset help?",
      "- Did you book the table? [Chat](/app/bot-1)",
      "- Second question?",
      "- Third question?",
    ].join("\n"));
    expect(bounded.topics).toEqual(["t1", "t2"]);
    expect(bounded.text).not.toMatch(/\[t\d\]/);
  });

  it("counts a topic named twice once, ignores references it was not given, and reports only what survives the length cut", () => {
    expect(boundOpenLoopsReplyWithTopics("- [t2] Router?\n- [T2] still the router\n- [t9] unknown", chats, refs))
      .toEqual({ text: "- Router?\n- still the router\n- unknown", topics: ["t2"] });
    const long = `${Array.from({ length: 60 }, (_, index) => `Line ${index} asks something?`).join("\n")}\n- [t1] Printer?`;
    const cut = boundOpenLoopsReplyWithTopics(long, chats, refs);
    expect(cut.text.length).toBeLessThanOrEqual(1_200);
    expect(cut.topics).toEqual([]);
  });

  it("passes the exact silent sentinel through, and without topics is exactly the earlier bound", () => {
    expect(boundOpenLoopsReplyWithTopics("NO_RESPONSE", chats, refs)).toEqual({ text: "NO_RESPONSE", topics: [] });
    const reply = "Still waiting:\n1. First [t1]?\n2. Second?\n3. Third?\n4. Fourth?\n5. Fifth?\n6. Sixth?";
    expect(boundOpenLoopsReplyWithTopics(reply, chats, [])).toEqual({ text: boundOpenLoopsReply(reply, chats), topics: [] });
    expect(boundOpenLoopsReply(reply, chats)).toContain("[t1]");
  });
});

describe("topics left open: review fixes (R2)", () => {
  const chats = ["/app/bot-1"];
  const refs = ["t1", "t2", "t3"];

  it("never claims the check can see other chats, and stays silent when unsure (finding 4)", () => {
    expect(OPEN_LOOPS_PROMPT).not.toMatch(/other chats/i);
    expect(OPEN_LOOPS_PROMPT).toMatch(/only what your tools show/i);
    expect(OPEN_LOOPS_PROMPT).toMatch(/not sure it is still open, leave it out/i);
  });

  it("counts items and topics after the references are taken out (finding 8)", () => {
    // A reference written before the list marker still makes a list item: five items in all.
    const bounded = boundOpenLoopsReplyWithTopics("[t1] - A\n[t2] - B\n- C\n- D\n- E\n- F\n- G", chats, refs);
    expect(bounded.text).toBe("- A\n- B\n- C\n- D\n- E");
    expect(bounded.topics).toEqual(["t1", "t2"]);
  });

  it("posts and records nothing for a reference without words (finding 8)", () => {
    expect(boundOpenLoopsReplyWithTopics("- [t1]", chats, refs)).toEqual({ text: "", topics: [] });
    expect(boundOpenLoopsReplyWithTopics("- [t1]\n- [t2] Router: did the reset help?", chats, refs))
      .toEqual({ text: "- Router: did the reset help?", topics: ["t2"] });
  });

  it("ignores the bound's own internal markers written by the model (finding 8)", () => {
    const bounded = boundOpenLoopsReplyWithTopics("- [t1] A\n- [t2] B\n- \uE000t3\uE001 C", chats, refs);
    expect(bounded.topics).toEqual(["t1", "t2"]);
    expect(bounded.text).not.toMatch(/[\uE000\uE001]/);
    expect(bounded.text).toBe("- A\n- B\n- t3 C");
  });

  it("rejects impossible dates and counters outside one and two (finding 11)", () => {
    const now = new Date("2026-12-16T18:30:00.000Z");
    expect(openLoopReminder(`${OPEN_LOOP_MARKER} reminded 2026-02-30T07:00:00.000Z (1)`, now)).toBeNull();
    expect(openLoopReminder(`${OPEN_LOOP_MARKER} reminded 2026-02-28T07:00:00.000Z (999)`, now)).toBeNull();
    expect(openLoopReminder(`${OPEN_LOOP_MARKER} reminded 2026-02-28T07:00:00.000Z (3)`, now)).toBeNull();
    expect(openLoopReminder(`${OPEN_LOOP_MARKER} reminded 2026-02-28T07:00:00.000Z (0)`, now)).toBeNull();
    expect(openLoopReminder(`${OPEN_LOOP_MARKER} reminded 2026-02-28T07:00:00.000Z (2)`, now)).toEqual({ at: new Date("2026-02-28T07:00:00.000Z"), count: 2 });
  });

  it("keeps a reminded note within the notes limit, shortening the note's tail (finding 12)", () => {
    const at = new Date("2026-12-16T19:05:00.000Z");
    // 4,000 characters: the scratchpad's notes limit for the person, the API and every tool.
    const full = "x".repeat(4_000);
    const reminded = withOpenLoopReminder(full, at);
    expect(reminded.length).toBeLessThanOrEqual(4_000);
    expect(OPEN_LOOP_NOTES_MAX).toBe(4_000);
    expect(reminded.endsWith(`\n${OPEN_LOOP_MARKER} reminded 2026-12-16T19:05:00.000Z (1)`)).toBe(true);
    expect(reminded.split("\n")[0]!.endsWith("x…")).toBe(true);
    // A second reminder still fits and still counts.
    expect(openLoopReminder(withOpenLoopReminder(reminded, new Date(at.getTime() + 1000)), new Date(at.getTime() + 2000))?.count).toBe(2);
    // Notes a model may write to a topic always leave room for the line.
    expect(withOpenLoopReminder("y".repeat(OPEN_LOOP_TOPIC_NOTES_MAX), at)).toBe(`${"y".repeat(OPEN_LOOP_TOPIC_NOTES_MAX)}\n${OPEN_LOOP_MARKER} reminded 2026-12-16T19:05:00.000Z (1)`);
  });
});
