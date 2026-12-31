import type { ThreadMessage } from "@mycellios/contracts";
import { expect, it } from "vitest";
import { readableReplyText, replyVoiceSource } from "./reply-playback";

const reply = {
  id: "answer",
  role: "bot",
  botId: "member",
  blocks: [
    { kind: "text", text: "Notes before the final step" },
    { kind: "steps", steps: [{ label: "Search", count: 1 }] },
    { kind: "progress", text: "Checking" },
    { kind: "meta", text: "Annotation" },
    { kind: "ask", text: "Choose an action" },
    { kind: "text", text: "Answer." },
    { kind: "text", text: "∅" },
    { kind: "text", text: "Second paragraph." },
  ],
} as ThreadMessage;

it("offers only the final Mico text for manual reading", () => {
  expect(readableReplyText(reply)).toBe("Answer.\nSecond paragraph.");
  expect(readableReplyText({ ...reply, progress: true })).toBe("");
  expect(readableReplyText({ ...reply, role: "user" })).toBe("");
  expect(readableReplyText({ ...reply, id: "progress:1" })).toBe("");
  expect(readableReplyText({ ...reply, blocks: reply.blocks.slice(0, 5) })).toBe("");
});

it("respects the selected output and never substitutes a provider for device speech", () => {
  const all = { native: true, device: true, provider: true };
  expect(replyVoiceSource("local", all)).toBe("local");
  expect(replyVoiceSource("provider", all)).toBe("provider");
  expect(replyVoiceSource("device", all)).toBe("device");
  expect(replyVoiceSource("device", { ...all, device: false })).toBeNull();
  expect(replyVoiceSource("local", { ...all, native: false, provider: false })).toBe("device");
  expect(replyVoiceSource("provider", { ...all, provider: false, device: false })).toBeNull();
});
