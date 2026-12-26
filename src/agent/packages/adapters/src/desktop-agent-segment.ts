import { createHash } from "node:crypto";
import type { AgentRunRequest } from "@mycellios/adapter-kit";

/** A saved server checkpoint starts one continuation, never a fresh run replay. */
export function desktopAgentSegmentId(request: Pick<AgentRunRequest, "turnCheckpoint" | "resumeFromCheckpoint" | "nativeSignInBackup">): string | undefined {
  const checkpoint = request.turnCheckpoint ? ["turn", request.turnCheckpoint]
    : request.resumeFromCheckpoint ? ["takeover", request.resumeFromCheckpoint]
    : request.nativeSignInBackup === "after-pc-quota" ? ["after-pc-quota"]
    : request.nativeSignInBackup ? ["native-sign-in-backup"] : undefined;
  return checkpoint ? createHash("sha256").update(JSON.stringify(checkpoint)).digest("hex") : undefined;
}
