import type { TransferPayload } from "@mycellios/contracts";
import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  newBundleId,
  openTransfer,
  payloadDigest,
  readTransferHeader,
  sealTransfer,
  TransferFileError,
} from "./codec.js";

const passphrase = "correct horse battery staple";

function payload(overrides: Partial<TransferPayload> = {}): TransferPayload {
  return {
    format: "mycellios.transfer",
    version: 1,
    bundleId: newBundleId(),
    scope: "mico",
    source: {
      server: "https://example.test",
      spaceName: "Home",
      exportedAt: "2026-11-28T10:00:00.000Z",
    },
    micos: [
      {
        ref: "bot-1",
        settings: {
          name: "Helper",
          title: "",
          description: "",
          instructions: "Be brief.",
          color: null,
          notifyOnFinish: true,
          modelProvider: null,
          modelId: null,
          thinkingLevel: null,
          disabledBuiltinTools: [],
          autoSpeak: false,
          busyMessageMode: null,
          micoPreferences: {},
        },
        conversations: [
          {
            ref: "thread-1",
            kind: "main",
            title: null,
            archived: false,
            messages: [
              {
                ref: "m1",
                role: "user",
                text: "Hola",
                attachments: [],
                replyToRef: null,
                createdAt: "2026-11-01T00:00:00.000Z",
              },
            ],
          },
        ],
        memory: [{ path: "MEMORY.md", content: "# Notes", inclusion: "essential" }],
        pinnedSkillRefs: [],
        artifacts: [],
        secrets: [],
      },
    ],
    spaceMemory: [],
    skills: [],
    ...overrides,
  };
}

// The lowest allowed cost keeps the suite fast; real exports use 2^15.
const fast = { logN: 14 };

describe("transfer envelope", () => {
  it("round-trips a payload and reports a stable digest", async () => {
    const original = payload();
    const text = await sealTransfer(original, passphrase, fast);
    const opened = await openTransfer(text, passphrase);
    expect(opened.payload).toEqual(original);
    expect(opened.digest).toBe(payloadDigest(original));
    expect(opened.digest).toMatch(/^[a-f0-9]{64}$/);
  });

  it("keeps content out of the readable header", async () => {
    const text = await sealTransfer(payload(), passphrase, fast);
    expect(text).not.toContain("Helper");
    expect(text).not.toContain("Be brief");
    const header = readTransferHeader(text);
    expect(header.scope).toBe("mico");
    expect(Object.keys(header)).not.toContain("ciphertext");
  });

  it("refuses a wrong passphrase", async () => {
    const text = await sealTransfer(payload(), passphrase, fast);
    await expect(openTransfer(text, "another passphrase!")).rejects.toMatchObject({
      reason: "wrong_passphrase",
    });
  });

  it("refuses a file whose authenticated header was changed", async () => {
    const text = await sealTransfer(payload(), passphrase, fast);
    const changed = JSON.parse(text) as Record<string, unknown>;
    changed.scope = "space";
    await expect(openTransfer(JSON.stringify(changed), passphrase)).rejects.toBeInstanceOf(
      TransferFileError,
    );
    const otherId = JSON.parse(text) as Record<string, unknown>;
    otherId.bundleId = newBundleId();
    await expect(openTransfer(JSON.stringify(otherId), passphrase)).rejects.toMatchObject({
      reason: "wrong_passphrase",
    });
  });

  it("refuses a modified ciphertext", async () => {
    const text = await sealTransfer(payload(), passphrase, fast);
    const parsed = JSON.parse(text) as { ciphertext: string };
    const bytes = Buffer.from(parsed.ciphertext, "base64");
    bytes[0] = bytes[0]! ^ 1;
    parsed.ciphertext = bytes.toString("base64");
    await expect(openTransfer(JSON.stringify(parsed), passphrase)).rejects.toMatchObject({
      reason: "wrong_passphrase",
    });
  });

  it("names a newer format version instead of calling it damaged", () => {
    expect(() =>
      readTransferHeader(JSON.stringify({ format: "mycellios.transfer", version: 2 })),
    ).toThrow(expect.objectContaining({ reason: "unsupported_version" }));
    expect(() => readTransferHeader("not json")).toThrow(
      expect.objectContaining({ reason: "unreadable" }),
    );
  });

  it("bounds the scrypt cost a file may request", async () => {
    const text = await sealTransfer(payload(), passphrase, fast);
    const parsed = JSON.parse(text) as { kdf: { logN: number } };
    parsed.kdf.logN = 24;
    expect(() => readTransferHeader(JSON.stringify(parsed))).toThrow(
      expect.objectContaining({ reason: "unreadable" }),
    );
  });

  it("digests canonically, independent of key order", () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe('{"a":[{"c":3,"d":2}],"b":1}');
    const one = payload();
    const reordered = JSON.parse(JSON.stringify({ skills: one.skills, ...one })) as TransferPayload;
    expect(payloadDigest(reordered)).toBe(payloadDigest(one));
  });
});
