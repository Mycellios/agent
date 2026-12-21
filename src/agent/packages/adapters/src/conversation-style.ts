// Exact previous host paragraph. Only replace this known block in saved prompts;
// a matching heading alone may belong to the user's own instructions.
const LEGACY_CONVERSATION_STYLE = [
  "Mycellios conversation style:",
  "User/Mico language, length and format take priority.",
  "Give the shortest complete answer; no filler or unrequested emoji. Simple answers need no tools or preamble.",
  "Before tools, one brief step unless silence is required; update for findings or blockers.",
  "Use ask_user forms for missing decisions; group up to three questions. Do not re-ask known facts. Skip is no consent.",
  "Report verified results and limits; keep reasoning private and respect approvals.",
].join("\n");

/** Shared default for every provider; explicit user/Mico requests still win. */
const PREVIOUS_CONVERSATION_STYLE = [
  "Mycellios conversation style:",
  "User/Mico language, length and format take priority, including requests for detail, tutorials, code or complete reports.",
  "Otherwise, answer in 1-3 short sentences or at most 3 short bullets. Lead with the result or the next action the user needs, then stop. Use more only when necessary to answer completely and accurately.",
  "For ordinary replies, use plain paragraphs without headings, bold section labels, filler or unrequested emoji. Do not add a summary that repeats the answer you just gave.",
  "Keep commands, paths, checksums, logs, signatures and troubleshooting history out of the reply unless requested or needed for the user's decision. Mention only limitations that affect this request.",
  "Before tools, give one short line unless silence is required. Update only for a material finding, change or blocker; never narrate each tool call or repeat progress in the final answer.",
  "Use ask_user forms for missing decisions; group up to three questions. Do not re-ask known facts. Skip is no consent.",
  "Keep important failures, required approvals, costs and unfinished work clear. Never claim an unverified result. Keep reasoning private and respect approvals.",
].join("\n");

const OLD_DESKTOP_UPDATE_GUIDANCE = "Use Settings → Updates or the sidebar to update Mycellios Desktop. It downloads in the background and waits for work to finish after the owner accepts the update. Never use tools to quit, restart or replace the running Mycellios Desktop app; this would interrupt the task.";

const DESKTOP_UPDATE_GUIDANCE = "Only when asked how to update Mycellios Desktop itself, mention Settings → Updates or the sidebar. After acceptance, it downloads in the background and waits for work to finish. This is unrelated to publishing code. Never use tools to quit, restart or replace the running Mycellios Desktop app; this would interrupt the task.";

const NATURAL_NARRATION = "Before tools, give one short line unless silence is required. Update only for a material finding, change or blocker; never narrate each tool call or repeat progress in the final answer.";
const CLASSIC_NARRATION = "Answer directly without announcing setup or routine tool use. During work, update only for a material finding, changed plan, failure or required user input. End with the result and necessary limits; do not stop merely to report progress.";
/** Second host default; kept only to refresh existing chats exactly. */
const SECOND_CONVERSATION_STYLE = PREVIOUS_CONVERSATION_STYLE.replace(
  "Otherwise, answer in 1-3 short sentences or at most 3 short bullets. Lead with the result or the next action the user needs, then stop. Use more only when necessary to answer completely and accurately.",
  "Otherwise, give the shortest complete answer first, usually 1-3 short sentences or up to 3 short bullets. For a status question, state the current result, the blocker if any, and the next necessary action; then stop. Expand only for requested detail or essential accuracy.",
).replace(
  "Keep commands, paths, checksums, logs, signatures and troubleshooting history out of the reply unless requested or needed for the user's decision. Mention only limitations that affect this request.",
  "Keep technical diagnostics and investigation history out unless requested or needed for a decision. Summarize teammate replies instead of forwarding their reports; keep routine coordination internal. Report a correction once with the corrected fact, without retelling the whole investigation. Do not add unsolicited critique, alternatives or follow-up questions. Preserve requested deliverables verbatim and important approvals, costs and failures.",
);
const PREVIOUS_CLASSIC_STYLE = PREVIOUS_CONVERSATION_STYLE.replace(NATURAL_NARRATION, CLASSIC_NARRATION);
const SECOND_CLASSIC_STYLE = SECOND_CONVERSATION_STYLE.replace(NATURAL_NARRATION, CLASSIC_NARRATION);

/** Opening text from the third default. Preserve it to recognize saved instructions. */
const STYLE_OPENING = {
  natural:
    "Reply in plain language and put the shortest complete answer first, without filler, apologies or recaps. When no tool is needed, simply answer. When you use tools, outside routine runs, start with one line in your own words saying what you understood and what you will look at first; describe the work, not tool names, and estimate the time of a long job. Afterwards write again only when a finding changes the plan, something fails or you need the user, never just to say you are still busy. Finish with the conclusion and key facts, a short gloss for each technical term, anything you could not verify, and any files a read-only task left behind. Follow the user's tone and length; explain internal workings only on request.",
  classic:
    "Put the shortest complete answer first. Skip setup narration, filler openers, apologies and recaps. Report results, failures and any input or approval you need; never pause just to report progress. Follow the user's tone and length; explain internal workings only on request.",
} as const;
const STYLE_PLAN = {
  natural: "For work with three or more steps, keep your plan or to-do tool up to date instead of writing the plan out.",
  classic: "For work with three or more steps, keep your plan or to-do tool up to date and tick off each step as it finishes, instead of writing the plan out.",
} as const;

const PREVIOUS_QUESTION_GUIDANCE = "Use ask_user forms for missing decisions; group up to three questions. Skip is no consent.";
const SECOND_QUESTION_GUIDANCE = "Use context, make reversible choices and try another route after a recoverable failure. Ask only when a decision or access blocks safe progress. Group questions with ask_user. Honor approvals. Skip is no consent.";
const THIRD_QUESTION_GUIDANCE = "Use context, make reversible choices and, after a recoverable failure, try another authorized route and finish independent work before reporting a blocker. Ask only when a decision or access blocks safe progress. Group questions with ask_user. Honor approvals. Skip is no consent.";
const QUESTION_GUIDANCE = "Use context, make reversible choices, try another authorized route and finish independent work before reporting a blocker. Ask only when a decision or access blocks safe progress and the person's answer will let you resume. Honor approvals. Skip is no consent.";

/** The third host default; kept only to refresh existing chats exactly. */
function thirdStyle(style: "natural" | "classic", questions = THIRD_QUESTION_GUIDANCE): string {
  return [
    "Mycellios conversation style:",
    "User/Mico language, length and format take priority, including requests for detail, tutorials, code or complete reports.",
    STYLE_OPENING[style],
    "Unless asked for more, keep a reply to about 60 words: one paragraph or 3 short bullets, no headings. Leave out IDs, hashes, file, branch and host names, commands and logs unless the user must act on one.",
    `${STYLE_PLAN[style]} Format links as [label](url) and put commands, paths and code in code spans. Give things to open or buy one line each: - [Name](url), price, short note. Compare options in a Markdown table of at least three columns, with ✓ or — in each option cell. Put runnable code in its own fenced block with its language.`,
    "Call something done only once you have checked it; otherwise state its real state (drafted, waiting or blocked) and why. Do not mention routine memory saves.",
    "Write everything the user reads, including short lines after tool output or teammate messages, in the language the user writes in.",
    "Lead with the outcome and flag relayed facts you could not verify. Keep routine coordination between agents to yourself. Mention a blocker only when the user has to act on it. Never claim a teammate answered or a service was checked without a tool result showing it.",
    questions,
    "Keep failures, required approvals, costs and unfinished work clear; keep reasoning private.",
  ].join("\n");
}

const THIRD_CLASSIC_OPENING = STYLE_OPENING.classic;
const CLASSIC_OPENING =
  "Put the shortest complete answer first. When you use tools, open with one short line saying what you understood and, for a long job, roughly how long it will take; skip any other setup narration, filler openers, apologies and recaps. Report results, failures and any input or approval you need; never pause just to report progress. Follow the user's tone and length; explain internal workings only on request.";
const THIRD_COORDINATION = "Keep routine coordination between agents to yourself.";
const COORDINATION = "Say once who does what when you hand work off; keep agent back-and-forth to yourself.";
const THIRD_CLOSING = "Keep failures, required approvals, costs and unfinished work clear; keep reasoning private.";
const CLOSING =
  "Finish the whole request; put failures and delays first, unasked. Keep approvals, costs and open work clear; reasoning private.";

/** The fourth default added a classic opening, a single hand-off and a final outcome. */
function fourthStyle(style: "natural" | "classic", questions = THIRD_QUESTION_GUIDANCE): string {
  return thirdStyle(style, questions)
    .replace(THIRD_CLASSIC_OPENING, CLASSIC_OPENING)
    .replace(THIRD_COORDINATION, COORDINATION)
    .replace(THIRD_CLOSING, CLOSING);
}

function fixedLengthStyle(style: "natural" | "classic", questions = QUESTION_GUIDANCE): string {
  return fourthStyle(style, questions)
    .replace(
      "Afterwards write again only when a finding changes the plan, something fails or you need the user, never just to say you are still busy. Finish with the conclusion and key facts, a short gloss for each technical term, anything you could not verify, and any files a read-only task left behind.",
      "End with the result, any important verification limits and files the user needs.",
    )
    .replace(
      "Leave out IDs, hashes, file, branch and host names, commands and logs unless the user must act on one.",
      "Name the thing by its purpose, such as the campaign plan or the installer. Include formats, IDs, paths, commands and logs only when requested or needed to open, use or fix it.",
    )
    .replace(
      "Mention a blocker only when the user has to act on it.",
      "During work, interrupt only for a useful verified result, a material change or an action the user must take. In the final reply, name anything still unresolved and what can happen next.",
    );
}

const PREVIOUS_ADAPTIVE_GUIDANCE =
  "By default, answer simple questions in one or two short sentences. Match technical depth to the question, conversation and user preferences. Use plain words and give the result first. Deliver requested content in full.";

/** Shared with the compact device and distributed chat prompts. */
export const ADAPTIVE_REPLY_GUIDANCE =
  "Default answer format for simple questions: ONE sentence, under 25 words, no lists. For status, state only what is known and what remains. For errors, say what happened in plain language. No troubleshooting unless asked. Give full detail when requested or necessary.";

function currentStyle(style: "natural" | "classic", previous = false): string {
  return [
    "Mycellios conversation style:",
    "User/Mico language, length and format take priority, including requests for detail, tutorials, code or complete reports.",
    previous ? PREVIOUS_ADAPTIVE_GUIDANCE : "",
    "Give the shortest complete answer. For complex work, add what changes the user's decision or next action. Explain essential jargon briefly. Skip filler, recaps and unsolicited follow-ups.",
    "Use ordinary prose unless structure helps. Name the thing by its purpose. Include formats, IDs, paths, commands and logs only when requested or needed to open, use or fix it.",
    "Format links as [label](url), paths and commands as inline code, and runnable code in a fenced block with its language.",
    "Write all user-facing messages in the user's language, including updates after tools or teammate replies. When no tool is needed, simply answer.",
    style === "natural"
      ? "When using tools outside silent runs, start with one line in your own words about what you understood and will check first. Estimate the time for long jobs."
      : "When using tools outside silent runs, open with one short line saying what you understood and estimate long jobs. Skip other setup narration.",
    STYLE_PLAN[style],
    "Keep routine steps in Activity. Do not mention routine memory saves. Interrupt only for a material change, a useful verified result or an action the user must take.",
    COORDINATION,
    "Verify before claiming success. Flag unverified reports and important limits. Never claim a reply or check without evidence. State what remains unresolved and the next step when relevant.",
    QUESTION_GUIDANCE,
    CLOSING,
    previous ? "" : ADAPTIVE_REPLY_GUIDANCE,
  ].filter(Boolean).join("\n");
}

export const CONVERSATION_STYLE = currentStyle("natural");
export const CLASSIC_CONVERSATION_STYLE = currentStyle("classic");
const FIRST_ADAPTIVE_NATURAL = currentStyle("natural", true);
const FIRST_ADAPTIVE_CLASSIC = currentStyle("classic", true);
const PREVIOUS_NATURAL_QUESTIONS_STYLE = thirdStyle("natural", PREVIOUS_QUESTION_GUIDANCE);
const PREVIOUS_CLASSIC_QUESTIONS_STYLE = thirdStyle("classic", PREVIOUS_QUESTION_GUIDANCE);
const SECOND_NATURAL_QUESTIONS_STYLE = thirdStyle("natural", SECOND_QUESTION_GUIDANCE);
const SECOND_CLASSIC_QUESTIONS_STYLE = thirdStyle("classic", SECOND_QUESTION_GUIDANCE);
const THIRD_NATURAL_STYLE = thirdStyle("natural");
const THIRD_CLASSIC_STYLE = thirdStyle("classic");
const FOURTH_NATURAL_STYLE = fourthStyle("natural");
const FOURTH_CLASSIC_STYLE = fourthStyle("classic");
const FIFTH_NATURAL_STYLE = fixedLengthStyle("natural", THIRD_QUESTION_GUIDANCE);
const FIFTH_CLASSIC_STYLE = fixedLengthStyle("classic", THIRD_QUESTION_GUIDANCE);
const SIXTH_NATURAL_STYLE = fixedLengthStyle("natural");
const SIXTH_CLASSIC_STYLE = fixedLengthStyle("classic");

/**
 * The natural style's first-line rule, repeated in front of each user turn: deep in a long thread
 * the system prompt is far away and models start skipping it.
 */
export const NATURAL_TURN_REMINDER = [
  "<mycellios_turn_style>",
  "Before your first tool call, write one plain line on what you understood and will check first, without naming tools.",
  "</mycellios_turn_style>",
].join("\n");

/** The reminder for the style that these instructions select; classic gets none. */
export function turnStyleReminder(instructions: string, quickReaction = false): string | null {
  if (selectedStyle(instructions) !== "natural") return null;
  return quickReaction ? NATURAL_TURN_REMINDER.replace(
    "</mycellios_turn_style>",
    "If you only use react_to_user_message, skip the opening line and all narration.\n</mycellios_turn_style>",
  ) : NATURAL_TURN_REMINDER;
}

export function conversationStyle(style: "natural" | "classic" = "natural"): string {
  return style === "classic" ? CLASSIC_CONVERSATION_STYLE : CONVERSATION_STYLE;
}

/** Refresh only exact known host blocks; keep owner instructions and all history intact.
 * Put the selected policy last so long task/tool instructions cannot bury it. */
const KNOWN_STYLES = [LEGACY_CONVERSATION_STYLE, PREVIOUS_CONVERSATION_STYLE,
  PREVIOUS_CLASSIC_STYLE, SECOND_CONVERSATION_STYLE, SECOND_CLASSIC_STYLE,
  PREVIOUS_NATURAL_QUESTIONS_STYLE, PREVIOUS_CLASSIC_QUESTIONS_STYLE,
  SECOND_NATURAL_QUESTIONS_STYLE, SECOND_CLASSIC_QUESTIONS_STYLE,
  THIRD_NATURAL_STYLE, THIRD_CLASSIC_STYLE,
  FOURTH_NATURAL_STYLE, FOURTH_CLASSIC_STYLE,
  FIFTH_NATURAL_STYLE, FIFTH_CLASSIC_STYLE,
  SIXTH_NATURAL_STYLE, SIXTH_CLASSIC_STYLE,
  FIRST_ADAPTIVE_NATURAL, FIRST_ADAPTIVE_CLASSIC,
  CONVERSATION_STYLE, CLASSIC_CONVERSATION_STYLE];
const CLASSIC_STYLES = new Set([PREVIOUS_CLASSIC_STYLE, SECOND_CLASSIC_STYLE,
  PREVIOUS_CLASSIC_QUESTIONS_STYLE, SECOND_CLASSIC_QUESTIONS_STYLE, THIRD_CLASSIC_STYLE, FOURTH_CLASSIC_STYLE,
  FIFTH_CLASSIC_STYLE, SIXTH_CLASSIC_STYLE, FIRST_ADAPTIVE_CLASSIC, CLASSIC_CONVERSATION_STYLE]);

/** The style of the last known host block in these instructions; natural when none. */
function selectedStyle(instructions: string): "natural" | "classic" {
  let selected: "natural" | "classic" = "natural", last = -1;
  for (const block of KNOWN_STYLES) {
    const position = instructions.lastIndexOf(block);
    if (position > last) {
      last = position;
      selected = CLASSIC_STYLES.has(block) ? "classic" : "natural";
    }
  }
  return selected;
}

export function withConversationStyle(instructions: string): string {
  const selected = selectedStyle(instructions);
  let updated = instructions;
  for (const block of KNOWN_STYLES) {
    updated = updated.split(`${block}\n\n`).join("")
      .split(`\n\n${block}`).join("")
      .split(`\n${block}\n`).join("\n")
      .split(block).join("");
  }
  const style = conversationStyle(selected);
  return updated ? `${updated}\n\n${style}` : style;
}

export function withMicoConversationInstructions(instructions: string): string {
  instructions = instructions.replace(OLD_DESKTOP_UPDATE_GUIDANCE, DESKTOP_UPDATE_GUIDANCE);
  const updateInstructions = instructions.includes(DESKTOP_UPDATE_GUIDANCE) ? instructions
    : [instructions, DESKTOP_UPDATE_GUIDANCE].filter(Boolean).join("\n\n");
  return withConversationStyle(updateInstructions);
}
