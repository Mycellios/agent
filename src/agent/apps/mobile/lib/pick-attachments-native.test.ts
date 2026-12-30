import {
  ARTIFACT_NAME_MAX_LENGTH,
  ATTACHMENT_MAX_COUNT,
  attachmentMaxBytes,
} from "@mycellios/contracts";
import * as DocumentPicker from "expo-document-picker";
import { beforeEach, describe, expect, it, vi } from "vitest";

const file = vi.hoisted(() => ({
  size: 11 * 1024 * 1024,
  base64: vi.fn().mockResolvedValue("aGVsbG8="),
}));
vi.mock("expo-file-system", () => ({
  File: class {
    info() {
      return { size: file.size };
    }
    base64() {
      return file.base64();
    }
  },
}));
vi.mock("expo-document-picker", () => ({
  getDocumentAsync: vi.fn().mockResolvedValue({
    canceled: false,
    assets: [{ name: "large.txt", mimeType: "text/plain", uri: "file:///fake/large.txt" }],
  }),
}));
vi.mock("expo-image-picker", () => ({}));
vi.mock("expo-modules-core", () => ({
  requireOptionalNativeModule: vi.fn(() => ({})),
}));

import { pickDocuments } from "./pick-attachments";

beforeEach(() => file.base64.mockClear());

describe("native attachment reads", () => {
  function choose(...names: string[]) {
    vi.mocked(DocumentPicker.getDocumentAsync).mockResolvedValueOnce({
      canceled: false,
      assets: names.map((name, index) => ({
        name,
        mimeType: "text/plain",
        uri: `file:///fake/${index}.txt`,
        lastModified: 0,
      })),
    });
  }

  it("keeps both neighbors of an unreadable document without consuming another slot", async () => {
    choose("first.txt", "gone.txt", "last.txt", "extra.txt");
    file.base64.mockResolvedValueOnce("YQ==").mockRejectedValueOnce(new Error("unavailable"));
    const result = await pickDocuments(ATTACHMENT_MAX_COUNT - 2, file.size + 1);
    expect(result.attachments.map((item) => item.name)).toEqual(["first.txt", "last.txt"]);
    expect(result.skipped).toEqual([
      { name: "gone.txt", reason: "read failed" },
      { name: "extra.txt", reason: `max ${ATTACHMENT_MAX_COUNT} attachments` },
    ]);
    expect(file.base64).toHaveBeenCalledTimes(3);
  });

  it("skips invalid names before reading and reports empty files individually", async () => {
    const longName = "a".repeat(ARTIFACT_NAME_MAX_LENGTH + 1);
    choose(longName, "empty.txt", "kept.txt");
    file.base64.mockResolvedValueOnce("");
    const result = await pickDocuments(0, file.size + 1);
    expect(result.attachments.map((item) => item.name)).toEqual(["kept.txt"]);
    expect(result.skipped).toEqual([
      { name: longName, reason: "invalid name" },
      { name: "empty.txt", reason: "empty file" },
    ]);
    expect(file.base64).toHaveBeenCalledTimes(2);
  });

  it("leaves cancellation empty without opening or reading a file", async () => {
    vi.mocked(DocumentPicker.getDocumentAsync).mockResolvedValueOnce({
      canceled: true,
      assets: null,
    });
    expect(await pickDocuments()).toEqual({ attachments: [], skipped: [] });
    expect(file.base64).not.toHaveBeenCalled();
  });

  it("reads a file above 10 MiB when the server allows it", async () => {
    const result = await pickDocuments(
      0,
      attachmentMaxBytes({ maxUploadSizeBytes: 12 * 1024 * 1024 }),
    );
    expect(result.attachments).toHaveLength(1);
    expect(file.base64).toHaveBeenCalledOnce();
  });

  it("skips the read when the file exceeds the server limit or older-server default", async () => {
    for (const config of [{ maxUploadSizeBytes: 2 * 1024 * 1024 }, {}]) {
      const result = await pickDocuments(0, attachmentMaxBytes(config));
      expect(result.attachments).toHaveLength(0);
      expect(result.skipped[0]?.reason).toBe(
        config.maxUploadSizeBytes ? "over 2 MiB" : "over 10 MiB",
      );
    }
    expect(file.base64).not.toHaveBeenCalled();
  });
});
