import { describe, expect, it } from "vitest";
import {
  OFFLINE_CLOUD_NOTICE,
  offlineEngineFallbackNotice,
} from "../../../../packages/adapters/src/offline-cloud-workspace";
import { pcAwayBackupNotice } from "../../../../packages/adapters/src/pc-away";
import { parseSystemNotice } from "./system-notices";

describe("server chat notes", () => {
  it("recognises the offline-PC notes exactly as the server writes them", () => {
    expect(parseSystemNotice(OFFLINE_CLOUD_NOTICE)).toEqual({ kind: "offline-cloud" });
    expect(parseSystemNotice(offlineEngineFallbackNotice("claude"))).toEqual({ kind: "offline-engine", engine: "Claude Code" });
    expect(parseSystemNotice(offlineEngineFallbackNotice("acp"))).toEqual({ kind: "offline-engine", engine: "the PC's agent" });
  });

  it("recognises the backup note of a native turn whose PC is away", () => {
    expect(parseSystemNotice(pcAwayBackupNotice("codex", "MAC"))).toEqual({ kind: "pc-away-backup", pc: "MAC", engine: "Codex" });
    expect(parseSystemNotice(pcAwayBackupNotice("acp", undefined)))
      .toEqual({ kind: "pc-away-backup", pc: "This PC", engine: "the PC's agent" });
    // A note naming two different PCs is not ours.
    expect(parseSystemNotice(pcAwayBackupNotice("codex", "MAC").replace("waits for MAC", "waits for HP"))).toBeNull();
  });

  it("leaves other notes alone", () => {
    expect(parseSystemNotice("Context was reset.")).toBeNull();
  });
});
