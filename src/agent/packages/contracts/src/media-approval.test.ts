import { describe, expect, it } from "vitest";
import { MessageBlock } from "./events.js";
import { DEMO_VIDEO_MODEL_ID, type MediaApprovalCard, resolveMediaApprovalAnswer } from "./media-approval.js";

const video: MediaApprovalCard = {
  kind: "video",
  prompt: "waves",
  models: [
    { id: "mycellios/media/a", name: "A", durations: [4, 8], maximumCreditsMicrounits: 400_000 },
    { id: "mycellios/media/b", name: "B", durations: [5], maximumCreditsMicrounits: 900_000 },
  ],
  model: "mycellios/media/a",
  duration: 4,
  quote: { maximumMicrounits: 120_000 },
};
const answer = (media: unknown) => JSON.stringify({ media });

describe("media approval answers", () => {
  it("approves the card's own quote with a bare allow", () => {
    expect(resolveMediaApprovalAnswer(video, "allow")).toEqual({
      model: "mycellios/media/a",
      duration: 4,
      maximumMicrounits: 120_000,
    });
  });

  it("has nothing to approve while the price is unavailable", () => {
    expect(resolveMediaApprovalAnswer({ ...video, quote: undefined }, "allow")).toBeNull();
  });

  it("accepts another catalog model and duration with its re-quoted ceiling", () => {
    expect(
      resolveMediaApprovalAnswer(video, answer({ model: "mycellios/media/b", duration: 5, maximumMicrounits: 700_000 })),
    ).toEqual({ model: "mycellios/media/b", duration: 5, maximumMicrounits: 700_000 });
  });

  it.each([
    ["an unknown model", { model: "other", duration: 4, maximumMicrounits: 1 }],
    ["a duration the model lacks", { model: "mycellios/media/b", duration: 4, maximumMicrounits: 1 }],
    ["a missing video duration", { model: "mycellios/media/a", maximumMicrounits: 1 }],
    ["a fractional ceiling", { model: "mycellios/media/a", duration: 4, maximumMicrounits: 1.5 }],
    ["extra fields", { model: "mycellios/media/a", duration: 4, maximumMicrounits: 1, size: "4K" }],
  ])("rejects %s", (_label, media) => {
    expect(resolveMediaApprovalAnswer(video, answer(media))).toBeNull();
  });

  it("rejects a duration on an image and malformed answers", () => {
    const image: MediaApprovalCard = {
      ...video,
      kind: "image",
      duration: undefined,
      models: [{ id: "img", name: "I", durations: [], maximumCreditsMicrounits: 1 }],
      model: "img",
    };
    expect(resolveMediaApprovalAnswer(image, answer({ model: "img", duration: 4, maximumMicrounits: 1 }))).toBeNull();
    expect(resolveMediaApprovalAnswer(image, answer({ model: "img", maximumMicrounits: 1 }))).toEqual({
      model: "img",
      maximumMicrounits: 1,
    });
    expect(resolveMediaApprovalAnswer(image, "{not json")).toBeNull();
    expect(resolveMediaApprovalAnswer(image, "always")).toBeNull();
  });

  it("is carried on an approval ask block", () => {
    const parsed = MessageBlock.safeParse({
      kind: "ask",
      text: "Generate a video with your Credits?",
      approvalEffectId: "effect",
      media: video,
      status: "pending",
      actions: [
        { id: "allow", label: "Allow once" },
        { id: "deny", label: "Deny" },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  describe("demo video price card", () => {
    const demo: MediaApprovalCard = {
      kind: "demo_video",
      prompt: "Record a demo of https://app.example.com/",
      models: [{ id: DEMO_VIDEO_MODEL_ID, name: "Demo video", durations: [], maximumCreditsMicrounits: 52_000 }],
      model: DEMO_VIDEO_MODEL_ID,
      quote: { maximumMicrounits: 52_000 },
    };

    it("approves exactly the quoted recording, with no duration", () => {
      expect(resolveMediaApprovalAnswer(demo, "allow")).toEqual({
        model: DEMO_VIDEO_MODEL_ID,
        maximumMicrounits: 52_000,
      });
      expect(resolveMediaApprovalAnswer({ ...demo, quote: undefined }, "allow")).toBeNull();
    });

    it.each([
      ["a duration", { model: DEMO_VIDEO_MODEL_ID, duration: 5, maximumMicrounits: 1 }],
      ["another model", { model: "mycellios/media/a", maximumMicrounits: 1 }],
    ])("rejects %s", (_label, media) => {
      expect(resolveMediaApprovalAnswer(demo, answer(media))).toBeNull();
    });

    it("is carried on an approval ask block", () => {
      const parsed = MessageBlock.safeParse({
        kind: "ask",
        text: "Record a demo video with your Credits?",
        approvalEffectId: "effect",
        media: demo,
        status: "pending",
        actions: [
          { id: "allow", label: "Allow once" },
          { id: "deny", label: "Deny" },
        ],
      });
      expect(parsed.success).toBe(true);
    });
  });
});
