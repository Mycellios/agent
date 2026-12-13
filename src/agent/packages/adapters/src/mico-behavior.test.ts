import { expect, it } from "vitest";
import { micoBehaviorInstructions, SPREADSHEET_EDIT_GUIDANCE } from "./mico-behavior.js";
import { CONVERSATION_STYLE } from "./conversation-style.js";

it("delivers the current compact default for each run without changing optional plan preferences", () => {
  const text = micoBehaviorInstructions({ showPlan: false }, {});
  expect(text).toContain(CONVERSATION_STYLE);
  expect(text).toContain("requests for detail, tutorials, code or complete reports");
  expect(text).toContain("Keep approvals, costs and open work clear");
  expect(text).not.toContain("Before a long");
});

it("requests a brief plan only when enabled and never grants action permission", () => {
  expect(micoBehaviorInstructions({ showPlan: false }, {})).not.toContain("Before a long");
  const text = micoBehaviorInstructions({ showPlan: true }, {});
  expect(text).toContain("Before a long"); expect(text).toContain("never authorizes"); expect(text).toContain("Do not expose private chain-of-thought");
  expect(micoBehaviorInstructions({ showPlan: true }, { showPlan: false })).not.toContain("Before a long");
});

it("shows a plan by default without holding the work, and waits on the card only when the owner chose a wait", () => {
  const byDefault = micoBehaviorInstructions({}, {});
  expect(byDefault).toContain("then start at once; never stop to wait for approval of the plan");
  expect(byDefault).not.toContain("acknowledge_request");
  for (const wait of [10, null]) {
    const card = micoBehaviorInstructions({ planAutoStartSeconds: wait }, {});
    expect(card).toContain("call it first and wait for its answer");
    expect(card).toContain("never authorizes");
  }
});
it("delivers owner preferences to every Mico without granting approvals", () => {
  expect(micoBehaviorInstructions({}, {})).not.toContain("<owner_preferences>");
  expect(micoBehaviorInstructions({ accountInstructions: "  \n " }, {})).not.toContain("<owner_preferences>");
  const text = micoBehaviorInstructions({ accountInstructions: "  Reply in English.\nAlways plan first.  " }, { showPlan: false });
  expect(text).toContain("<owner_preferences>\nReply in English.\nAlways plan first.\n</owner_preferences>");
  expect(text).toContain("unless this Mico's private instructions or the owner's current request say otherwise");
  expect(text).toContain("never authorize an action");
});
it("asks for spreadsheet edits to be saved and checked through an authorized tool", () => {
  const text = micoBehaviorInstructions({}, {});
  expect(text).toContain(SPREADSHEET_EDIT_GUIDANCE);
  expect(text).toContain("make and save the requested changes yourself");
  expect(text).toContain("prefer a writable connector");
  expect(text).toContain("the PC shell can automate Excel directly");
  expect(text).toContain("disable macros and external link updates");
  expect(text).toContain("save back to the original file");
  expect(text).toContain("check the saved cells or formulas afterward");
  expect(text).toContain("use the normal permission prompts");
  expect(text).toContain("report the specific missing access or permission");
});
it("co-author instructions preserve the human author and require authorized commits", () => {
  expect(micoBehaviorInstructions({}, {})).toContain("Only when the user has authorized");
  expect(micoBehaviorInstructions({}, {})).toContain("Keep the user's configured author");
  expect(micoBehaviorInstructions({ gitCoauthor: false }, {})).not.toContain("Co-authored-by:");
});

it("delivers the chosen style with the same safety and explicit plan preferences", () => {
  const classic = micoBehaviorInstructions({responseStyle: "classic", showPlan: true}, {});
  // Classic skips filler, not the opening line saying what it understood.
  expect(classic).toContain("open with one short line saying what you understood");
  expect(classic).not.toContain("start with one line in your own words");
  expect(classic).toContain("Before a long");
  expect(micoBehaviorInstructions({}, {})).toContain("start with one line in your own words");
});
