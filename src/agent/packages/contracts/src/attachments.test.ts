import { describe, expect, it } from "vitest";
import {
  ATTACHMENT_AUDIO_MIME_TYPES,
  ATTACHMENT_XLSX_MIME_TYPE,
  isAcceptableAttachmentMimeType,
  isAllowedAttachmentMimeType,
  isAttachmentAudioMimeType,
  MessageBlock,
  validateThreadsSendInput,
} from "./index.js";

describe("attachment contracts", () => {
  it("accepts any well-formed attachment type", () => {
    expect(isAcceptableAttachmentMimeType("application/vnd.ms-excel")).toBe(true);
    expect(isAcceptableAttachmentMimeType("application/octet-stream")).toBe(true);
    expect(isAcceptableAttachmentMimeType("application/vnd.example.custom")).toBe(true);
    expect(isAcceptableAttachmentMimeType("not a mime")).toBe(false);
    expect(isAcceptableAttachmentMimeType("")).toBe(false);
  });

  it("allows an Excel workbook as a file block", () => {
    expect(isAllowedAttachmentMimeType(ATTACHMENT_XLSX_MIME_TYPE)).toBe(true);
    expect(
      MessageBlock.parse({
        kind: "file",
        artifactId: "workbook-1",
        mimeType: ATTACHMENT_XLSX_MIME_TYPE,
        name: "balances.xlsx",
        size: 42,
      }),
    ).toMatchObject({ kind: "file", mimeType: ATTACHMENT_XLSX_MIME_TYPE });
  });

  it.each(ATTACHMENT_AUDIO_MIME_TYPES)("allows %s as an audio file block", (mimeType) => {
    expect(isAllowedAttachmentMimeType(mimeType)).toBe(true);
    expect(isAttachmentAudioMimeType(mimeType)).toBe(true);
    expect(
      MessageBlock.parse({ kind: "file", artifactId: "audio-1", mimeType, name: "clip", size: 42 }),
    ).toMatchObject({ kind: "file", mimeType });
  });
  it("rejects unknown audio", () => {
    expect(isAllowedAttachmentMimeType("audio/flac")).toBe(false);
    expect(isAttachmentAudioMimeType("audio/flac")).toBe(false);
    expect(isAttachmentAudioMimeType("video/mp4")).toBe(false);
  });
  it("requires text or attachments for threads.send", () => {
    expect(validateThreadsSendInput({ text: "hello" })).toBe(true);
    expect(validateThreadsSendInput({ artifactIds: ["art_1"] })).toBe(true);
    expect(validateThreadsSendInput({})).toBe(false);
    expect(validateThreadsSendInput({ artifactIds: ["a", "b", "c", "d", "e"] })).toBe(true);
  });
});
