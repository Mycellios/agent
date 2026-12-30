// Local integration journey. The authenticated API, broker, controller, Pi executor,
// approval store and pinned-driver adapter are real. Windows, UI and model are doubles.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { PrismaClient } from "@mycellios/db";
import { createCloudApps } from "../../../../apps/desktop/src/cloud-app-controller.js";
import { AppControlRunner } from "../../../adapters/src/app-control-runner.js";
import { desktopDeviceKey } from "../../../adapters/src/desktop-relay.js";
import { parseCloudAppFrame, type CloudAppState } from "../../../adapters/src/cloud-app-session.js";
import { replacement, result, type SimulatedPcChat } from "./simulated-pc-chat.js";

type Fixture = Omit<SimulatedPcChat, "pc" | "db"> & {
  db: PrismaClient;
  report: (line: string) => void;
  desktop: (action: string, input: unknown, extra?: Record<string, string>) => Promise<Response>;
};
type Status = {
  available: boolean;
  devices: { deviceKey: string; name: string }[];
  session: { runId: string; state: CloudAppState; prompt?: string; expiresAt: number } | null;
};
export async function exerciseCloudChat({
  db,
  scope,
  rpc,
  steps,
  model,
  report,
  desktop,
}: Fixture) {
  assert.equal(process.env.NODE_ENV, "test");
  assert.equal(process.env.MYCELLIOS_ISOLATED_DATABASE, "1");
  const { userId, spaceId, botId, threadId } = scope;
  const target = { botId, threadId };
  const status = () => rpc<Status>("threads/cloudAppStatus", target);
  const { computerId } = await db.bot.findUniqueOrThrow({ where: { id: botId } });
  assert.ok(computerId);
  // This is a descriptor in the throw-away database. Provisioning a workspace will fail the test.
  await db.computer.update({ where: { id: computerId }, data: { kind: "docker" } });
  await db.userActionAutoReviewPreference.upsert({
    where: { userId },
    create: { userId, skipApprovals: true },
    update: { skipApprovals: true },
  });
  const prompt = `En la ventana elegida del Bloc de notas, reemplaza el texto por «${replacement}».`;
  const deviceId = randomUUID(),
    generation = randomUUID(),
    channelId = randomUUID();
  const deviceKey = desktopDeviceKey(deviceId);
  const request = (clientNonce = randomUUID()) => ({
    ...target,
    deviceKey,
    text: prompt,
    clientNonce,
  });
  const send = (input = request()) => rpc<{ runId: string }>("threads/cloudAppSend", input);
  const offered = await status();
  assert.equal(offered.available, true);
  assert.deepEqual(offered.devices, []);
  await assert.rejects(send());
  await assert.rejects(send({ ...request(), threadId: randomUUID() }));
  const session = await desktop("identity", {});
  assert.equal(session.status, 200);
  const identity = await session.json();
  const registration = {
    deviceId,
    generation,
    identity,
    agentExecution: 1,
    platform: "windows",
    deviceName: "PC de ejemplo",
  };
  const account = await desktop("account", registration);
  assert.equal(account.status, 200);
  assert.equal((await account.json()).cloudApps, 1);
  const stream = await desktop(
    "channel",
    { deviceId },
    {
      "x-mycellios-app-channel": channelId,
      "x-mycellios-app-generation": generation,
    },
  );
  assert.equal(stream.status, 200);
  const reader = stream.body!.getReader();
  await reader.read();
  assert.deepEqual((await status()).devices, []);
  const advertise = () => desktop("account", { ...registration, cloudApps: 1, arch: "x64" });
  assert.equal((await advertise()).status, 200);
  assert.deepEqual((await status()).devices, [{ deviceKey, name: registration.deviceName }]);
  await assert.rejects(send({ ...request(), deviceKey: desktopDeviceKey(randomUUID()) }));
  await assert.rejects(rpc("threads/cloudAppSend", { ...request(), trigger: "routine" }));
  report(
    "Selección explícita · rechazados PC ausente, otro dispositivo, otra conversación, rutina y cliente antiguo.",
  );

  let value = "Reunión de equipo · jueves a las 09:00";
  const writes: string[] = [];
  let snapshots = 0,
    consents = 0,
    confirmations = 0,
    indicators = 0;
  let stopLocal: (() => void) | undefined;
  let allow = true,
    allowChange = true;
  const bytes = Buffer.from("fixture-only");
  const driver = new AppControlRunner({
    binary: "unused",
    stateDir: "unused",
    readBinary: async () => bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    exec: async (_file, args, options) => {
      options.signal.throwIfAborted();
      assert.equal(indicators > 0 || args[0] === "list-windows", true);
      let data: unknown;
      if (args[0] === "list-windows")
        data = [
          { id: "w-19", app_name: "Notepad.exe", pid: 21, title: "Borrador", accessible: true },
          { id: "w-23", app_name: "Notepad.exe", pid: 22, title: "Privado", accessible: true },
          {
            id: "w-26",
            app_name: "Notepad.exe",
            pid: 22,
            title: "Oculta",
            accessible: true,
            visible: false,
          },
          {
            id: "w-29",
            app_name: "Notepad.exe",
            pid: 22,
            title: "Minimizada",
            accessible: true,
            minimized: true,
          },
          {
            id: "w-99",
            app_name: "AnotherApp.exe",
            pid: 23,
            title: "Otra aplicación",
            accessible: true,
          },
        ];
      else if (args[0] === "snapshot") {
        assert.equal(args[args.indexOf("--window-id") + 1], "w-19");
        const id = `snap${++snapshots}`;
        data = {
          app: "Notepad.exe",
          window: { id: "w-19", title: "Borrador" },
          complete: true,
          snapshot_id: id,
          tree: {
            role: "window",
            name: "Borrador",
            children: [
              {
                role: "textfield",
                value,
                ref_id: `@${id}:e1`,
                native_id: { kind: "automation_id", value: "RichEditBox" },
                available_actions: ["SetValue"],
              },
            ],
          },
        };
      } else {
        assert.deepEqual(args, ["set-value", `@snap${snapshots}:e1`, "--stdin"]);
        assert.equal(options.stdin, replacement);
        assert.equal(allowChange, true);
        assert.equal(confirmations > writes.length, true);
        value = options.stdin!;
        writes.push(value);
        data = { disposition: { delivery: "delivered_verified" } };
      }
      return JSON.stringify({ ok: true, data });
    },
  });
  const controller = createCloudApps(
    {
      isEnabled: () => true,
      appControl: () => ({ enabled: true, available: true }),
      acquireCloudApps() {
        const stop = new AbortController();
        return {
          signal: stop.signal,
          release: () => stop.abort(),
          windows: () => driver.localWindows(stop.signal),
          snapshot: (windowId) => driver.run({ op: "snapshot", windowId }, stop.signal),
          setValue: (ref, text) =>
            driver.run({ op: "act", action: "set_value", ref, text }, stop.signal),
        };
      },
    },
    {
      async choose(open, windows) {
        consents++;
        assert.equal(open.prompt, prompt);
        assert.equal(open.deviceKey, deviceKey);
        assert.equal(windows.length, 2);
        assert.equal(open.expiresAt > Date.now(), true);
        return allow ? windows[0] : undefined;
      },
      async indicate(_open, window, stop) {
        assert.equal(window.id, "w-19");
        stopLocal = stop;
        indicators++;
        return {
          confirm: async (before, after) => {
            assert.equal(before, value);
            assert.equal(after, replacement);
            confirmations++;
            return allowChange;
          },
          close() {
            indicators--;
            stopLocal = undefined;
          },
        };
      },
    },
  );
  const lifetime = new AbortController();
  let failure: unknown;
  const pump = (async () => {
    const decoder = new TextDecoder();
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      for (const line of decoder.decode(next.value).trim().split("\n")) {
        const frame = JSON.parse(line);
        if (frame.keepalive === 1) continue;
        assert.equal(frame.cloudApps, 1);
        const { route, message } = parseCloudAppFrame(frame);
        assert.equal(message.threadId, threadId);
        assert.equal(message.userId, userId);
        assert.equal(message.spaceId, spaceId);
        const reply = await controller.handle(message, lifetime.signal, (reason) => {
          void desktop("cloud-app-result", { ...route, end: reason }).catch((error) => {
            failure = error;
          });
        });
        if (message.kind !== "close") {
          const ack = await desktop("cloud-app-result", { ...route, reply });
          assert.equal(ack.status, 200);
        }
      }
    }
  })().catch((error) => {
    failure = error;
  });

  async function wait(check: () => Promise<boolean>, label: string) {
    const end = Date.now() + 22_000;
    for (;;) {
      if (failure) throw failure;
      if (await check()) return;
      if (Date.now() >= end) {
        const recent = await db.run.findFirst({
          where: scope,
          orderBy: { createdAt: "desc" },
          select: { status: true, error: true },
        });
        const state = (await status()).session?.state;
        report(`Diagnóstico de la prueba · ${label} / ${state} / ${recent?.status}`);
        model.assertComplete();
        throw new Error(`${label}: ${state} / ${recent?.status} / ${recent?.error}`);
      }
      await delay(70);
    }
  }
  const stateIs = async (runId: string, state: CloudAppState) =>
    wait(async () => {
      const current = (await status()).session;
      return current?.runId === runId && current.state === state && indicators === 0;
    }, state);

  let previousRef: string | undefined;
  async function propose(previousRunId?: string) {
    const list = randomUUID(),
      snapshot = randomUUID(),
      edit = randomUUID();
    const input = { ...request(), ...(previousRunId ? { previousRunId } : {}) };
    steps.push(
      {
        expect(message) {
          assert.deepEqual(
            message.tools
              ?.map((t) => t.function.name)
              .filter((n) => n !== "update_work_plan")
              .sort(),
            ["pc_act", "pc_snapshot", "pc_windows"],
          );
          assert.equal(indicators, 1);
        },
        response: { type: "tool", id: list, name: "pc_windows", arguments: {} },
      },
      {
        expect(message) {
          const windows = result(message, list);
          assert.equal(windows.ok, true);
          assert.equal(windows.data.length, 1);
          assert.equal(windows.data[0].title, "Borrador");
          assert.notEqual(windows.data[0].id, "w-19");
          assert.ok(!JSON.stringify(windows).includes("Privado"));
        },
        response(message) {
          return {
            type: "tool",
            id: snapshot,
            name: "pc_snapshot",
            arguments: { window_id: result(message, list).data[0].id },
          };
        },
      },
      {
        expect(message) {
          const document = result(message, snapshot).data.elements[0];
          assert.equal(document.value, value);
          assert.notEqual(document.ref, previousRef);
          previousRef = document.ref;
        },
        response() {
          return {
            type: "tool",
            id: edit,
            name: "pc_act",
            arguments: { ref: previousRef, action: "set_value", text: replacement },
          };
        },
      },
    );
    const { runId } = await send(input);
    await wait(
      async () =>
        (await db.run.findUniqueOrThrow({ where: { id: runId } })).status === "waiting_input",
      "approval",
    );
    assert.equal((await status()).session?.state, "active");
    const before = consents;
    assert.equal((await send(input)).runId, runId);
    assert.equal(consents, before);
    const action = await db.externalEffect.findFirstOrThrow({
      where: { spaceId, runId, kind: "pc_act", status: "intended" },
    });
    assert.deepEqual(action.request, { ref: previousRef, action: "set_value", text: replacement });
    const card = await db.message.findFirstOrThrow({
      where: { runId, role: "bot" },
      orderBy: { seq: "desc" },
    });
    const block = (
      card.blocks as {
        kind: string;
        detail?: string;
        actions: { id: string }[];
        approvalEffectId: string;
      }[]
    ).find((b) => b.kind === "ask");
    assert.equal(block?.detail, replacement);
    assert.equal(block?.approvalEffectId, action.id);
    assert.deepEqual(
      block?.actions.map((a) => a.id),
      ["allow", "deny"],
    );
    assert.equal(writes.length, 0);
    return {
      runId,
      edit,
      answer: (answer: string) =>
        rpc("threads/answer", { botId, runId, messageId: card.id, answer }),
    };
  }

  try {
    allow = false;
    const declined = await send();
    await stateIs(declined.runId, "declined");
    assert.equal(snapshots, 0);
    assert.equal(model.requests.length, 0);
    assert.equal((await status()).session?.prompt, prompt);
    report("Rechazo local · sin lectura ni consulta al modelo, petición recuperable.");

    allow = true;
    const stopped = await propose();
    await assert.rejects(rpc("threads/send", { botId, text: "sí", clientNonce: randomUUID() }));
    await rpc("threads/cloudAppStop", { ...target, runId: stopped.runId });
    await stateIs(stopped.runId, "stopped");
    await assert.rejects(stopped.answer("allow"));
    assert.equal(confirmations, 0);
    report("Stop del chat · aprobación tardía invalidada sin modificar el documento.");

    const revoked = await propose();
    assert.ok(stopLocal);
    stopLocal();
    await stateIs(revoked.runId, "revoked");
    await assert.rejects(revoked.answer("allow"));
    assert.equal(confirmations, 0);
    report("Revocación desde Desktop · indicador retirado, ninguna escritura.");

    const refused = await propose();
    steps.push({
      expect(message) {
        assert.match(JSON.stringify(result(message, refused.edit)), /denied/i);
      },
      response: { type: "text", text: "No se aplicó el cambio." },
    });
    await refused.answer("deny");
    await stateIs(refused.runId, "completed");
    assert.equal(confirmations, 0);
    assert.equal(writes.length, 0);
    report("Rechazo en la tarjeta · sin cambio aunque la cuenta omita aprobaciones normales.");

    const paused = await propose();
    assert.equal((await desktop("account", registration)).status, 200);
    await stateIs(paused.runId, "revoked");
    assert.equal((await status()).session?.prompt, prompt);
    assert.equal((await advertise()).status, 200);
    await assert.rejects(paused.answer("allow"));
    assert.equal(indicators, 0);
    assert.equal(writes.length, 0);
    report("Retirada y recuperación de capacidad · no se renuevan el permiso ni la referencia.");

    // Recreate the durable rows a terminated API leaves behind. No process owns the
    // old grant, so viewing the retained request must not reopen a local picker.
    await db.externalEffect.updateMany({
      where: { runId: paused.runId, kind: "cloud_app_request" },
      data: { status: "cloud_app_request:pending" },
    });
    await db.run.update({
      where: { id: paused.runId },
      data: { status: "waiting_input", completedAt: null },
    });
    const orphan = (await status()).session;
    assert.equal(orphan?.state, "disconnected");
    assert.equal(orphan?.prompt, prompt);
    assert.equal(consents, 5);
    allowChange = false;
    const deniedOnPc = await propose(paused.runId);
    assert.equal(
      (await db.run.findUniqueOrThrow({ where: { id: paused.runId } })).status,
      "cancelled",
    );
    report(
      "Reinicio simulado · se recupera el texto, se retira la espera anterior y se solicita permiso de nuevo.",
    );
    await deniedOnPc.answer("allow");
    await stateIs(deniedOnPc.runId, "declined");
    model.assertComplete();
    assert.equal(confirmations, 1);
    assert.equal(writes.length, 0);
    report("Rechazo del cambio en el PC · la tarjeta aprobada en el chat no basta.");

    allowChange = true;
    const accepted = await propose();
    steps.push({
      expect(message) {
        const answer = result(message, accepted.edit);
        assert.equal(answer.ok, true);
        assert.equal(answer.confirmed, true);
        assert.equal(value, replacement);
      },
      response: { type: "text", text: "Cambio comprobado en el documento de ejemplo." },
    });
    await accepted.answer("allow");
    await stateIs(accepted.runId, "completed");
    model.assertComplete();
    assert.deepEqual(writes, [replacement]);
    assert.equal(confirmations, 2);
    assert.equal(consents, 7);
    assert.equal(
      (await db.computer.findUniqueOrThrow({ where: { id: computerId } })).kind,
      "docker",
    );
    assert.equal(await db.desktopBotDevice.count({ where: { spaceId, userId, botId } }), 0);
    assert.equal(indicators, 0);
    assert.equal(failure, undefined);
    report(
      "Cambio verificado por relectura · una escritura, cero reasignaciones y cero sustituciones del PC.",
    );
  } finally {
    lifetime.abort();
    await reader.cancel().catch(() => {});
    await pump;
  }
}
