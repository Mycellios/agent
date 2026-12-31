import assert from "node:assert/strict";
import {
  planDocumentEdit,
  replacement,
  result,
  type SimulatedPcChat,
} from "./simulated-pc-chat.js";

type Pending = {
  id: string;
  proposal: string;
  version: number;
  since: number;
  plan: ReturnType<typeof planDocumentEdit>;
  phase: "consent" | "working" | "approval";
  card?: string;
  answered?: boolean;
};
const example = `Cambia el documento de ejemplo por «${replacement}».`;
const accessMs = 120_000;
const updated = "Documento de ejemplo actualizado en el PC simulado.";
const unchanged = "No se aplicó el cambio.";
const saved = "Propuesta guardada. Al volver se pedirá permiso otra vez.";

export class InvalidDemoAction extends Error {}

// There is exactly one synthetic account, Mico and main thread. All browser input
// goes through the same chat methods as the CLI, never a general RPC proxy.
export function createExercise({ pc, db, scope, rpc, steps, model }: SimulatedPcChat) {
  const { botId, spaceId } = scope;
  const sent = new Map<string, { text: string; response: { runId: string } }>();
  let current: Pending | undefined;
  let revision = 0;
  let notice: string | { device: string } = "";
  let resumePrompt: string | undefined;
  let previousRef: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue = Promise.resolve();
  function serialized<T>(work: () => Promise<T>): Promise<T> {
    const result = queue.then(work);
    queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  function end(message: typeof notice) {
    clearTimeout(timer);
    if (pc.status().state === "active") pc.stop();
    current?.plan.release();
    current = undefined;
    notice = message;
    revision++;
  }

  async function retain(turn: Pending) {
    // The canonical message survives cancellation. Only its text can be brought
    // back to the composer, never the previous grant, approval or window reference.
    const row = await db.run.findFirstOrThrow({
      where: { ...scope, id: turn.id, trigger: "user" },
      select: { task: { select: { prompt: true } } },
    });
    assert.ok(row.task.prompt.includes(turn.proposal));
    resumePrompt = row.task.prompt;
  }

  async function stop(reason: "stop" | "disconnect" | "revoke" | "expired") {
    const turn = current;
    if (reason === "disconnect") pc.disconnect();
    else if (reason === "revoke") pc.revoke();
    else if (reason === "stop" || pc.status().state !== "expired") pc.stop();
    if (turn) {
      // Invalidate at the device before waiting for chat cancellation.
      await rpc("threads/stop", { botId });
      turn.plan.release();
      steps.length = model.requests.length;
      if (reason === "disconnect" && pc.readDocument().version === turn.version) await retain(turn);
    }
    end(
      reason === "disconnect" && resumePrompt
        ? saved
        : reason === "expired"
          ? "Tiempo agotado. Se necesita un permiso nuevo."
          : turn
            ? "Turno detenido."
            : "",
    );
  }

  function timerFor(turn: Pending, delay: number) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      void serialized(async () => {
        if (current !== turn) return;
        await sync();
        if (current === turn && turn.phase === "consent") await stop("expired");
      }).catch(() => end("No se pudo confirmar el cierre. Comprueba el documento."));
    }, delay + 5);
  }

  async function sync() {
    const turn = current;
    if (!turn) return;
    const run = await db.run.findFirstOrThrow({
      where: { ...scope, id: turn.id },
      select: { status: true },
    });
    if (run.status === "failed" || run.status === "cancelled") {
      steps.length = model.requests.length;
      end(
        run.status === "failed"
          ? "La prueba se interrumpió. Comprueba el documento."
          : "Turno detenido.",
      );
      return;
    }
    if (run.status === "completed") {
      model.assertComplete();
      const after = pc.readDocument();
      if (after.version !== turn.version) {
        assert.equal(after.version, turn.version + 1);
        assert.equal(after.text, turn.proposal);
        end({ device: "Cambio confirmado en el PC." });
      } else end(resumePrompt ? saved : { device: "El documento no cambió." });
      return;
    }
    if (pc.status().state === "expired" && turn.phase !== "consent") return stop("expired");
    if (run.status !== "waiting_input" || turn.card || turn.answered) return;
    const effect = await db.externalEffect.findFirstOrThrow({
      where: { runId: turn.id, spaceId, kind: "pc_act", status: "intended" },
    });
    assert.deepEqual(effect.request, {
      ref: turn.plan.ref,
      action: "set_value",
      text: turn.proposal,
    });
    const card = await db.message.findFirstOrThrow({
      where: { runId: turn.id, threadId: scope.threadId, role: "bot" },
      orderBy: { seq: "desc" },
    });
    assert.ok(
      Array.isArray(card.blocks) &&
        card.blocks.some(
          (block) =>
            block &&
            typeof block === "object" &&
            !Array.isArray(block) &&
            block.kind === "ask" &&
            block.approvalEffectId === effect.id &&
            block.detail === turn.proposal,
        ),
    );
    previousRef = turn.plan.ref;
    turn.card = card.id;
    turn.phase = "approval";
    notice = { device: "Revisa el cambio en el chat." };
    revision++;
  }

  function refuse(turn: Pending) {
    turn.phase = "working";
    steps.push({
      expect(request) {
        const answer = result(request, turn.plan.list);
        assert.equal(answer.simulated, true);
        assert.equal(answer.ok, false);
        assert.equal(answer.data, undefined);
      },
      response: {
        type: "text",
        text: "La solicitud sigue en el chat. No se ha abierto el documento.",
      },
    });
    turn.plan.release();
  }

  async function send(input: Record<string, unknown>) {
    const { clientNonce, text } = input;
    if (
      typeof clientNonce !== "string" ||
      !clientNonce ||
      clientNonce.length > 128 ||
      typeof text !== "string" ||
      !text.trim() ||
      text.length > 1024
    )
      throw new InvalidDemoAction();
    const prior = sent.get(clientNonce);
    if (prior) {
      if (text !== prior.text) throw new InvalidDemoAction();
      return prior.response;
    }
    if (current) throw new InvalidDemoAction();
    // A literal string between guillemets, or a single line to use as-is. No instructions
    // are interpreted or passed to another provider.
    const proposal = (text.match(/«([^«»]+)»[.\s]*$/u)?.[1] ?? text).trim();
    if (!proposal || proposal.length > 800 || text.includes("\0") || /[\r\n]/u.test(proposal))
      throw new InvalidDemoAction();
    const before = pc.readDocument();
    const plan = planDocumentEdit(steps, proposal, before, previousRef);
    try {
      const response = await rpc<{ runId: string }>("threads/send", { botId, text, clientNonce });
      assert.ok(response.runId);
      sent.set(clientNonce, { text, response });
      const turn: Pending = {
        id: response.runId,
        proposal,
        version: before.version,
        since: revision + 1,
        phase: "consent",
        plan,
      };
      current = turn;
      resumePrompt = undefined;
      revision++;
      if (pc.status().state === "disconnected") {
        await retain(turn);
        refuse(turn);
      } else {
        notice = "";
        timerFor(turn, accessMs);
      }
      return response;
    } catch (error) {
      plan.release();
      steps.length = model.requests.length;
      pc.stop();
      throw error;
    }
  }

  async function answer(input: Record<string, unknown>) {
    const turn = current;
    if (
      turn?.phase !== "approval" ||
      turn.id !== input.runId ||
      input.messageId !== turn.card ||
      (input.answer !== "allow" && input.answer !== "deny") ||
      !pc.canPropose({ ...scope, id: turn.id }, turn.plan.ref)
    )
      throw new InvalidDemoAction();
    const allow = input.answer === "allow";
    steps.push({
      expect(request) {
        const answer = result(request, turn.plan.edit);
        if (!allow) assert.match(JSON.stringify(answer), /denied/i);
        else if (answer.ok) {
          assert.equal(answer.simulated, true);
          assert.equal(answer.confirmed, true);
          assert.equal(answer.data.text, turn.proposal);
        } else assert.equal(answer.simulated, true);
      },
      response(request) {
        const outcome = result(request, turn.plan.edit);
        return { type: "text", text: allow && outcome.confirmed === true ? updated : unchanged };
      },
    });
    turn.phase = "working";
    turn.answered = true;
    revision++;
    notice = "";
    return rpc("threads/answer", {
      botId,
      runId: turn.id,
      messageId: turn.card,
      answer: input.answer,
    });
  }

  async function control(input: Record<string, unknown>, device: boolean) {
    const { action } = input;
    const turn = current;
    // A phase change in the same turn must never defeat Stop. Stale controls
    // cannot stop a later turn, grant permission, reconnect or approve a change.
    const cancelCurrent =
      turn &&
      (action === "stop" || action === "revoke" || action === "disconnect") &&
      typeof input.revision === "number" &&
      Number.isSafeInteger(input.revision) &&
      input.revision >= turn.since &&
      input.revision < revision;
    if ((!cancelCurrent && input.revision !== revision) || (!device && action !== "stop"))
      throw new InvalidDemoAction();
    if (action === "reconnect" && !turn && pc.status().state === "disconnected") {
      pc.reconnect();
      notice = resumePrompt ? { device: "Propuesta guardada. Retómala desde el chat." } : "";
      revision++;
    } else if (action === "disconnect" && pc.status().state !== "disconnected") {
      await stop(action);
    } else if (action === "stop" && turn) {
      await stop(action);
    } else if (action === "revoke" && turn && pc.status().state === "active") {
      await stop(action);
    } else if (turn?.phase === "consent" && (action === "permit" || action === "decline")) {
      if (action === "permit") {
        if (!pc.confirm({ ...scope, id: turn.id }, accessMs)) throw new InvalidDemoAction();
        timerFor(turn, accessMs);
        turn.phase = "working";
        turn.plan.propose();
        turn.plan.release();
      } else {
        pc.revoke();
        refuse(turn);
      }
      revision++;
    } else throw new InvalidDemoAction();
    return { ok: true };
  }
  return {
    state: (device: boolean) =>
      serialized(async () => {
        await sync();
        const { state, deadline } = pc.status();
        return {
          name: "Mico de prueba",
          botId,
          spaceId,
          state,
          deadline,
          notice: typeof notice === "string" ? notice : device ? notice.device : "",
          revision,
          phase: current?.phase ?? "idle",
          prompt: resumePrompt ?? example,
          canResume: Boolean(resumePrompt && !current && state !== "disconnected"),
          firstTurn: sent.size === 0,
          ...(device ? { document: pc.readDocument() } : {}),
        };
      }),
    update: (path: string, input: Record<string, unknown>, device: boolean) =>
      serialized(async () => {
        await sync();
        if (path === "/__pc/control") return control(input, device);
        if (device || input.botId !== botId) throw new InvalidDemoAction();
        if (path === "/rpc/threads/send") return send(input);
        if (path === "/rpc/threads/answer") return answer(input);
        if (["/rpc/threads/head", "/rpc/threads/get", "/rpc/threads/markRead"].includes(path))
          return rpc(path.slice(5), { botId });
        throw new InvalidDemoAction();
      }),
    close: () =>
      serialized(async () => {
        clearTimeout(timer);
        if (current) await stop("stop");
        model.assertComplete();
      }),
  };
}
