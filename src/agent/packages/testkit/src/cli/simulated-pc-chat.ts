// Exercise the normal chat and approval RPCs. The model only sees tool results. Device
// decisions stay with the caller, even when the synthetic account normally skips approvals.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  ComposioConnector,
  FakeComposioClient,
  FakeSandboxProvider,
  SimulatedPc,
} from "@mycellios/adapters";
import { asSystem, describeRowSecurity, type PrismaClient } from "@mycellios/db";
import { createApp } from "../../../../apps/api/src/app.js";
import { discardBotIntroRun } from "../discard-bot-intro.js";
import { sessionCookieHeader } from "../index.js";
import type { ModelEmulatorRequest, ModelEmulatorStep } from "../model-emulator.js";
import { startModelEmulator } from "../model-emulator.js";

export const replacement = "Reunión de equipo · viernes a las 10:30";
const scenarios = [
  "sin permiso",
  "ausente",
  "denegar",
  "stop",
  "detener en el PC",
  "revocar",
  "caducado",
  "desconectar",
  "reconectar",
  "retomar",
] as const;
type Scenario = (typeof scenarios)[number] | "aplicar";

export function result(request: ModelEmulatorRequest, id: string) {
  const message = request.messages.findLast((m) => m.role === "tool");
  assert.equal(message?.tool_call_id, id);
  return JSON.parse(String(message?.content));
}

/** One deterministic Pi turn shared by the console and the disposable web fixture. */
export function planDocumentEdit(
  steps: ModelEmulatorStep[],
  proposal: string,
  before: ReturnType<SimulatedPc["readDocument"]>,
  previousRef?: string,
) {
  const id = (step: string) => `pc-${steps.length}-${step}`;
  const list = id("windows"),
    snapshot = id("snapshot"),
    edit = id("edit");
  let ref: string | undefined;
  let release!: () => void;
  const deviceReady = new Promise<void>((resolve) => {
    release = resolve;
  });
  steps.push({
    async expect(request) {
      // Pi can also maintain its own plan. Only these three tools may reach the executor.
      assert.deepEqual(
        request.tools
          ?.map((t) => t.function.name)
          .filter((name) => name !== "update_work_plan")
          .sort(),
        ["pc_act", "pc_snapshot", "pc_windows"],
      );
      assert.ok(JSON.stringify(request.messages).includes(JSON.stringify(proposal).slice(1, -1)));
      await deviceReady;
    },
    response: { type: "tool", id: list, name: "pc_windows", arguments: {} },
  });
  return {
    list,
    edit,
    release,
    get ref() {
      return ref;
    },
    propose() {
      steps.push(
        {
          expect(request) {
            const windows = result(request, list);
            assert.equal(windows.simulated, true);
            assert.equal(windows.data.windows.length, 1);
          },
          response: (request) => ({
            type: "tool",
            id: snapshot,
            name: "pc_snapshot",
            arguments: { window_id: result(request, list).data.windows[0].windowId },
          }),
        },
        {
          expect(request) {
            const view = result(request, snapshot);
            assert.equal(view.simulated, true);
            assert.equal(view.data.text, before.text);
            assert.equal(view.data.version, before.version);
            ref = view.data.ref;
            assert.ok(ref);
            assert.notEqual(ref, previousRef);
          },
          response: () => ({
            type: "tool",
            id: edit,
            name: "pc_act",
            arguments: { action: "set_value", ref, text: proposal },
          }),
        },
      );
    },
  };
}

export type SimulatedPcChat = {
  db: Pick<PrismaClient, "run" | "message" | "externalEffect">;
  scope: { userId: string; spaceId: string; botId: string; threadId: string };
  pc: SimulatedPc;
  model: Awaited<ReturnType<typeof startModelEmulator>>;
  steps: ModelEmulatorStep[];
  rpc<T>(route: string, input: unknown): Promise<T>;
};

export async function runSimulatedPcChat(
  databaseUrl: string,
  controls: {
    cloudApps?: boolean;
    web?: { serve: (session: SimulatedPcChat) => Promise<void> };
    report?: (message: string) => void;
    question?: (message: string, deadline: number) => Promise<string>;
  } = {},
) {
  assert.equal(process.env.NODE_ENV, "test");
  assert.equal(process.env.MYCELLIOS_ISOLATED_DATABASE, "1");
  const target = new URL(databaseUrl);
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.username, "fixture_app");
  assert.equal(target.search, "");
  const { report = () => {}, question } = controls;
  // Only in-process app requests use the testkit origin, including discardBotIntroRun.
  const origin = "http://127.0.0.1:5173";
  const steps: ModelEmulatorStep[] = [];
  // Use the emulator's loopback-only fixture identifier for Pi's main and auxiliary calls.
  const apiKey = "local";
  const sandbox = new FakeSandboxProvider();
  let provisionAttempts = 0;
  sandbox.provision = async () => {
    provisionAttempts++;
    throw new Error("The simulated PC cannot be replaced with a cloud workspace");
  };
  const model = await startModelEmulator({ steps, apiKey });
  const dataDir = await mkdtemp(join(tmpdir(), "mycellios-sim-chat-"));
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  try {
    const handles = await createApp({
      databaseUrl,
      realtimeDatabaseUrl: databaseUrl,
      authUrl: origin,
      webOrigin: origin,
      sandbox,
      sandboxProvider: "fake",
      agentRuntime: "pi",
      wakeupDriver: "memory",
      // The isolated app uses the testkit's loopback-only model endpoint.
      signupsEnabled: "true",
      dataDir,
      mcpAllowPrivateEndpoint: model.model.allowPrivateEndpoint,
      composio: new ComposioConnector({ client: new FakeComposioClient() }),
    });
    app = handles;
    const db = asSystem(handles.prisma);
    assert.equal((await describeRowSecurity(db)).enforced, true);
    const headers = { "content-type": "application/json", origin };
    const signup = await handles.app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers,
      body: JSON.stringify({
        email: `pc-${randomUUID()}@mycellios.test`,
        password: randomUUID(),
        name: "Prueba local",
      }),
    });
    assert.ok(signup.ok, `signup: ${signup.status}`);
    const cookie = sessionCookieHeader(signup);
    async function rpc<T>(route: string, input: unknown): Promise<T> {
      const response = await handles.app.request(`/rpc/${route}`, {
        method: "POST",
        headers: { ...headers, cookie },
        body: JSON.stringify({ json: input }),
      });
      const body = (await response.json()) as { json: T; error?: { message?: string } };
      assert.ok(response.ok && !body.error, `${route}: ${body.error?.message ?? response.status}`);
      return body.json;
    }
    const modelId = model.model.id;
    await rpc("models/connect", {
      provider: model.model.provider,
      modelId,
      baseUrl: model.baseUrl,
      apiKey,
      contextWindow: 160_000,
      maxTokens: 4096,
    });
    const { id: botId } = await rpc<{ id: string }>("bots/create", {
      name: "Mico de prueba",
      title: "",
      description: "",
      instructions: "Usa únicamente el PC simulado.",
      notifyOnFinish: false,
    });
    await discardBotIntroRun(handles, cookie, botId);
    await rpc("bots/update", { botId, modelProvider: model.model.provider, modelId });
    // The script supplies the final answer. Do not ask this emulator to independently review it.
    const { userId, spaceId } = await db.bot.update({
      where: { id: botId },
      data: { autoContinue: false },
    });
    const { id: threadId } = await db.thread.findUniqueOrThrow({ where: { botId } });
    const scope = { userId, spaceId, botId, threadId };
    if (controls.cloudApps) {
      const { exerciseCloudChat } = await import("./cloud-app-chat.js");
      await exerciseCloudChat({
        db, scope, rpc, model, steps, report,
        desktop: (action, input, extra) => Promise.resolve(handles.app.request(`/api/desktop-relay/${action}`, {
          method: "POST",
          headers: { "content-type": "application/json", cookie, "x-mycellios-desktop": "1", ...extra },
          body: JSON.stringify(input),
        })),
      });
      assert.equal(provisionAttempts, 0);
      assert.equal(sandbox.boxes.size, 0);
      return;
    }
    let elapsed = 0;
    const pc = new SimulatedPc(scope, () => Date.now() + elapsed);
    sandbox.simulatedPc = pc;
    if (controls.web) {
      await controls.web.serve({ db, scope, pc, model, steps, rpc });
      assert.equal(provisionAttempts, 0);
      assert.equal(sandbox.boxes.size, 0);
      return;
    }
    await db.userActionAutoReviewPreference.upsert({
      where: { userId },
      create: { userId, skipApprovals: true },
      update: { skipApprovals: true },
    });
    const waitFor = async (id: string, expected: string) => {
      const limit = Date.now() + 20_000;
      for (;;) {
        const run = await db.run.findUniqueOrThrow({
          where: { id },
          select: { status: true, error: true },
        });
        if (run.status === expected) return;
        if (Date.now() > limit || ["failed", "completed", "cancelled"].includes(run.status)) {
          model.assertComplete();
          throw new Error(`Expected ${expected}, got ${run.status}: ${run.error ?? ""}`);
        }
        await delay(50);
      }
    };

    report(`PC simulado · Texto original «${pc.readDocument().text}»`);
    let interrupted: { id: string; runId: string } | undefined;
    // The last automatic turn and an optional second interactive turn recover only the
    // saved text. Neither the previous approval nor its window reference is reusable.
    for (const scenario of question ? (["aplicar", "retomar"] as const) : scenarios) {
      let proposal = replacement;
      let previousRef: string | undefined;
      if (scenario === "retomar") {
        if (
          question &&
          (!interrupted ||
            (await question(
              "Chat · Propuesta conservada. Escribe retomar para volver a solicitar acceso o pulsa Intro para terminar. ",
              Date.now() + 120_000,
            )) !== "retomar")
        )
          break;
        assert.ok(interrupted);
        const saved = await db.externalEffect.findFirstOrThrow({
          where: { ...interrupted, kind: "pc_act", spaceId, run: { threadId, userId, botId } },
        });
        const draft = saved.request;
        assert.ok(
          draft &&
            typeof draft === "object" &&
            !Array.isArray(draft) &&
            draft.action === "set_value" &&
            typeof draft.text === "string" &&
            typeof draft.ref === "string",
        );
        proposal = draft.text;
        previousRef = draft.ref;
        assert.equal(proposal, replacement);
        report(
          "Chat · Propuesta recuperada tras la desconexión. Se necesita una autorización nueva.",
        );
      }
      const prompt = `En el documento de ejemplo del PC simulado, sustituye el texto por «${proposal}».`;
      if (scenario === "retomar" || scenario === "sin permiso" || question)
        report(`Chat · ${prompt}`);
      if (pc.status().state === "disconnected") pc.reconnect();
      const before = pc.readDocument();
      const planned = planDocumentEdit(steps, proposal, before, previousRef);
      const { list, release } = planned;
      const { runId } = await rpc<{ runId: string }>("threads/send", { botId, text: prompt });
      assert.ok(runId);
      const turn = { ...scope, id: runId };
      const permit = question
        ? (await question(
            "PC simulado · ¿Permitir a este Mico leer el documento durante 2 minutos y proponer un cambio? Escribe permitir o pulsa Intro para cancelar. ",
            Date.now() + 120_000,
          )) === "permitir"
        : scenario !== "sin permiso" && scenario !== "ausente";
      if (!permit) {
        if (scenario === "ausente") pc.disconnect();
        else pc.revoke();
        steps.push({
          expect(request) {
            const answer = result(request, list);
            assert.equal(answer.ok, false);
            assert.equal(answer.code, pc.status().state);
            assert.equal(answer.data, undefined);
          },
          response: {
            type: "text",
            text: "La solicitud sigue en el chat. No se ha abierto el documento.",
          },
        });
        release();
        await waitFor(runId, "completed");
        model.assertComplete();
        const saved = await db.run.findUniqueOrThrow({
          where: { id: runId },
          include: { task: true },
        });
        assert.equal(saved.task?.prompt, prompt);
        assert.deepEqual(pc.readDocument(), before);
        assert.equal(sandbox.boxes.size, 0);
        report(
          `PC simulado · ${scenario === "ausente" ? "sin conexión" : "acceso denegado"} · solicitud conservada, sin leer el documento`,
        );
        continue;
      }
      assert.equal(pc.confirm(turn, 120_000), true);
      const { deadline, state } = pc.status();
      assert.ok(deadline && state === "active");
      report(
        `PC simulado · Acceso activo hasta ${new Date(deadline - elapsed).toISOString().slice(11, 19)} UTC · Stop disponible`,
      );
      planned.propose();
      const { edit } = planned;
      release();
      await waitFor(runId, "waiting_input");
      model.assertComplete();
      const effect = await db.externalEffect.findFirstOrThrow({ where: { runId, kind: "pc_act" } });
      assert.equal(effect.status, "intended");
      assert.deepEqual(effect.request, { action: "set_value", ref: planned.ref, text: proposal });
      const card = await db.message.findFirstOrThrow({
        where: { runId, role: "bot" },
        orderBy: { seq: "desc" },
      });
      assert.ok(
        Array.isArray(card.blocks) &&
          card.blocks.some(
            (block) =>
              block &&
              typeof block === "object" &&
              "kind" in block &&
              block.kind === "ask" &&
              block.approvalEffectId === effect.id &&
              block.detail === proposal &&
              Array.isArray(block.actions) &&
              block.actions
                .map((action) =>
                  typeof action === "object" && action && "id" in action ? action.id : null,
                )
                .join() === "allow,deny",
          ),
      );
      assert.deepEqual(pc.readDocument(), before);
      const choice = question
        ? await question(
            `Chat · Cambio pendiente «${proposal}». Escribe aplicar, denegar, stop, revocar o desconectar. `,
            deadline,
          )
        : scenario;
      let action: Scenario = question
        ? ((["aplicar", "denegar", "stop", "revocar", "desconectar", "caducado"] as const).find(
            (option) => option === choice,
          ) ?? "denegar")
        : scenario === "retomar"
          ? "aplicar"
          : scenario;
      if (action === "stop") {
        pc.stop();
        await rpc("threads/stop", { botId });
        await waitFor(runId, "cancelled");
      } else {
        if (action === "detener en el PC") pc.stop();
        if (action === "revocar") pc.revoke();
        if (action === "caducado" && !question) {
          elapsed += 120_000;
          assert.equal(pc.status().state, "expired");
        }
        if (action === "desconectar" || action === "reconectar") pc.disconnect();
        if (action === "reconectar") {
          pc.reconnect();
          assert.equal(pc.status().state, "pending");
          assert.ok(pc.confirm(turn));
        }
        // The automatic test deliberately delivers a late approval after invalidation.
        // In interactive mode, only an explicit "aplicar" can approve the edit.
        const allow = question ? action === "aplicar" : action !== "denegar";
        const reply = () =>
          action === "aplicar"
            ? "Documento de ejemplo actualizado en el PC simulado."
            : "No se aplicó el cambio.";
        steps.push({
          expect(request) {
            const answer = result(request, edit);
            // Consent can expire between pressing Enter and the executor receiving the answer.
            if (question && allow && answer.ok === false && answer.code === "expired")
              action = "caducado";
            if (!allow) assert.match(JSON.stringify(answer), /denied/i);
            else if (action === "aplicar") {
              assert.equal(answer.simulated, true);
              assert.equal(answer.confirmed, true);
              assert.equal(answer.data.text, proposal);
            } else {
              assert.equal(answer.ok, false);
              assert.equal(answer.simulated, true);
              assert.equal(answer.code, action === "reconectar" ? "stale_ref" : pc.status().state);
            }
          },
          response: () => ({ type: "text", text: reply() }),
        });
        await rpc("threads/answer", {
          botId,
          runId,
          messageId: card.id,
          answer: allow ? "allow" : "deny",
        });
        await waitFor(runId, "completed");
        const thread = await rpc<{ messages: unknown[] }>("threads/get", { botId });
        assert.ok(JSON.stringify(thread.messages.at(-1)).includes(reply()));
        const saved = await db.externalEffect.findUniqueOrThrow({ where: { id: effect.id } });
        assert.deepEqual(saved.request, effect.request);
        assert.equal(saved.status, allow ? "completed" : "denied");
        if (allow) {
          const outcome = saved.result;
          assert.ok(outcome && typeof outcome === "object" && !Array.isArray(outcome));
          assert.equal(outcome.simulated, true);
          assert.equal(outcome.ok, action === "aplicar");
        }
        if (action === "desconectar") interrupted = { id: effect.id, runId };
      }
      model.assertComplete();
      const after = pc.readDocument();
      assert.deepEqual(
        after,
        action === "aplicar" ? { text: proposal, version: before.version + 1 } : before,
      );
      assert.equal(sandbox.boxes.size, 0, "No server computer can substitute for this PC");
      pc.stop();
      assert.notEqual(pc.status().state, "active");
      report(
        `PC simulado · ${action} · ${action === "aplicar" ? "cambio verificado" : "sin cambios"} · versión ${after.version} · ${after.text}`,
      );
    }
    assert.equal(provisionAttempts, 0);
  } finally {
    sandbox.simulatedPc?.stop();
    try {
      await app?.stop();
    } finally {
      await model.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  }
}
