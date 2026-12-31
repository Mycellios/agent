import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect, type Locator, type Page } from "@playwright/test";
import { replacement } from "./simulated-pc-chat.js";
import { type createExercise, InvalidDemoAction } from "./simulated-pc-session.js";

type Exercise = ReturnType<typeof createExercise>;
type State = Awaited<ReturnType<Exercise["state"]>>;

export async function verifyExample(origin: string, exercise: Exercise) {
  const output = join(process.cwd(), "verify-report/simulated-pc-web");
  await mkdir(output, { recursive: true, mode: 0o700 });
  const browser = await chromium.launch();
  const blocked: string[] = [];
  const errors: string[] = [];
  const state = () => exercise.state(false);
  const doc = () => exercise.state(true).then((value) => value.document);
  const phase = (value: State["phase"]) =>
    expect.poll(async () => (await state()).phase, { timeout: 16_000 }).toBe(value);
  const start = await state();
  assert.ok(!("document" in start));
  const { botId } = start;
  const control = (revision: number, action: string, device: boolean) =>
    exercise.update("/__pc/control", { action, revision }, device);
  // Read the native identifiers of the currently displayed card. Keep them out of screenshots and logs.
  async function pending() {
    const thread = (await exercise.update("/rpc/threads/get", { botId }, false)) as {
      run: { id: string };
      messages: { id: string; runId: string; role: string }[];
    };
    const card = thread.messages.findLast((m) => m.runId === thread.run.id && m.role === "bot");
    assert.ok(card);
    return { botId, runId: card.runId, messageId: card.id, answer: "allow" };
  }
  const late = async (old: Awaited<ReturnType<typeof pending>>) =>
    assert.rejects(exercise.update("/rpc/threads/answer", old, false), InvalidDemoAction);

  async function open(mobile: boolean) {
    const context = await browser.newContext({
      locale: "es-ES",
      viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 860 },
      hasTouch: mobile,
      isMobile: mobile,
      reducedMotion: mobile ? "reduce" : "no-preference",
      serviceWorkers: "block",
    });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) return route.continue();
      blocked.push(url.hostname);
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(14_000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("response", (r) => {
      if (r.status() >= 400) errors.push(`${new URL(r.url()).pathname} ${r.status()}`);
    });
    await page.goto(origin);
    return page;
  }

  let page: Page | undefined;
  try {
    page = await open(false);
    function view(screen: Page, mobile: boolean) {
      const button = (name: string) => screen.getByRole("button", { name, exact: true });
      const link = (name: string) => screen.getByRole("link", { name, exact: true });
      const editor = screen.getByRole("textbox");
      const text = (value: string) => screen.getByText(value, { exact: true }).last();
      async function activate(target: Locator) {
        await expect(target).toBeEnabled({ timeout: 10_000 });
        const box = await target.boundingBox();
        assert.ok(
          box && box.width >= 44 && box.height >= 44,
          `El control ${target} debe medir al menos 44 px. Tamaño obtenido ${box?.width} × ${box?.height}`,
        );
        if (mobile) return target.tap();
        await target.hover();
        await target.click();
      }
      const click = (name: string) => activate(button(name));
      const go = (name: string) => activate(link(name));
      const capture = async (name: string) => inspect(screen, join(output, `${name}.png`));
      async function send(prompt?: string) {
        await expect(editor).toBeVisible();
        if (prompt) await editor.fill(prompt);
        await expect(button("Enviar")).toBeEnabled({ timeout: 10_000 });
        if (mobile) await click("Enviar");
        else await editor.press("Enter");
        await phase("consent");
        await expect(text("Permiso pendiente en el PC")).toBeVisible();
        await expect(button("Permitir acceso")).toHaveCount(0);
        await expect(button("Permitir una vez")).toHaveCount(0);
        const since = (await state()).revision;
        await assert.rejects(control(since, "permit", false), InvalidDemoAction);
        await go("Ver PC");
        await expect(button("Permitir acceso")).toBeVisible();
        await expect(button("Rechazar")).toBeVisible();
        return since;
      }
      async function permit() {
        await click("Permitir acceso");
        await phase("approval");
        await expect(button("Revocar acceso")).toBeVisible();
        await expect(text("Revisa el cambio en el chat.")).toBeVisible();
        await expect(screen.getByText(/hasta las \d{1,2}:\d{2}:\d{2}/)).toBeVisible();
        assert.equal((await state()).state, "active");
      }
      async function review() {
        await go("Volver al chat");
        await expect(button("Permitir una vez")).toBeVisible({ timeout: 10_000 });
        await expect(button("Denegar")).toBeVisible();
        await expect(button("Detener")).toBeVisible();
        await expect(button("Permitir siempre esta herramienta")).toHaveCount(0);
        await expect(screen.getByText(/hasta las \d{1,2}:\d{2}:\d{2}/)).toBeVisible();
      }
      return { button, link, editor, text, click, go, capture, send, permit, review };
    }
    const desktop = view(page, false);
    await expect(desktop.button("Enviar")).toBeEnabled({ timeout: 15_000 });
    const prompt = await desktop.editor.inputValue();
    assert.ok(prompt.includes(replacement));
    const initial = await doc();
    assert.equal(initial?.version, 1);
    await desktop.editor.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(desktop.link("Ver PC")).toBeFocused();
    await expect(desktop.link("Ver PC")).toHaveCSS("background-image", /linear-gradient/);
    await desktop.capture("inicio");
    await page.keyboard.press("Tab");
    await expect(desktop.editor).toBeFocused();
    await expect(desktop.editor).toHaveCSS("background-image", /linear-gradient/);
    const firstRevision = await desktop.send();
    await desktop.capture("permiso");
    await desktop.permit();
    await desktop.capture("activo");
    await desktop.review();
    await desktop.capture("aprobacion");
    assert.deepEqual(await doc(), initial);
    const first = await pending();
    await desktop.button("Permitir una vez").focus();
    await page.keyboard.press("Space");
    await phase("idle");
    const confirmed = "Documento de ejemplo actualizado en el PC simulado.";
    await expect(desktop.text(confirmed)).toBeVisible({ timeout: 10_000 });
    const edited = { text: replacement, version: 2 };
    assert.deepEqual(await doc(), edited);
    await late(first);
    await desktop.capture("confirmado");
    await desktop.go("Ver PC");
    await expect(desktop.text("Versión 2")).toBeVisible();
    await desktop.capture("documento");
    console.log(
      "Escritorio · Tab, Intro, espacio, foco, indicador y aprobación única. El estado del chat no incluye el documento. Versión 1 → 2.",
    );
    await desktop.go("Volver al chat");

    const rejected = await desktop.send("No debe quedar escrito");
    await assert.rejects(control(firstRevision, "stop", false), InvalidDemoAction);
    await desktop.click("Rechazar");
    await phase("idle");
    await expect(desktop.text("Acceso revocado")).toBeVisible();
    await desktop.go("Volver al chat");
    await expect(
      desktop.text("La solicitud sigue en el chat. No se ha abierto el documento."),
    ).toBeVisible({ timeout: 10_000 });
    await desktop.capture("rechazo");
    assert.deepEqual(await doc(), edited);
    console.log("El titular rechaza el acceso en el PC. Sin lectura por el Mico ni cambio.");

    await desktop.send("Texto que se denegará");
    await desktop.permit();
    await desktop.review();
    await desktop.click("Denegar");
    await phase("idle");
    await expect(desktop.text("No se aplicó el cambio.")).toBeVisible({ timeout: 10_000 });
    await desktop.capture("denegado");
    assert.deepEqual(await doc(), edited);
    console.log("El titular permite leer y deniega el cambio en el chat. Versión 2 intacta.");

    await desktop.send("Detener esta petición");
    await desktop.permit();
    await desktop.review();
    const stopped = await pending();
    await desktop.click("Detener");
    await phase("idle");
    await expect(desktop.text("Turno detenido.")).toBeVisible();
    await expect(desktop.button("Permitir una vez")).toHaveCount(0);
    await late(stopped);
    assert.deepEqual(await doc(), edited);
    await expect(page.getByTestId("approval-ask-card").last()).toContainText("Ya no está activo", {
      timeout: 10_000,
    });
    await desktop.capture("detenido");
    console.log(
      "Stop en el chat cancela la propuesta. Una respuesta tardía no cambia el documento.",
    );

    const revokeRevision = await desktop.send("Revocación desde el dispositivo");
    assert.ok(revokeRevision > rejected);
    await desktop.permit();
    const revoked = await pending();
    await desktop.click("Revocar acceso");
    await phase("idle");
    await expect(desktop.text("Acceso revocado")).toBeVisible();
    await late(revoked);
    assert.deepEqual(await doc(), edited);
    await desktop.capture("revocado");
    await desktop.go("Volver al chat");
    const oldRevision = await desktop.send("Parada al cambiar de fase");
    await desktop.permit();
    await control(oldRevision, "stop", true);
    await phase("idle");
    assert.equal((await state()).state, "stopped");
    assert.deepEqual(await doc(), edited);
    console.log(
      "Revocación y Stop durante el mismo turno invalidan el acceso. Un Stop anterior no afecta al turno nuevo.",
    );
    await page.context().close();

    page = await open(true);
    const mobile = view(page, true);
    const chosen = 'Reunión de equipo · lunes a las 11:15 en "Norte"';
    const message = `Cambia el texto por «${chosen}».`;
    const disconnectedRevision = await mobile.send(message);
    await mobile.capture("movil-permiso");
    await mobile.permit();
    await mobile.review();
    await expect(mobile.text(chosen)).toBeVisible();
    await mobile.capture("movil-aprobacion");
    const interrupted = await pending();
    await mobile.go("Ver PC");
    await mobile.click("Desconectar");
    await phase("idle");
    await expect(mobile.text("PC desconectado")).toBeVisible();
    assert.deepEqual(await doc(), edited);
    await mobile.capture("movil-desconexion");
    await mobile.go("Volver al chat");
    await expect(mobile.text("PC desconectado")).toBeVisible();
    await expect(mobile.button("Retomar")).toHaveCount(0);
    await expect(mobile.button("Permitir una vez")).toHaveCount(0);
    await mobile.go("Ver PC");
    await mobile.click("Volver a conectar");
    await expect(mobile.text("Sin acceso al PC")).toBeVisible();
    assert.equal((await state()).phase, "idle");
    await late(interrupted);
    await assert.rejects(control(disconnectedRevision, "permit", true), InvalidDemoAction);
    await mobile.go("Volver al chat");
    await expect(mobile.button("Retomar")).toBeVisible();
    await mobile.editor.fill("Mi borrador");
    await mobile.click("Retomar");
    await expect(mobile.editor).toHaveValue("Mi borrador");
    await expect(
      mobile.text("Se conserva tu borrador. Vacíalo para recuperar la petición anterior."),
    ).toBeVisible();
    await mobile.editor.fill("");
    await mobile.click("Retomar");
    await expect(mobile.editor).toHaveValue(message);
    await expect(mobile.editor).toBeFocused();
    await expect(mobile.button("Enviar")).toBeEnabled();
    await expect(mobile.text("Petición recuperada. Revísala antes de enviarla.")).toBeVisible();
    await mobile.capture("movil-retomar");
    const restored = await state();
    assert.equal(restored.phase, "idle");
    assert.equal(restored.state, "pending");
    assert.equal(restored.deadline, null);
    assert.deepEqual(await doc(), edited);
    await mobile.send();
    await mobile.permit();
    await mobile.review();
    const renewed = await pending();
    assert.notEqual(renewed.runId, interrupted.runId);
    assert.notEqual(renewed.messageId, interrupted.messageId);
    await late(interrupted);
    assert.deepEqual(await doc(), edited);
    await mobile.click("Permitir una vez");
    await phase("idle");
    const final = { text: chosen, version: 3 };
    assert.deepEqual(await doc(), final);
    await mobile.go("Ver PC");
    await expect(mobile.text("Versión 3")).toBeVisible();
    await expect(mobile.text(chosen)).toBeVisible();
    await mobile.capture("movil-documento");
    console.log(
      "Móvil táctil · Desconectar conserva la petición. Retomar protege el borrador y no envía. Solo un turno, acceso, referencia y aprobación nuevos producen la versión 3.",
    );
    // A request can also arrive when the PC is already offline. No replacement
    // workspace or permission is acquired and the owner can stop before granting.
    await mobile.click("Desconectar");
    await expect(mobile.text("PC desconectado")).toBeVisible();
    await mobile.go("Volver al chat");
    const offlineMessage = "Guarda esta petición sin conectar el equipo";
    await mobile.editor.fill(offlineMessage);
    await mobile.click("Enviar");
    await expect(
      mobile.text("Propuesta guardada. Al volver se pedirá permiso otra vez."),
    ).toBeVisible({ timeout: 12_000 });
    await phase("idle");
    const offline = await state();
    assert.equal(offline.prompt, offlineMessage);
    assert.equal(offline.state, "disconnected");
    assert.equal(offline.deadline, null);
    assert.deepEqual(await doc(), final);
    await expect(mobile.button("Retomar")).toHaveCount(0);
    await expect(mobile.text(offlineMessage)).toBeVisible({ timeout: 10_000 });
    await mobile.capture("movil-ausente");
    await mobile.go("Ver PC");
    await mobile.click("Volver a conectar");
    await expect(mobile.text("Sin acceso al PC")).toBeVisible();
    await mobile.go("Volver al chat");
    await mobile.click("Retomar");
    await expect(mobile.editor).toHaveValue(offlineMessage);
    const stoppedBeforeConsent = await mobile.send();
    await mobile.click("Detener");
    await phase("idle");
    await expect(mobile.text("Turno detenido.")).toBeVisible();
    await expect(mobile.button("Permitir acceso")).toHaveCount(0);
    await assert.rejects(control(stoppedBeforeConsent, "permit", true), InvalidDemoAction);
    assert.deepEqual(await doc(), final);
    await mobile.capture("movil-detener");
    console.log(
      "PC ausente al enviar · petición conservada, sin permiso ni sustitución. Detener en el PC cancela antes de conceder acceso.",
    );
    await mobile.go("Volver al chat");
    await mobile.send("No aplicar después de dos minutos");
    await mobile.permit();
    await mobile.review();
    const expiring = await pending();
    const deadline = (await state()).deadline;
    assert.ok(deadline && deadline > Date.now());
    console.log("Esperando a que se agoten los dos minutos reales del permiso…");
    await expect(mobile.text("Acceso caducado")).toBeVisible({ timeout: 132_000 });
    assert.ok(Date.now() >= deadline);
    await phase("idle");
    await expect(mobile.button("Permitir una vez")).toHaveCount(0);
    await late(expiring);
    assert.deepEqual(await doc(), final);
    await expect(page.getByTestId("approval-ask-card").last()).toContainText("Ya no está activo", {
      timeout: 10_000,
    });
    await mobile.capture("movil-caducado");
    console.log(
      "El permiso caduca sin intervención. La tarjeta antigua no se puede aplicar y la versión 3 sigue intacta.",
    );
    assert.deepEqual(errors, []);
    assert.deepEqual(blocked, []);
    console.log(
      "Sin errores web ni peticiones del navegador a servicios externos. Sin sustitución del PC.",
    );
  } catch (error) {
    if (page && !page.isClosed()) {
      console.error(
        "Estado de la interfaz:",
        (
          await page
            .locator("body")
            .innerText({ timeout: 2000 })
            .catch(() => "")
        ).slice(-650),
        errors.slice(0, 4),
        blocked,
      );
      await page.screenshot({ path: join(output, "diagnostico.png") }).catch(() => {});
    }
    throw error;
  } finally {
    await browser.close();
  }
}

async function inspect(page: Page, path: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path, animations: "disabled" });
}
