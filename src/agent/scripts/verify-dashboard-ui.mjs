// Real workspace and snapshot encoder with synthetic transport. No session, model, or public links.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";
import { tsImport } from "tsx/esm/api";
import { createServer } from "vite";

const { dashboardSnapshot } = await tsImport(
  "../packages/adapters/src/dashboard.ts",
  import.meta.url,
);
const files = [
  [
    "Lecturas de la semana",
    {
      kind: "chart",
      style: "bars",
      points: ["L", "M", "X", "J", "V", "S", "D"].map((label, i) => ({
        label,
        value: [12, 22, 16, 27, 35, 22, 40][i],
      })),
    },
  ],
  [
    "Artículos revisados",
    {
      kind: "number",
      value: 87,
      unit: "artículos",
      delta: 4,
      trend: [8, 3, 6, 9],
    },
  ],
  [
    "Próximos pasos",
    {
      kind: "note",
      body: "Revisar las entrevistas de diciembre y preparar la primera edición de enero.\n\nFecha de entrega · 29 de diciembre",
    },
  ],
  [
    "Tiempo de lectura",
    {
      kind: "chart",
      style: "line",
      points: [10, 16, 22, 19, 31, 29, 37].map((value, i) => ({
        label: String(i + 1) + " dic",
        value,
      })),
    },
  ],
  ["Conversación", { kind: "live", source: "messages" }],
  [
    "Informe semanal",
    {
      kind: "markdown",
      body: "Resumen de diciembre.\n\n## Lecturas del equipo\n\nEl domingo fue el día con **más lecturas**.\n\n- Actualizar el índice\n- Preparar la edición de enero",
      choices: ["Revisar el índice", "Preparar la edición"],
      panels: [
        {
          section: 1,
          choices: ["Ampliar análisis"],
          chart: {
            kind: "chart",
            style: "area",
            points: [
              { label: "L", value: 2 },
              { label: "M", value: 5 },
              { label: "X", value: 3 },
            ],
          },
        },
      ],
    },
  ],
  [
    "Edición de enero",
    {
      kind: "html",
      body: "<h2>Calendario</h2><p>Primera edición · 8 de enero</p><script>document.body.remove()</script>",
    },
  ],
  [
    "Revisión",
    {
      kind: "group",
      style: "rings",
      metrics: [
        { label: "En curso", value: 4, max: 10 },
        { label: "Listos", value: 6, max: 10 },
      ],
    },
  ],
  ...[
    "area",
    "bar",
    "pie",
    "radar",
    "funnel",
    "scatter",
    "heatmap",
    "sankey",
    "gauge",
    "candlestick",
    "gantt",
    "mixed",
    "waterfall",
    "box",
    "lollipop",
    "gain-loss",
    "band",
    "rings",
    "radial",
  ].map((style) => [
    style,
    {
      kind: "chart",
      style,
      points: ["A", "B", "C"].map((label, i) => ({
        label,
        value: i + 3,
        ...(style === "scatter"
          ? { x: i }
          : style === "sankey"
            ? { target: "D" }
            : style === "gantt"
              ? { start: i, end: i + 2 }
              : style === "candlestick"
                ? { low: 1, high: 7, open: 4 }
                : style === "box"
                  ? { low: 1, q1: 2, q3: 6, high: 7 }
                  : style === "band"
                    ? { low: 1, high: 7 }
                    : {}),
      })),
      ...(style === "mixed"
        ? {
            name: "A",
            series: [
              {
                name: "B",
                points: ["A", "B", "C"].map((label, i) => ({
                  label,
                  value: i + 1,
                })),
              },
            ],
          }
        : {}),
    },
  ]),
].map(([title, content], i) =>
  dashboardSnapshot({ key: "item-" + i, title, content }).toString("base64"),
);
const points = (labels, values) => labels.map((label, i) => ({ label, value: values[i] }));
const days = ["L", "M", "X", "J", "V", "S", "D"];
const area = {
  kind: "chart",
  style: "area",
  points: points(
    Array.from({ length: 14 }, (_, i) => i + 1 + " dic"),
    [412, 438, 395, 521, 603, 344, 318, 467, 512, 489, 634, 718, 655, 742],
  ),
};
const radar = {
  kind: "chart",
  style: "radar",
  points: points(
    ["Ciencia", "Cultura", "Diseño", "Viajes", "Salud", "Cocina"],
    [82, 54, 94, 71, 62, 48],
  ),
};
const newsletter = [
  ["Lecturas del boletín", area],
  [
    "Suscriptores",
    {
      kind: "number",
      value: 1284,
      delta: 36,
      trend: [1198, 1209, 1205, 1230, 1221, 1239, 1242, 1236, 1262, 1260, 1275, 1284],
    },
  ],
  [
    "Tasa de apertura",
    {
      kind: "number",
      value: 47.2,
      unit: "%",
      delta: 1.8,
      trend: [42, 44, 43, 45, 43, 42.8, 45.2, 46.8, 46.2, 47.2],
    },
  ],
  [
    "Minutos de lectura",
    {
      kind: "chart",
      style: "bars",
      points: points(days, [18, 24, 21, 32, 38, 27, 41]),
    },
  ],
  [
    "Origen de las visitas",
    {
      kind: "chart",
      style: "pie",
      points: points(["Buscador", "Boletín", "Redes", "Directo"], [46, 31, 15, 8]),
    },
  ],
  [
    "Edición de enero",
    {
      kind: "group",
      style: "rings",
      metrics: [
        { label: "Escritos", value: 6, max: 10 },
        { label: "Revisados", value: 4, max: 10 },
      ],
    },
  ],
  ["Mensajes con Ada", { kind: "live", source: "messages" }],
  [
    "Respuestas a la encuesta",
    {
      kind: "number",
      value: 63,
      delta: 9,
      trend: [22, 28, 32, 31, 37, 36, 44, 48, 54, 63],
    },
  ],
  [
    "Aperturas por hora",
    {
      kind: "chart",
      style: "heatmap",
      name: "8 h",
      points: points(days, [17, 35, 42, 37, 61, 23, 53]),
      series: [
        [8, 14, 22, 31, 46, 28, 15],
        [30, 58, 19, 26, 62, 47, 54],
        [26, 37, 33, 45, 49, 20, 10],
        [31, 19, 11, 19, 52, 23, 15],
      ].map((v, i) => ({ name: 12 + 3 * i + " h", points: points(days, v) })),
    },
  ],
  ["Interés por tema", radar],
  [
    "Del correo a la web",
    {
      kind: "chart",
      style: "funnel",
      points: points(["Enviados", "Abiertos", "Clics"], [1284, 606, 210]),
    },
  ],
  [
    "Para la próxima edición",
    {
      kind: "note",
      body: "Abrir con la entrevista a Clara y reservar el domingo para la guía de viajes.",
    },
  ],
  [
    "Semana del 8 al 14 de diciembre",
    {
      kind: "markdown",
      body: "## El domingo marcó un máximo\n\nEl boletín llegó a **742 lecturas** el domingo. La entrevista y la guía de viajes fueron los artículos que más compartieron los lectores.\n\n## Qué quieren leer\n\nDiseño y ciencia encabezan la encuesta. Podemos dedicar la próxima portada a uno de estos dos temas.\n\n## La próxima entrega\n\nQuedan cuatro artículos por escribir y seis por revisar. ¿Qué tema prefieres para abrir la edición?",
      panels: [
        { section: 1, chart: { ...area, points: area.points.slice(7) } },
        { section: 2, chart: radar },
        { section: 3, choices: ["Diseño", "Ciencia", "Comparar ambos"] },
      ],
    },
  ],
].map(([title, content], i) =>
  dashboardSnapshot({ key: "boletin-" + i, title, content }).toString("base64"),
);
const output = path.resolve(
  process.argv.find((arg) => arg.startsWith("--output="))?.slice(9) ?? "runtime/dashboard",
);
await mkdir(output, { recursive: true });
const root = path.resolve("apps/web");
const font = await realpath("node_modules/@fontsource-variable/geist");
process.chdir(root);
process.env.MYCELLIOS_PROJECT_LOCAL = "1";
const server = await createServer({
  root,
  configFile: path.join(root, "vite.config.ts"),
  envFile: false,
  optimizeDeps: { entries: [path.join(root, "e2e/fixtures/dashboard.tsx")] },
  server: {
    host: "127.0.0.1",
    port: 0,
    fs: { allow: [path.resolve(root, "../.."), font] },
  },
});
let browser;
try {
  await server.listen();
  const base =
    "http://127.0.0.1:" + server.httpServer.address().port + "/e2e/fixtures/dashboard.html";
  const executablePath = [
    chromium.executablePath(),
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
  ].find((p) => existsSync(p));
  browser = await chromium.launch({ executablePath });
  const errors = [];
  if (process.argv.includes("--board-only")) {
    const { verifyDashboardBoard } = await import("./verify-dashboard-board.mjs");
    await verifyDashboardBoard({ browser, base, output, dashboardSnapshot });
  } else if (process.argv.includes("--chat-only")) {
    const regressions = [];
    for (const width of [1366, 390]) {
      const check = async (label, verify) => {
        try { await verify(); }
        catch (error) {
          const failure = width + " " + label + " — " + error.message;
          regressions.push(failure);
          console.error(failure);
        }
      };
      const mobile = width === 390;
      const page = await browser.newPage({
        viewport: { width, height: 850 }, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1,
        reducedMotion: mobile ? "reduce" : "no-preference",
      });
      page.on("pageerror", error => { errors.push(error.message); console.error(error.message); });
      await page.route("**/*", route => new URL(route.request().url()).origin === new URL(base).origin ? route.continue() : route.abort());
      await page.addInitScript(data => { window.panelFiles = data; }, files);
      page.setDefaultNavigationTimeout(150_000);
      page.on("response", response => { if (response.status() >= 400) console.error(response.status(), response.url()); });
      await page.goto(base + "?lang=en");
      const ask = page.getByRole("button", { name: "Ask Mico", exact: true });
      const chat = page.locator('[data-panel="dashboard-chat"]');
      const input = chat.locator(".rk-composer textarea");
      const trigger = id => page.locator('[data-panel-id="' + id + '"]').getByRole("button", { name: "More options" });
      const action = async (id, name) => {
        await trigger(id).press("Enter");
        await page.getByRole("menuitem", { name }).click();
      };
      await ask.waitFor({ timeout: 90_000 });
      assert.equal(await chat.isVisible(), false);
      await action(0, "Request update");
      await page.waitForFunction(() => document.querySelector(".rk-composer textarea")?.value.includes("dashboard"));
      assert.equal(await page.evaluate(() => window.panelReply), undefined);
      assert.equal(await chat.locator("[data-side-conversation]").getAttribute("data-side-conversation"), "original");
      await check("scoped action cards and original chat link", async () => {
        const approval = chat.getByTestId("mcp-approval-card");
        await approval.getByRole("button", { name: "Approve", exact: true }).click({ timeout: 2500 });
        assert.deepEqual(await page.evaluate(() => window.panelApproval), {
          input: { botId: "mico", threadId: "original", serverId: "fixture" }, taskThreadId: "original",
        });
        const appCard = chat.getByRole("group", { name: "Fixture app connection" });
        await appCard.getByRole("button", { name: "Authorize" }).click({ timeout: 2500 });
        await page.waitForFunction(() => window.panelAppConnection, null, { timeout: 2500 });
        assert.deepEqual(await page.evaluate(() => window.panelAppConnection), {
          input: { botId: "mico", threadId: "original", messageId: "actions", connectorId: "fixture", provider: "fixture" },
          taskThreadId: "original",
        });
        assert.equal(
          await chat.getByRole("link", { name: "Open in the chat" }).getAttribute("href", { timeout: 2500 }),
          "/app/mico?task=original&m=actions",
        );
      });
      await input.fill("Task draft");
      await input.evaluate(element => {
        const data = new DataTransfer();
        data.items.add(new File(["Task notes"], "task-notes.txt", { type: "text/plain" }));
        data.items.add(new File([new Uint8Array(10 * 1024 ** 2 + 1)], "too-big.pdf"));
        data.items.add(new File(["Project data"], "local.unknown"));
        element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
      });
      await chat.getByText("task-notes.txt").waitFor();
      await check(
        "mixed attachments retain valid files and describe only the skipped file",
        async () => {
          const warning = chat.getByRole("status").filter({ hasText: "too-big.pdf" });
          await warning.waitFor({ timeout: 2500 });
          assert.equal(
            await warning.innerText(),
            "Added 2 of 3. Skipped too-big.pdf (over 10 MiB)",
          );
          assert.equal(await input.inputValue(), "Task draft");
          assert.equal(await page.evaluate(() => window.panelReply), undefined);
          await chat.getByRole("button", { name: "Remove local.unknown" }).click();
          await chat.locator('input[type="file"]').setInputFiles({
            name: "empty.txt",
            mimeType: "text/plain",
            buffer: Buffer.alloc(0),
          });
          await chat
            .getByRole("alert")
            .filter({ hasText: "empty.txt (empty file)" })
            .waitFor({ timeout: 2500 });
          assert.equal(await chat.getByText("task-notes.txt").count(), 1);
        },
      );
      await input.press("Escape");
      await page.waitForFunction(() => document.activeElement?.closest("[data-panel-id]")?.dataset.panelId === "0");
      await action(1, "Talk to its Mico");
      await input.waitFor();
      assert.equal(await input.inputValue(), "");
      assert.equal(await chat.locator("[data-side-conversation]").getAttribute("data-side-conversation"), "main");
      await check("attachment remains guarded in another chat", async () => {
        assert.equal(await chat.getByText("task-notes.txt").count(), 0);
        assert.equal(await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))), false);
      });
      await input.fill("Main draft");
      const messages = chat.locator(".rk-scroll").first();
      await messages.evaluate(el => { el.scrollTop = 64; });
      await page.waitForFunction(() => document.querySelector(".dashboard-chat .rk-scroll")?.scrollTop === 64);
      await messages.evaluate(el => el.dispatchEvent(new Event("scroll")));
      const fold = chat.getByRole("button", { name: "Back to dashboard" });
      if (mobile) await fold.tap();
      else await fold.click();
      await ask.press("Enter");
      await input.waitFor();
      assert.equal(await input.inputValue(), "Main draft");
      assert.equal(await messages.evaluate(el => el.scrollTop), 64);
      if (mobile) {
        assert.equal(await chat.evaluate(el => el.clientWidth), width);
        assert.equal(await chat.evaluate(el => {
          const css = getComputedStyle(el);
          return css.transitionProperty === "none" || parseFloat(css.transitionDuration) === 0;
        }), true);
      }
      if (!mobile) {
        const grip = chat.getByRole("separator");
        assert.equal(await grip.getAttribute("aria-valuenow"), "384");
        await grip.press("ArrowLeft");
        assert.equal(await grip.getAttribute("aria-valuenow"), "416");
        await grip.press("Home");
        assert.equal(await grip.getAttribute("aria-valuenow"), "320");
        await grip.press("ArrowLeft");
        await grip.press("ArrowLeft");
        await page.waitForFunction(() => localStorage.getItem("mycellios:right-panel-width:dashboard") === "384");
      }
      await input.press("Enter");
      await page.waitForFunction(() => window.panelReply?.text === "Main draft");
      assert.equal(await page.evaluate(() => window.panelReply.artifactIds), undefined);
      await chat.getByRole("button", { name: "Conversation history" }).click();
      await page.getByRole("menuitem", { name: "Boletín semanal" }).click();
      await page.waitForFunction(() => document.querySelector(".rk-composer textarea")?.value === "Task draft");
      await page.getByRole("menu").waitFor({ state: "hidden" });
      await check("attachment restored after switching", () => chat.getByText("task-notes.txt").waitFor({ timeout: 2500 }));
      await page.screenshot({ path: path.join(output, width + "-chat.png"), animations: "disabled" });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await input.press("Enter");
      await page.waitForFunction(() => window.panelReply?.taskThreadId === "original");
      await check("only original chat receives attachment", async () => {
        assert.deepEqual(await page.evaluate(() => window.panelReply.artifactIds), ["fixture-attachment"]);
        await chat.getByText("task-notes.txt").waitFor({ state: "detached", timeout: 2500 });
        assert.equal(await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))), true);
      });
      await fold.click();
      await page.evaluate(() => window.streamTurn());
      await ask.press("Enter");
      await chat.getByText("Revisando el boletín…").waitFor();
      await check("Stop is scoped, single and retryable", async () => {
        const stop = chat.getByRole("button", { name: "Stop", exact: true });
        await stop.evaluate((button) => {
          button.click();
          button.click();
        });
        await page.waitForFunction(() => window.panelStops?.length);
        assert.equal(await stop.isDisabled(), true);
        assert.deepEqual(await page.evaluate(() => window.panelStops), [
          { botId: "mico", taskThreadId: "original" },
        ]);
        await page.evaluate(() => window.releasePanelStop());
        const error = chat.getByTestId("composer-error");
        await error.waitFor();
        await stop.press("Enter");
        await page.waitForFunction(() => window.panelStops.length === 2);
        await page.evaluate(() => window.releasePanelStop());
        await error.waitFor({ state: "hidden" });
      });
      await page.evaluate(() => {
        document.body.dataset.failChatRefresh = "1";
        window.finishTurn();
      });
      await page.locator('[data-panel-id="1"][data-version="changed"]').waitFor({ state: "attached" });
      await check("transient refresh keeps the chat live", async () => {
        assert.equal(await input.isVisible(), true);
        await chat.getByText("Boletín actualizado.").waitFor({ timeout: 3500 });
      });
      await check("visible new messages and refocus update read state", async () => {
        const reads = () => page.evaluate(() => Number(document.body.dataset.chatReads ?? 0));
        const before = await reads();
        await page.evaluate(() => window.pushChatMessage?.());
        await chat.getByText("Nuevo mensaje visible.").waitFor({ timeout: 2500 });
        await page.waitForFunction(n => Number(document.body.dataset.chatReads) > n, before, { timeout: 2500 });
        const visible = await reads();
        await page.evaluate(() => {
          document.hasFocus = () => false;
          window.pushChatMessage();
        });
        await chat.getByText("Nuevo mensaje al volver.").waitFor({ timeout: 2500 });
        assert.equal(await reads(), visible);
        await page.evaluate(() => {
          document.hasFocus = () => true;
          for (let i = 0; i < 6; i++) window.dispatchEvent(new Event("focus"));
        });
        await page.waitForFunction(n => Number(document.body.dataset.chatReads) > n, visible, { timeout: 2500 });
        assert.equal(await reads(), visible + 1);
      });
      await chat.getByRole("button", { name: "Choose Mico" }).click();
      await page.getByRole("menuitem", { name: "Leo" }).click();
      await input.waitFor();
      assert.equal(await input.inputValue(), "");
      await chat.getByRole("button", { name: "New conversation" }).click();
      await input.fill("New conversation");
      await chat.locator('input[type="file"]').setInputFiles({
        name: "new-notes.txt", mimeType: "text/plain", buffer: Buffer.from("New conversation notes"),
      });
      await chat.getByText("new-notes.txt").waitFor();
      await input.press("Enter");
      await page.waitForFunction(() => window.panelReply?.taskThreadId === "created" && window.panelReply.botId === "other");
      assert.deepEqual(await page.evaluate(() => window.panelReply.artifactIds), ["fixture-attachment"]);
      await fold.click();
      await page.evaluate(() => { document.body.dataset.mismatch = "1"; });
      await action(0, "Request update");
      await chat.getByRole("alert").waitFor();
      assert.equal(await input.count(), 0);
      await page.evaluate(() => { delete document.body.dataset.mismatch; });
      await chat.getByRole("button", { name: "Retry" }).click();
      await input.waitFor();
      await page.goto(base + "?lang=en&missing");
      await action(0, "Talk to its Mico");
      await chat.getByText("This Mico is unavailable.").waitFor();
      assert.equal(await input.count(), 0);
      await fold.click();
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.goto(base + "?empty&dark");
      const field = page.locator('.panel-empty-field[data-settled="true"]');
      await field.waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForFunction(() => {
        const canvas = document.querySelector(".panel-empty-field");
        const box = canvas.getBoundingClientRect();
        const density = Math.min(2, devicePixelRatio);
        return (
          canvas.width === Math.round(box.width * density) &&
          canvas.height === Math.round(box.height * density)
        );
      });
      const art = await page.locator(".panel-empty-art").boundingBox();
      const artwork = async () => {
        await field.waitFor();
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        return (await page.screenshot({ clip: art, animations: "disabled" })).toString("base64");
      };
      const topics = page.locator(".panel-suggestions").getByRole("button");
      assert.equal(await topics.count(), 4);
      const previews = new Set([await artwork()]);
      await page.screenshot({ path: path.join(output, width + "-welcome.png"), animations: "disabled" });
      for (const topic of await topics.all()) {
        assert(
          await topic.evaluate(
            (el) => el.getBoundingClientRect().height >= 44 && el.scrollWidth <= el.clientWidth + 1,
          ),
          "a suggestion must fit its label and have a touch-sized target",
        );
        await topic.focus();
        previews.add(await artwork());
        assert.equal(await topic.getAttribute("data-lit"), "true");
      }
      assert.equal(previews.size, 5, "four distinct previews and the resting scene");
      assert.equal(await chat.isVisible(), false, "previewing a topic must not open a chat");
      assert.equal(await page.locator(".panel-empty-pause").isVisible(), false);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.locator('.panel-empty-field[data-settled="false"]').waitFor();
      await page.getByRole("button", { name: "Pausar animación" }).click();
      await field.waitFor();
      const frozen = await artwork();
      await page.waitForTimeout(300);
      assert.equal(await artwork(), frozen, "a paused scene must not move");
      await page.getByRole("button", { name: "Reanudar animación" }).click();
      await page.locator('.panel-empty-field[data-settled="false"]').waitFor();
      await page.emulateMedia({ reducedMotion: "reduce" });
      const goals = topics.filter({ hasText: "Mis objetivos del mes" });
      if (mobile) await goals.tap();
      else await goals.press("Enter");
      await page.waitForFunction(() => document.querySelector(".rk-composer textarea")?.value.includes("Mis objetivos del mes"));
      assert.equal(await page.evaluate(() => window.panelReply), undefined);
      await input.fill("Prueba de escritura");
      assert.equal(await input.inputValue(), "Prueba de escritura");
      await page.close();
    }
    assert.deepEqual(errors, []);
    assert.equal(regressions.length, 0, regressions.join("\n"));
    console.log("Dashboard chat OK · desktop 1366 and mobile 390 · scoped actions, drafts and files, refresh recovery, read on focus");
  } else if(process.argv.includes("--sync-only")){
    const rows=new Map();
    async function device(width){
      const page=await browser.newPage({viewport:{width,height:850},reducedMotion:"reduce"});
      page.on("pageerror",error=>errors.push(error.message));
      await page.addInitScript(data=>{window.panelFiles=data;},files);
      await page.exposeFunction("syncFixture",(key,write)=>{
        const row=rows.get(key)??{revision:0,value:null};
        if(!write||row.revision!==write.revision)return {...row,conflict:!!write};
        const next={revision:row.revision+1,value:write.value,conflict:false};
        rows.set(key,next);return next;
      });
      await page.goto(base+"?report=5&lang=en");
      await page.getByRole("textbox").waitFor();
      return page;
    }
    const left=await device(1366),right=await device(390);
    const field=page=>page.getByRole("textbox");
    const flush=page=>page.evaluate(()=>window.dispatchEvent(new Event("online")));
    await field(left).fill("First device");
    await flush(left);
    await left.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.endsWith(":pending")));
    await field(right).fill("Second device");
    await right.getByRole("button",{name:"Apply my changes"}).waitFor();
    assert.equal(await field(right).inputValue(),"Second device");
    await right.screenshot({path:path.join(output,"390-conflict.png")});
    await right.getByRole("button",{name:"Apply my changes"}).press("Enter");
    await right.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.endsWith(":pending")));
    await flush(left);
    await left.waitForFunction(()=>document.querySelector("textarea")?.value==="Second device");
    await left.evaluate(()=>document.body.dataset.offline="1");
    await field(left).fill("Saved offline");
    await left.getByRole("button",{name:"Retry sync"}).waitFor();
    await left.reload();
    await left.waitForFunction(()=>document.querySelector("textarea")?.value==="Saved offline"&&!Object.keys(localStorage).some(k=>k.endsWith(":pending")));
    await flush(right);
    await right.waitForFunction(()=>document.querySelector("textarea")?.value==="Saved offline");
    await left.getByRole("tab").first().click();
    await left.locator('[data-panel-id="1"]').getByRole("button",{name:"More options"}).press("Enter");
    await left.getByRole("menuitem",{name:"Set as main card"}).click();
    await left.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.endsWith(":pending")));
    await flush(right);
    await right.getByRole("tab").first().click();
    await right.locator('[data-panel-id="1"]:first-child').waitFor();
    assert.deepEqual(errors,[]);
    console.log("Dashboard sync OK · separate contexts, conflict, offline reload, main card");
  }else{
  const hardOnly = process.argv.includes("--hard-data");
  for (const [width, theme] of hardOnly
    ? []
    : [
        [1366, "light"],
        [390, "light"],
        [820, "light"],
        [820, "dark"],
        [1366, "dark"],
        [390, "dark"],
      ]) {
    const reduced = width === 390;
    const page = await browser.newPage({
      viewport: { width, height: 850 },
      hasTouch: reduced,
      reducedMotion: reduced ? "reduce" : "no-preference",
    });
    page.on("pageerror", (e) => {
      console.error(e);
      errors.push(e.message);
    });
    await page.addInitScript((data) => (window.newsletter = data), newsletter);
    const url = base + "?newsletter" + (theme === "dark" ? "&dark" : "");
    const snap = async (label) => {
      await page.evaluate(() => document.fonts.ready);
      await page.locator("canvas[data-settled=true]").first().waitFor({ timeout: 10000 });
      assert(
        await page.locator(".panel-scroll").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        label,
      );
      await page.screenshot({
        path: path.join(output, width + "-" + theme + "-" + label + ".png"),
      });
    };
    await page.goto(url);
    const hero = page.locator('[data-panel-id="0"]');
    await hero.waitFor({ timeout: 90000 });
    await hero.locator("canvas").waitFor();
    const animated = await hero
      .locator(".panel-line")
      .evaluate((el) => getComputedStyle(el).animationName);
    assert.equal(animated, reduced ? "none" : "panel-draw");
    if (!reduced) {
      await hero.locator(".panel-line").evaluate(async (el) => {
        const animation = el.getAnimations()[0];
        if (animation) await animation.ready;
      });
      await page.waitForTimeout(390);
      await page.screenshot({
        path: path.join(output, width + "-" + theme + "-motion.png"),
      });
    }
    await snap("cards");
    const start = hero.getByRole("slider", { name: "Inicio del intervalo" });
    const end = hero.getByRole("slider", { name: "Fin del intervalo" });
    const bounds = async () => [Number(await start.inputValue()), Number(await end.inputValue())];
    assert.deepEqual(await bounds(), [9, 13]);
    await hero.getByRole("button", { name: "Ver datos" }).click();
    const values = (await hero.locator("tbody td").allTextContents()).map(Number);
    await hero.getByRole("button", { name: "Ver gráfico" }).click();
    async function verifyStats() {
      const [a, b] = await bounds();
      const selected = values.slice(a, b + 1);
      const expected = [
        selected.at(-1) - selected[0],
        selected.reduce((sum, v) => sum + v, 0) / selected.length,
        Math.max(...selected),
      ];
      const actual = await hero.locator(".panel-stats dd").allTextContents();
      assert.deepEqual(
        actual,
        expected.map((v) =>
          new Intl.NumberFormat("es", { maximumSignificantDigits: 15 }).format(v),
        ),
      );
      const highlight = await hero.locator(".panel-window").boundingBox();
      const thumbs = await hero.locator("[data-slot='range-thumb']").evaluateAll((nodes) =>
        nodes.map((n) => {
          const r = n.getBoundingClientRect();
          return r.x + r.width / 2;
        }),
      );
      assert(
        Math.abs(highlight.x - thumbs[0]) < 1.5 &&
          Math.abs(highlight.x + highlight.width - thumbs[1]) < 1.5,
      );
    }
    await start.press("Home");
    await verifyStats();
    await end.press("End");
    await start.press("Escape");
    assert.deepEqual(await bounds(), [9, 13]);
    const pan = await hero.locator("[data-slot='range-pan']").boundingBox();
    const rail = await hero.locator(".panel-rail").boundingBox();
    const cx = pan.x + pan.width / 2,
      cy = pan.y + 22;
    async function slide(x, y, dx) {
      if (reduced) {
        const touch = await page.context().newCDPSession(page);
        for (const [type, points] of [
          ["touchStart", [{ x, y }]],
          ["touchMove", [{ x: x + dx, y }]],
          ["touchEnd", []],
        ])
          await touch.send("Input.dispatchTouchEvent", {
            type,
            touchPoints: points,
          });
        await touch.detach();
      } else {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y, { steps: 6 });
        await page.mouse.up();
      }
    }
    await slide(cx, cy, (-rail.width * 3) / 13);
    assert.deepEqual(await bounds(), [6, 10]);
    await verifyStats();
    const thumb = await hero.locator("[data-slot='range-thumb']").first().boundingBox();
    await slide(thumb.x + thumb.width / 2, cy, (-rail.width * 2) / 13);
    assert.deepEqual(await bounds(), [4, 10]);
    await verifyStats();
    await snap("window");
    const expand = hero.getByRole("button", { name: "Ampliar", exact: true });
    await expand.click();
    const dialog = page.getByRole("dialog");
    assert.equal(
      await dialog.getByRole("slider", { name: "Inicio del intervalo" }).inputValue(),
      "4",
    );
    await dialog.getByRole("button", { name: "Ver datos" }).click();
    assert.equal(await dialog.locator("tbody tr").count(), 14);
    await dialog.getByRole("button", { name: "Ver gráfico" }).click();
    await dialog.locator("canvas[data-settled=true]").waitFor();
    await snap("explorer");
    assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert(await expand.evaluate((el) => el === document.activeElement));
    const segments = await page
      .locator('[data-panel-id="4"] .panel-arc')
      .evaluateAll((arcs) =>
        arcs.map((arc) => arc.getAttribute("stroke-dasharray").split(" ").map(Number)),
      );
    assert.equal(segments.length, 4);
    for (const [i, [length, gap]] of segments.entries())
      assert.equal(Math.round((100 * (length + 2)) / gap), [46, 31, 15, 8][i]);
    const categoryCard = page.locator('[data-panel-id="4"]');
    await categoryCard.getByRole("button", { name: "Ampliar", exact: true }).click();
    await dialog.getByRole("button", { name: "Buscador", exact: true }).click();
    assert.deepEqual(
      await dialog
        .locator(".panel-arc")
        .evaluateAll((arcs) => arcs.map((a) => Number(a.getAttribute("opacity")))),
      [1, 0.2, 0.2, 0.2],
    );
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await hero.scrollIntoViewIfNeeded();
    const plot = hero.locator(".panel-chart");
    const box = await plot.boundingBox();
    await page.mouse.move(box.x + box.width * 0.47, box.y + box.height * 0.47);
    assert.equal(await hero.locator(".panel-cursor").getAttribute("aria-valuenow"), "7");
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    await snap("cursor");
    await page.mouse.move(0, 0);
    if (reduced) {
      await page
        .locator('[data-panel-id="4"]')
        .evaluate((el) => el.scrollIntoView({ block: "start" }));
      await page.screenshot({
        path: path.join(output, width + "-" + theme + "-metrics.png"),
      });
    }
    await page.locator(".panel-scroll").evaluate((el) => (el.scrollTop = el.scrollHeight));
    await page.locator('[data-panel-id="10"][data-entered]').waitFor();
    await page.screenshot({
      path: path.join(output, width + "-" + theme + "-detail.png"),
      animations: "disabled",
    });
    await page.getByRole("tab", { name: /Semana del/ }).click();
    await page.locator(".panel-report").waitFor();
    await snap("report");
    await page.goto(url + "&empty");
    await page.locator(".panel-empty").waitFor();
    // The scene keeps moving until it is paused or motion is reduced.
    if (!reduced) await page.getByRole("button", { name: "Pausar animación" }).click();
    await snap("empty");
    const suggestion = page.getByRole("button", { name: "Mis objetivos del mes" });
    await suggestion.focus();
    await suggestion.press("Enter");
    await page.waitForFunction(() => document.querySelector(".rk-composer textarea")?.value.includes("Mis objetivos del mes"));
    assert.match(
      await page.evaluate(() => localStorage.getItem("mycellios.composerDraft.bot:mico")),
      /Mis objetivos del mes/,
    );
    assert.equal(await page.evaluate(() => window.panelReply), undefined);
    await page.close();
  }
  for (const width of hardOnly ? [] : [1366, 820, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: 850 },
      hasTouch: width === 390,
      reducedMotion: width === 390 ? "reduce" : "no-preference",
    });
    page.on("pageerror", (error) => {
      console.error(error.message);
      errors.push(error.message);
    });
    await page.addInitScript((value) => {
      if (window !== window.top) return;
      window.panelFiles = value;
      if (!localStorage.getItem("mycellios.dashboard:fixture"))
        localStorage.setItem(
          "mycellios.dashboard:fixture",
          JSON.stringify({
            order: value.map((_, i) => String(i)),
            sizes: {},
            tabs: [],
            closed: [],
          }),
        );
    }, files);
    const capture = async (label) => {
      await page.evaluate(() => document.fonts.ready);
      assert(
        await page.evaluate(() =>
          [document.documentElement, document.querySelector(".panel-scroll")].every(
            (el) => el.scrollWidth <= el.clientWidth + 1,
          ),
        ),
        label,
      );
      await page.screenshot({
        path: path.join(output, width + "-" + label + ".png"),
        animations: "disabled",
      });
    };
    await page.goto(width === 820 ? base + "?dark" : base);
    await page.locator("[data-panel-id]").first().waitFor({ timeout: 90000 });
    await page.getByRole("tab", { name: "Informe semanal" }).waitFor();
    assert.equal(
      await page
        .locator(".panel-grid")
        .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(" ").length),
      width === 390 ? 2 : 4,
    );
    await page.locator(".panel-card .panel-chart").nth(20).waitFor();
    assert.equal(await page.locator(".panel-card .panel-chart").count(), 21);
    await capture("cards");
    const chart = page.locator('[data-panel-id="0"]');
    await chart.locator(".panel-cursor").press("Home");
    assert.equal(await chart.locator(".panel-cursor").getAttribute("aria-valuenow"), "1");
    await chart.getByRole("button", { name: "Ver datos" }).click();
    await chart.getByRole("table").waitFor();
    await chart.getByRole("button", { name: "Ver gráfico" }).click();
    const live = page.locator('[data-panel-id="4"]');
    await live.getByRole("button", { name: "Actualizar", exact: true }).click();
    await live.getByText("19", { exact: true }).waitFor();
    await page.evaluate(() => (document.body.dataset.fail = "1"));
    await live.getByRole("button", { name: "Actualizar", exact: true }).click();
    await live.getByRole("alert").waitFor();
    await live.getByText("19", { exact: true }).waitFor();
    await page.evaluate(() => delete document.body.dataset.fail);
    const first = page.locator("[data-panel-id]").first();
    if (width === 1366) {
      await first.locator(".panel-drag").dragTo(page.locator('[data-panel-id="1"]'));
      await page.locator('[data-panel-id="1"]:first-child').waitFor({ timeout: 5000 });
      await first.locator(".panel-drag").press("ArrowRight");
      await page.locator('[data-panel-id="0"]:first-child').waitFor({ timeout: 5000 });
    }
    const more = first.getByRole("button", { name: "Más opciones" });
    if (width === 390) await more.tap();
    else await more.click();
    await page.getByRole("menuitem", { name: "Mover después" }).click();
    await page.locator('[data-panel-id="1"]:first-child').waitFor();
    await first.getByRole("button", { name: "Cambiar tamaño" }).press("Enter");
    await page.locator('[data-panel-id="1"][data-size="4x4"]').waitFor();
    await first.locator(".panel-resize").press("ArrowLeft");
    await page.locator('[data-panel-id="1"][data-size="2x4"]').waitFor();
    await page.locator('[data-panel-id="1"]').getByRole("button",{name:"Más opciones"}).press("Enter");
    await page.getByRole("menuitem",{name:"Actualización programada"}).click();
    await page.getByRole("button", { name: "Rutina existente" }).press("Enter");
    await page.getByRole("button", { name: "Resumen de lecturas" }).waitFor();
    await page.getByRole("button", { name: "Consulta de API" }).press("Enter");
    await page.getByRole("button",{name:/get_count/}).click();
    await page.getByLabel("Campo numérico").fill("counts.0.total");
    await capture("schedule");
    await page.getByRole("button",{name:"Autorizar consultas periódicas"}).press("Enter");
    await page.waitForFunction(()=>window.scheduled?.source?.minutes===30);
    await page.getByRole("tab", { name: "Informe semanal" }).click();
    const openSchedule = async () => {
      const more = page.locator(".panel-masthead").getByRole("button", { name: "Más opciones" });
      if (width === 390) await more.tap();
      else await more.press("Enter");
      await page.getByRole("menuitem", { name: "Actualización programada" }).press("Enter");
    };
    await openSchedule();
    const dialog = page.getByRole("dialog");
    const selectRoutine = dialog.getByRole("button", { name: /Resumen de lecturas/ });
    await selectRoutine.press("Space");
    assert.equal(await selectRoutine.getAttribute("aria-pressed"), "true");
    await dialog.getByText(/podrá actualizar «Informe semanal»/).waitFor();
    assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await capture("routine");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    assert(await dialog.getByRole("button", { name: "Vincular rutina" }).evaluate(el => el === document.activeElement));
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.routineChange?.routineId === "weekly" && window.routineChange.familyId === "5");
    await openSchedule();
    await dialog.getByText(/Última actualización de la tarjeta/).waitFor();
    await capture("linked");
    await dialog.getByRole("button", { name: "Desvincular" }).press("Enter");
    await page.waitForFunction(() => window.routineChange?.unlink === "link");
    await openSchedule();
    await selectRoutine.waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.getByRole("tab", { name: "Informe semanal" }).press("Delete");
    await page.getByRole("button", { name: "Reabrir pestaña" }).click();
    await page.getByRole("menuitem", { name: "Informe semanal" }).click();
    await page.locator(".panel-masthead .panel-cursor").waitFor();
    await page.getByRole("button", { name: "Revisar el índice" }).click();
    await page.getByRole("textbox").fill("Antes del viernes");
    await page.reload();
    await page.getByRole("textbox").waitFor();
    assert.equal(await page.getByRole("textbox").inputValue(), "Antes del viernes");
    await page.getByRole("button", { name: "Compartir", exact: true }).waitFor();
    await page.getByRole("button",{name:"Compartir",exact:true}).press("Enter");
    await page.locator('input[type=password]').fill("synthetic-password");
    await page.getByRole("dialog").locator("button").filter({hasText:/Crear/}).click();
    await page.getByText("Se necesita la contraseña en cada visita.").waitFor();
    await capture("protected");
    await page.getByRole("button",{name:"Quitar contraseña"}).click();
    await page.getByRole("button",{name:"Confirmar eliminación"}).click();
    await page.getByRole("button",{name:"Establecer contraseña"}).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({state:"hidden"});
    await page.locator(".panel-section").getByRole("button", { name: "Añadir comentario" }).click();
    await page.locator("#panel-note-0").fill("Comparar semanas");
    await page.goto(base + "?report=5&next");
    await page.getByText(/Hay comentarios/).waitFor();
    assert.equal(await page.locator("#panel-note-0").inputValue(), "Comparar semanas");
    await capture("report");
    await page.getByRole("button", { name: "Enviar comentarios" }).click();
    await page.getByText("Comentarios enviados", { exact: true }).waitFor();
    const sent = await page.evaluate(() => window.panelReply);
    assert.equal(sent.taskThreadId, "original");
    assert.equal(sent.botId, "mico");
    assert.match(sent.text, /Revisar el índice[\s\S]*Comparar semanas\nAntes del viernes/);
    await page.getByRole("tab", { name: "Edición de enero" }).click();
    await page.frameLocator("iframe").getByText("Calendario").waitFor();
    assert.equal(await page.locator("iframe").getAttribute("sandbox"), "");
    await page.goto(base + "?empty&lang=en");
    await page.getByRole("button", { name: "Ask Mico" }).waitFor();
    await capture("empty");
    await page.goto(base + "?loading");
    await page.locator(".panel-stage-skeleton").waitFor();
    await capture("loading");
    await page.goto(base + "?error");
    await page.getByRole("alert").waitFor();
    await capture("error");
    await page.close();
  }
  // Sparse signed observations, grouped bars, long labels and zoom share the same data axis.
  const hardPoints = Array.from({ length: 30 }, (_, i) => ({
    label: "Diciembre · observación " + (i + 1),
    value: i === 29 ? 123456789.125 : i >= 20 ? null : i - 13.25,
  }));
  const hardChart = {
    kind: "chart",
    style: "mixed",
    name: "Variación neta",
    unit: "kg",
    points: hardPoints,
    series: [
      {
        name: "Previsión",
        style: "line",
        points: hardPoints.map((p, i) => ({ ...p, value: i })),
      },
    ],
  };
  const sparse = dashboardSnapshot({
    key: "variacion",
    title: "Balance mensual",
    content: hardChart,
  }).toString("base64");
  const page = await browser.newPage({
    viewport: { width: 390, height: 850 },
    reducedMotion: "reduce",
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((data) => (window.panelFiles = [data]), sparse);
  await page.goto(base);
  const hard = page.locator(".panel-card");
  await hard.locator("[data-slot='range-thumb']").first().waitFor();
  assert.deepEqual(await hard.locator(".panel-stats dd").allTextContents(), ["—", "—", "—"]);
  await hard.locator(".panel-stats").getByText("Variación neta").waitFor();
  const zoomIn = hard.locator("figcaption button").last();
  await zoomIn.click();
  const hardStart = hard.getByRole("slider", { name: "Inicio del intervalo" });
  await hardStart.press("Home");
  const barCenters = await hard.locator(".panel-bar").evaluateAll((bars) =>
    [bars[0], bars.at(-1)].map((bar) => {
      const r = bar.getBoundingClientRect();
      return r.x + r.width / 2;
    }),
  );
  const edges = await hard.locator("[data-slot='range-thumb']").evaluateAll((thumbs) =>
    thumbs.map((t) => {
      const r = t.getBoundingClientRect();
      return r.x + r.width / 2;
    }),
  );
  assert(
    edges.every((v, i) => Math.abs(v - barCenters[i]) < 1.5),
    "zoomed thumb aligns with bar center",
  );
  const observations = hardPoints.flatMap((p) => (p.value === null ? [] : [p.value]));
  const hardNumbers = [
    observations.at(-1) - observations[0],
    observations.reduce((a, b) => a + b, 0) / observations.length,
    Math.max(...observations),
  ];
  assert.deepEqual(
    await hard.locator(".panel-stats dd").allTextContents(),
    hardNumbers.map(
      (v) => new Intl.NumberFormat("es", { maximumSignificantDigits: 15 }).format(v) + " kg",
    ),
  );
  assert(
    await hard.locator(".panel-figure").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
  );
  for (const number of await hard.locator(".panel-reading strong,.panel-stats dd").all()) {
    assert.equal(
      await number.evaluate((el) => {
        const r = document.createRange();
        r.selectNodeContents(el);
        return r.getClientRects().length;
      }),
      1,
      "complete number on one line",
    );
  }
  await page.screenshot({ path: path.join(output, "390-hard-zoom.png") });
  // The header no longer has a manual refresh button. Returning to the tab
  // refreshes the listing and must keep the last successful chart on failure.
  assert.equal(await page.getByRole("button", { name: "Actualizar", exact: true }).count(), 0);
  await page.evaluate(() => {
    document.body.dataset.listFail = "1";
    // Query's focus listener is on window. A real visibilitychange bubbles from document.
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  });
  // Require the focus refresh, not the next 30-second polling cycle.
  await page.getByRole("alert").waitFor({ timeout: 5000 });
  assert.equal(
    await hard.locator(".panel-stats dd").last().textContent(),
    new Intl.NumberFormat("es", { maximumSignificantDigits: 15 }).format(
      Math.max(...observations),
    ) + " kg",
  );
  await page.close();
  assert.deepEqual(errors, []);
  console.log(
    hardOnly ? "Dashboard OK · datos extremos a 390" : "Dashboard OK · 1366 / 820 / 390",
    output,
  );
  }
} finally {
  await browser?.close();
  await server.close();
}
