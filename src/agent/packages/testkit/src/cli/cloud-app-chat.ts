// Local integration journey. The authenticated API, broker, controller, Pi executor,
// approval store and pinned-driver adapter are real. Windows, UI and model are doubles.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { PrismaClient } from "@mycellios/db";
import { createCloudApps } from "../../../../apps/desktop/src/cloud-app-controller.js";
import { startAppOpener } from "../../../../apps/desktop/src/start-apps.js";
import { AppControlRunner } from "../../../adapters/src/app-control-runner.js";
import { desktopDeviceKey } from "../../../adapters/src/desktop-relay.js";
import { parseCloudAppFrame, type CloudAppState } from "../../../adapters/src/cloud-app-session.js";
import { result, type SimulatedPcChat } from "./simulated-pc-chat.js";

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
    create: { userId, skipApprovals: false },
    update: { skipApprovals: false },
  });
  const askFirst = (ask: boolean) =>
    db.userActionAutoReviewPreference.update({
      where: { userId },
      data: { skipApprovals: !ask },
    });
  const total = "1250";
  const prompt = `Abre Excel, pon ${total} en el total de Ventas y guarda el libro.`;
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

  let value = "900";
  let excelOpen = false;
  const done: string[] = [];
  let snapshots = 0,
    consents = 0,
    indicators = 0;
  let stopLocal: (() => void) | undefined;
  let allow = true;
  const bytes = Buffer.from("fixture-only");
  const driver = new AppControlRunner({
    binary: "unused",
    stateDir: "unused",
    readBinary: async () => bytes,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    exec: async (_file, args, options) => {
      options.signal.throwIfAborted();
      // Nothing on the PC is read or touched without the visible indicator.
      assert.equal(indicators, 1);
      let data: unknown = { disposition: { delivery: "delivered_verified" } };
      const [command] = args;
      if (command === "list-windows")
        data = [
          { id: "w-19", app_name: "explorer.exe", title: "Documentos" },
          { id: "w-23", app_name: "1Password.exe", title: "Privado" },
          ...(excelOpen ? [{ id: "w-30", app_name: "EXCEL.EXE", title: "Ventas" }] : []),
        ];
      else if (command === "snapshot") {
        assert.equal(args[args.indexOf("--window-id") + 1], "w-30");
        const id = `snap${++snapshots}`;
        data = {
          app: "EXCEL.EXE",
          window: { id: "w-30", title: "Ventas" },
          snapshot_id: id,
          tree: {
            role: "window",
            name: "Ventas",
            children: [
              { role: "cell", name: "Total", value, ref_id: `@${id}:e1` },
              { role: "button", name: "Guardar", ref_id: `@${id}:e2` },
              { role: "textfield", name: "Clave", value: "secreta", states: ["secure"] },
            ],
          },
        };
      } else if (command === "set-value") {
        assert.deepEqual(args, ["set-value", `@snap${snapshots}:e1`, "--stdin"]);
        value = options.stdin!;
        done.push(`escribir ${value}`);
      } else if (command === "press") {
        assert.deepEqual(args, ["press", "ctrl+s", "--window-id", "w-30"]);
        done.push("ctrl+s");
      } else assert.fail(`Unexpected command ${command}`);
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
          run: (request) => driver.run(request, stop.signal),
          restore: (windowId) => driver.restore(windowId, stop.signal),
        };
      },
    },
    {
      async allow(open) {
        consents++;
        assert.equal(open.prompt, prompt);
        assert.equal(open.deviceKey, deviceKey);
        assert.equal(open.expiresAt > Date.now(), true);
        return allow;
      },
      async indicate(_open, stop) {
        stopLocal = stop;
        indicators++;
        return {
          close() {
            indicators--;
            stopLocal = undefined;
          },
        };
      },
    },
    startAppOpener(
      async () => [
        { name: "Excel", id: "excel" },
        { name: "Word", id: "word" },
      ],
      async (app) => {
        assert.equal(app.id, "excel");
        excelOpen = true;
        done.push("abrir Excel");
      },
    ),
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

  const act = (args: Record<string, unknown>) => {
    const id = randomUUID();
    return { id, response: { type: "tool" as const, id, name: "pc_act", arguments: args } };
  };
  type Block = {
    kind: string;
    detail?: string;
    actions: { id: string }[];
    approvalEffectId: string;
  };
  /** Leaves the turn waiting for the owner to approve opening the app. */
  async function propose(previousRunId?: string) {
    const list = randomUUID();
    const start = act({ action: "open_app", text: "Excel" });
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
          assert.ok(JSON.stringify(windows).includes("Documentos"));
          assert.ok(!JSON.stringify(windows).includes("Privado"));
        },
        response: start.response,
      },
    );
    const { runId } = await send(input);
    const card = await pending(runId);
    assert.equal((await status()).session?.state, "active");
    const before = consents;
    assert.equal((await send(input)).runId, runId);
    assert.equal(consents, before);
    assert.equal(card.block.detail, "open_app\nExcel");
    return { runId, start: start.id, answer: card.answer };
  }
  async function pending(runId: string, after?: string) {
    let card: { id: string; block: Block } | undefined;
    await wait(async () => {
      if ((await db.run.findUniqueOrThrow({ where: { id: runId } })).status !== "waiting_input")
        return false;
      const message = await db.message.findFirst({
        where: { runId, role: "bot" },
        orderBy: { seq: "desc" },
      });
      const block = (message?.blocks as Block[] | undefined)?.find((b) => b.kind === "ask");
      if (!message || !block || message.id === after) return false;
      card = { id: message.id, block };
      return true;
    }, "approval");
    const { id, block } = card!;
    return {
      id,
      block,
      answer: (answer: string) =>
        rpc("threads/answer", { botId, runId, messageId: id, answer }),
    };
  }

  try {
    allow = false;
    const declined = await send();
    await stateIs(declined.runId, "declined");
    assert.equal(snapshots, 0);
    assert.equal(model.requests.length, 0);
    assert.equal((await status()).session?.prompt, prompt);
    report("Rechazo en el PC · sin lectura ni consulta al modelo, petición recuperable.");

    allow = true;
    const stopped = await propose();
    await assert.rejects(rpc("threads/send", { botId, text: "sí", clientNonce: randomUUID() }));
    await rpc("threads/cloudAppStop", { ...target, runId: stopped.runId });
    await stateIs(stopped.runId, "stopped");
    await assert.rejects(stopped.answer("allow"));
    report("Stop del chat · aprobación tardía invalidada, no se abre nada.");

    const revoked = await propose();
    assert.ok(stopLocal);
    stopLocal();
    await stateIs(revoked.runId, "revoked");
    await assert.rejects(revoked.answer("allow"));
    report("Detener en el PC · indicador retirado, ninguna acción.");

    const refused = await propose();
    steps.push({
      expect(message) {
        assert.match(JSON.stringify(result(message, refused.start)), /denied/i);
      },
      response: { type: "text", text: "No abrí nada." },
    });
    await refused.answer("deny");
    await stateIs(refused.runId, "completed");
    report("Rechazo en la tarjeta · ninguna acción.");

    const paused = await propose();
    assert.equal((await desktop("account", registration)).status, 200);
    await stateIs(paused.runId, "revoked");
    assert.equal((await status()).session?.prompt, prompt);
    assert.equal((await advertise()).status, 200);
    await assert.rejects(paused.answer("allow"));
    assert.equal(indicators, 0);
    assert.deepEqual(done, []);
    report("Retirada y recuperación de capacidad · no se renueva el permiso.");

    // Recreate the durable rows a terminated API leaves behind. No process owns the
    // old grant, so viewing the retained request must not ask on the PC again.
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

    // The rest of the work, with refs from the window as it is at that moment.
    const read = randomUUID();
    const steal = act({ action: "open_app", text: "1Password" });
    const again = randomUUID();
    let write = act({});
    const save = act({ keys: "ctrl+s", window_id: "w-30" });
    const work = (first: string) =>
      steps.push(
        {
          expect(message) {
            assert.equal(result(message, first).ok, true);
          },
          response: steal.response,
        },
        {
          expect(message) {
            assert.equal(result(message, steal.id).code, "APP_NOT_FOUND");
          },
          response: { type: "tool", id: again, name: "pc_windows", arguments: {} },
        },
        {
          expect(message) {
            assert.ok(JSON.stringify(result(message, again)).includes("Ventas"));
          },
          response: { type: "tool", id: read, name: "pc_snapshot", arguments: { window_id: "w-30" } },
        },
        {
          expect(message) {
            assert.ok(!JSON.stringify(result(message, read)).includes("secreta"));
          },
          response(message) {
            const [cell] = result(message, read).data.tree.children;
            write = act({ ref: cell.ref_id, action: "set_value", text: total });
            return write.response;
          },
        },
        {
          expect(message) {
            assert.equal(result(message, write.id).confirmed, true);
          },
          response: save.response,
        },
        {
          expect(message) {
            assert.equal(result(message, save.id).confirmed, true);
          },
          response: { type: "text", text: "Ventas actualizado y guardado." },
        },
      );

    const accepted = await propose(paused.runId);
    assert.equal(
      (await db.run.findUniqueOrThrow({ where: { id: paused.runId } })).status,
      "cancelled",
    );
    report("Reinicio simulado · se recupera el texto y el PC vuelve a pedir permiso.");
    work(accepted.start);
    let previous = await accepted.answer("allow").then(() => pending(accepted.runId));
    for (const detail of ["1Password", "EXCEL.EXE · Ventas\ncell · Total", "EXCEL.EXE · Ventas\nctrl+s"]) {
      assert.ok(previous.block.detail?.includes(detail), previous.block.detail);
      const { id } = previous;
      await previous.answer("allow");
      if (detail.endsWith("ctrl+s")) break;
      previous = await pending(accepted.runId, id);
    }
    await stateIs(accepted.runId, "completed");
    model.assertComplete();
    const all = ["abrir Excel", `escribir ${total}`, "ctrl+s"];
    assert.deepEqual(done, all);
    assert.equal(value, total);
    report("Con aprobación por acción · abre Excel, escribe el total y guarda, cada cosa una vez.");

    // The owner's existing "do not ask" setting: one confirmation on the PC, no cards.
    await askFirst(false);
    done.length = 0;
    value = "900";
    excelOpen = false;
    const first = act({ action: "open_app", text: "Excel" });
    steps.push({ expect() {}, response: first.response });
    work(first.id);
    const direct = await send();
    await stateIs(direct.runId, "completed");
    model.assertComplete();
    assert.deepEqual(done, all);
    assert.equal(
      await db.externalEffect.count({ where: { runId: direct.runId, kind: "pc_act" } }),
      4,
    );
    report("Sin aprobaciones en los ajustes · mismo trabajo con una sola confirmación en el PC.");

    assert.equal(consents, 7);
    assert.equal(
      (await db.computer.findUniqueOrThrow({ where: { id: computerId } })).kind,
      "docker",
    );
    assert.equal(await db.desktopBotDevice.count({ where: { spaceId, userId, botId } }), 0);
    assert.equal(indicators, 0);
    assert.equal(failure, undefined);
    report("Gestor de contraseñas y campos protegidos ocultos · cero cambios de PC.");
  } finally {
    lifetime.abort();
    await reader.cancel().catch(() => {});
    await pump;
  }
}
