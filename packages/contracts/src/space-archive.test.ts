import { describe, expect, it } from "vitest";
import {
  isSpaceArchiveHeader,
  SPACE_ARCHIVE_FORMAT,
  SPACE_ARCHIVE_LIMITS,
  SPACE_ARCHIVE_NOT_EXPORTED,
  SpaceArchiveSchema,
} from "./space-archive.js";

const empty = {
  format: SPACE_ARCHIVE_FORMAT,
  version: 1,
  exportedAt: "2026-11-28T10:00:00.000Z",
  space: { id: "space-1", name: "Work" },
  complete: true,
  omitted: {
    micos: 0,
    skills: 0,
    routines: 0,
    workflows: 0,
    memoryNotes: 0,
    conversations: 0,
    messages: 0,
    attachments: 0,
    attachmentBytes: 0,
    timedOut: false,
  },
  redactedCredentials: 0,
  notExported: [...SPACE_ARCHIVE_NOT_EXPORTED],
  micos: [],
  skills: [],
  routines: [],
  workflows: [],
  memory: [],
  groups: [],
  conversations: [],
  attachments: [],
};

describe("SpaceArchiveSchema", () => {
  it("accepts an empty version 1 archive", () => {
    expect(SpaceArchiveSchema.parse(empty)).toEqual(empty);
  });

  it("rejects other versions and unknown top-level fields", () => {
    expect(SpaceArchiveSchema.safeParse({ ...empty, version: 2 }).success).toBe(false);
    expect(SpaceArchiveSchema.safeParse({ ...empty, secrets: [] }).success).toBe(false);
  });

  it("lists credentials, channels and computers as never exported", () => {
    expect(SPACE_ARCHIVE_NOT_EXPORTED).toEqual(
      expect.arrayContaining([
        "model_and_voice_connections",
        "messaging_channels",
        "webhook_and_script_secrets",
        "push_subscriptions",
      ]),
    );
  });

  it("keeps embedded attachments within the total budget", () => {
    expect(SPACE_ARCHIVE_LIMITS.attachmentFileBytes).toBeLessThanOrEqual(
      SPACE_ARCHIVE_LIMITS.attachmentBytes,
    );
  });

  it("recognises the header without parsing the rest", () => {
    expect(isSpaceArchiveHeader({ format: SPACE_ARCHIVE_FORMAT })).toBe(true);
    expect(isSpaceArchiveHeader({ format: "other" })).toBe(false);
    expect(isSpaceArchiveHeader(null)).toBe(false);
  });
});
