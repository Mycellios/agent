import { randomUUID } from "node:crypto";
import type { ConnectorTool } from "@mycellios/adapter-kit";
import type { AppControlRequest, AppControlResult } from "./app-control.js";
import { APP_CONTROL_MAX_TEXT_BYTES, appControlRequest } from "./app-control.js";

export type SimulatedPcScope = { userId: string; spaceId: string; botId: string; threadId: string };
type SimulatedPcTurn = SimulatedPcScope & { id: string };
type State = "pending" | "active" | "stopped" | "revoked" | "expired" | "disconnected";
const windowId = "w-1";

/** Offline fixture. Only the test harness owns device controls and direct readback. */
export class SimulatedPc {
  private readonly scope: SimulatedPcScope;
  private state: State = "pending";
  private deadline: number | null = null;
  private generation = 0;
  private runId?: string;
  private snapshot?: { ref: string; generation: number; version: number };
  private document = { text: "Reunión de equipo · jueves a las 09:00", version: 1 };

  constructor(
    scope: SimulatedPcScope,
    private readonly now: () => number = Date.now,
  ) {
    this.scope = { ...scope };
  }

  // Narrow the built-ins already permitted for this Mico. Never expose shortcuts,
  // unrelated windows or other actions supported by a real desktop.
  tools(builtins: readonly ConnectorTool[], maxText: number): ConnectorTool[] {
    const tools: ConnectorTool[] = [];
    for (const tool of builtins) {
      const inputSchema = { type: "object", additionalProperties: false };
      if (tool.name === "pc_windows")
        tools.push({
          ...tool,
          description: "List the one example document on the simulated PC.",
          inputSchema: { ...inputSchema, properties: {} },
        });
      if (tool.name === "pc_snapshot")
        tools.push({
          ...tool,
          description: "Read the simulated document using window_id from pc_windows.",
          inputSchema: {
            ...inputSchema,
            properties: { window_id: { type: "string" } },
            required: ["window_id"],
          },
        });
      if (tool.name === "pc_act")
        tools.push({
          ...tool,
          description:
            "Propose replacing the simulated document using its latest ref. Only a confirmed result means the text changed.",
          inputSchema: {
            ...inputSchema,
            properties: {
              action: { type: "string", enum: ["set_value"] },
              ref: { type: "string" },
              text: { type: "string", minLength: 1, maxLength: maxText },
            },
            required: ["action", "ref", "text"],
          },
        });
    }
    return tools;
  }

  matches(scope: SimulatedPcScope) {
    return (
      this.scope.userId === scope.userId &&
      this.scope.spaceId === scope.spaceId &&
      this.scope.botId === scope.botId &&
      this.scope.threadId === scope.threadId
    );
  }

  private transition(state: State, deadline: number | null = null) {
    this.snapshot = undefined;
    this.runId = undefined;
    this.generation++;
    this.state = state;
    this.deadline = deadline;
  }

  confirm(scope: SimulatedPcTurn, ttlMs = 300_000) {
    if (
      !scope.id ||
      !this.matches(scope) ||
      this.state === "disconnected" ||
      !Number.isSafeInteger(ttlMs) ||
      ttlMs <= 0 ||
      ttlMs > 300_000
    )
      return false;
    this.transition("active", this.now() + ttlMs);
    this.runId = scope.id;
    return true;
  }

  status() {
    if (this.deadline !== null && this.now() >= this.deadline) this.transition("expired");
    return {
      simulated: true,
      state: this.state,
      deadline: this.deadline,
      generation: this.generation,
    };
  }

  stop() {
    if (this.state !== "disconnected") this.transition("stopped");
  }
  revoke() {
    if (this.state !== "disconnected") this.transition("revoked");
  }
  disconnect() {
    this.transition("disconnected");
  }
  reconnect() {
    if (this.state === "disconnected") this.transition("pending");
  }
  readDocument() {
    return { ...this.document };
  }

  canPropose(scope: SimulatedPcTurn, ref: unknown) {
    return (
      this.status().state === "active" &&
      this.matches(scope) &&
      this.runId === scope.id &&
      this.snapshot !== undefined &&
      this.snapshot.ref === ref &&
      this.snapshot.generation === this.generation &&
      this.snapshot.version === this.document.version
    );
  }

  execute(
    scope: SimulatedPcTurn,
    input: AppControlRequest,
    signal: AbortSignal,
  ): AppControlResult & { simulated: true } {
    const fail = (code: string) =>
      ({ simulated: true, ok: false, code, error: `Simulated PC: ${code}` }) as const;
    if (!this.matches(scope)) return fail("wrong_scope");
    const request = appControlRequest.safeParse(input);
    if (!request.success) return fail("invalid_request");
    const status = this.status();
    if (signal.aborted) return fail("aborted");
    if (status.state !== "active") return fail(status.state);
    if (scope.id !== this.runId) return fail("wrong_turn");
    const op = request.data;
    if (op.op === "windows" && op.app === undefined)
      return {
        simulated: true,
        ok: true,
        data: { ...status, windows: [{ windowId, title: "Reunión de equipo.txt" }] },
      };
    if (op.op === "snapshot" && op.windowId === windowId && op.root === undefined && !op.skeleton) {
      const ref = `@${randomUUID().replaceAll("-", "")}:e1`;
      this.snapshot = { ref, generation: this.generation, version: this.document.version };
      return {
        simulated: true,
        ok: true,
        data: { ...status, windowId, ref, ...this.readDocument() },
      };
    }
    if (
      op.op !== "act" ||
      op.action !== "set_value" ||
      !op.text ||
      Buffer.byteLength(op.text, "utf8") > APP_CONTROL_MAX_TEXT_BYTES
    )
      return fail("unsupported");
    if (!this.canPropose(scope, op.ref)) return fail("stale_ref");
    this.snapshot = undefined;
    this.document = { text: op.text, version: this.document.version + 1 };
    const data = this.readDocument();
    return {
      simulated: true,
      ok: true,
      data: { ...status, windowId, ...data },
      confirmed: data.text === op.text,
    };
  }
}
