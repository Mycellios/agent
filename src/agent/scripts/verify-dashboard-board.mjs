// Called by verify-dashboard-ui.mjs --board-only with the real workspace and synthetic RPC.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";

function reports(snapshot) {
  const sales = {
    name: "sales",
    columns: ["Mes", "Región", "Ventas"],
    rows: [
      ["Enero", "Norte", 24],
      ["Febrero", "Sur", 36],
      ["Marzo", "Norte", 18],
      ...Array.from({ length: 18 }, (_, i) => [i === 0 ? "=1+1" : "Semana " + (i + 1), "Este", 1]),
    ],
  };
  const order = { dataset: sales.name, field: "Ventas", unit: "€" };
  const monthly = {
    name: "monthly",
    columns: ["Mes", "Región", "Ingresos", "Previsión", "Tienda", "Web", "Referencia"],
    rows: [
      ["Enero", "Norte", 60, 55, 30, 30, "id-01"],
      ["Febrero", "Norte", 90, 80, 60, 30, "id-02"],
      ["Marzo", "Norte", 80, 85, 45, 35, "id-03"],
      ["Abril", "Norte", 120, 100, 70, 50, "id-04"],
      ["Abril", "Sur", 40, 80, 50, -10, "id-05"],
    ],
  };
  const goals = {
    name: "goals",
    columns: ["Región", "Canal", "Ingresos", "Meta"],
    rows: [
      ["Norte", "Tienda", 205, 250],
      ["Norte", "Web", 145, 140],
      ["Sur", "Tienda", 50, 75],
    ],
  };
  const measure = { dataset: monthly.name, field: "Ingresos", unit: "€" };
  return [
    snapshot("sales", "Ventas por región", "## Resumen\nCompara los resultados por región.", {
      datasets: [sales],
      filters: ["Región"],
      widgets: [
        { ...order, kind: "metric", title: "Ingresos" },
        { kind: "metric", title: "Pedidos", dataset: sales.name, aggregate: "count" },
        { ...order, kind: "metric", title: "Mayor venta", aggregate: "max" },
        { ...order, kind: "progress", title: "Objetivo anual", target: 120 },
        { ...order, kind: "chart", title: "Ventas por región", groupBy: "Región", style: "bars" },
        {
          kind: "chart",
          title: "Pedidos por región",
          dataset: sales.name,
          groupBy: "Región",
          aggregate: "count",
          style: "pie",
        },
        { kind: "table", title: "Detalle de ventas", dataset: sales.name },
      ],
    }),
    snapshot(
      "summary",
      "Resumen mensual",
      "|Mes|Ventas|\n|---|---|\n|Enero|12|\n|Febrero|34|\n\n## Resumen\nDetalle mensual.",
    ),
    snapshot(
      "goals",
      "Seguimiento comercial",
      "## Próximos pasos\nRevisar los canales por debajo del objetivo.",
      {
        theme: "forest",
        datasets: [monthly, goals],
        filters: ["Región", "Mes"],
        filterOptions: [
          { field: "Región", label: "Zona", initial: "Norte" },
          { field: "Mes", mode: "search" },
        ],
        widgets: [
          {
            ...measure,
            kind: "metric",
            title: "Ingresos",
            compareField: "Previsión",
            decimals: 2,
            changeLabel: "Frente al plan",
          },
          {
            ...measure,
            kind: "metric",
            title: "Último mes",
            compare: "previous",
            groupBy: "Mes",
            changeLabel: "Mes anterior",
          },
          {
            kind: "text",
            title: "Lectura del informe",
            dataset: monthly.name,
            width: "half",
            body: "Compara cada mes con la previsión y revisa el avance de cada canal.",
            caption: "Importes en euros",
          },
          {
            ...measure,
            kind: "chart",
            title: "Evolución mensual",
            style: "line",
            groupBy: "Mes",
            extraFields: ["Previsión"],
            width: "half",
          },
          {
            ...measure,
            kind: "chart",
            title: "Canales de venta",
            style: "bars",
            field: "Tienda",
            groupBy: "Mes",
            extraFields: ["Web"],
            horizontal: true,
            stacked: true,
            width: "half",
          },
          {
            kind: "progress",
            title: "Metas por canal",
            dataset: goals.name,
            field: "Ingresos",
            labelField: "Canal",
            targetField: "Meta",
            unit: "€",
            width: "half",
          },
          {
            kind: "table",
            title: "Mejores meses",
            dataset: monthly.name,
            columns: ["Mes", "Ingresos"],
            sortBy: "Ingresos",
            descending: true,
            limit: 2,
            width: "half",
          },
        ],
      },
    ),
  ];
}

function formattedReport(snapshot) {
  const dataset = "traffic";
  const money = { dataset, format: "currency", currency: "EUR", field: "Importe", decimals: 2 };
  const ratio = { dataset, format: "percent", field: "Tasa", decimals: 1, aggregate: "last" };
  return snapshot("traffic", "Resultados web", "## Tendencia\nEvolución por periodo.", {
    theme: "indigo",
    datasets: [
      {
        name: dataset,
        columns: ["Mes", "Importe", "Tasa", "Visitas"],
        rows: [
          ["Abril", 90, 0.16, 20000],
          ["Mayo", 160.25, 0.215, 40000],
        ],
      },
    ],
    filters: ["Mes"],
    widgets: [
      { ...money, kind: "metric", title: "Ingresos", compare: "previous" },
      { ...ratio, kind: "metric", title: "Conversión" },
      { dataset, field: "Visitas", format: "compact", kind: "metric", title: "Visitas" },
      { ...ratio, kind: "progress", title: "Objetivo", target: 0.25 },
      { ...money, kind: "chart", title: "Ingresos por mes", style: "bars", groupBy: "Mes" },
      { ...ratio, kind: "chart", title: "Conversión por mes", style: "line", groupBy: "Mes" },
      { dataset, kind: "table", title: "Desglose" },
    ],
  });
}

async function downloadCsv(page, board) {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    board.getByRole("button", { name: /CSV/ }).click(),
  ]);
  return readFile(await file.path(), "utf8");
}

async function printView(page, output, name, mobile) {
  await page.evaluate(() => {
    window.printedBoard = false;
    window.print = () => {
      window.printedBoard = true;
    };
  });
  const more = page.locator(".panel-masthead").getByRole("button", { name: "Más opciones" });
  if (mobile) await more.tap();
  else await more.press("Enter");
  const item = page.getByRole("menuitem", { name: "Imprimir vista o guardar en PDF" });
  if (mobile) await item.tap();
  else await item.press("Enter");
  await page.waitForFunction(() => window.printedBoard);
  const sheet = page.locator("body > .board-print");
  await page.emulateMedia({ media: "print" });
  await sheet.waitFor();
  assert.equal(await page.locator(".dashboard-board").isVisible(), false);
  const result = {
    text: await page.locator("body").innerText(),
    rows: await sheet.locator('[data-kind="table"] tbody tr').allInnerTexts(),
    charts: await sheet.locator("figure figcaption").count(),
  };
  assert.doesNotMatch(
    result.text,
    /Más opciones|Pedir al Mico|Compartir|Borrar filtros|Enviar comentarios/,
  );
  if (!mobile) {
    const pdf = await page.pdf({
      path: path.join(output, name + ".pdf"),
      format: "A4",
      printBackground: false,
      margin: { top: "12mm", bottom: "12mm", left: "14mm", right: "14mm" },
    });
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  }
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  await page.emulateMedia({ media: "screen" });
  await sheet.waitFor({ state: "detached" });
  assert.equal(await more.isVisible(), true);
  return result;
}

export async function verifyDashboardBoard({ browser, base, output, dashboardSnapshot }) {
  const snapshot = (key, title, body, board) =>
    dashboardSnapshot({ key, title, content: { kind: "markdown", body, board } }).toString(
      "base64",
    );
  const files = { standard: reports(snapshot), formatted: [formattedReport(snapshot)] };
  const errors = [];
  for (const width of [1366, 390]) {
    const mobile = width === 390;
    const page = await browser.newPage({
      viewport: { width, height: 900 },
      hasTouch: mobile,
      deviceScaleFactor: mobile ? 2 : 1,
      reducedMotion: "reduce",
    });
    page.on("pageerror", (error) => {
      errors.push(error.message);
      console.error(error.message);
    });
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === new URL(base).origin
        ? route.continue()
        : route.abort(),
    );
    await page.addInitScript((data) => {
      window.panelFiles = new URLSearchParams(location.search).has("formats")
        ? data.formatted
        : data.standard;
    }, files);
    page.setDefaultNavigationTimeout(150_000);
    const board = page.locator(".dashboard-board");
    const metric = board.locator(".board-value").first();
    const capture = async (label) => {
      await page.evaluate(() => document.fonts.ready);
      await page.waitForFunction(
        (touch) => {
          const active = document.querySelector('.panel-tabs [role=tab][aria-selected="true"]');
          if (!active) return false;
          const scroll = active.closest(".panel-tabs").getBoundingClientRect();
          const button = active.getBoundingClientRect();
          const marker = getComputedStyle(active.parentElement, "::before");
          return (
            (!touch || button.height >= 44) &&
            button.top >= scroll.top - 1 &&
            button.bottom <= scroll.bottom + 1 &&
            Math.abs(Number.parseFloat(marker.left) - active.offsetLeft) <= 1 &&
            Math.abs(Number.parseFloat(marker.width) - button.width) <= 1 &&
            Math.abs(Number.parseFloat(marker.height) - button.height) <= 1
          );
        },
        mobile,
        { timeout: 5000 },
      );
      await page.screenshot({
        path: path.join(output, width + "-" + label + ".png"),
        animations: "disabled",
      });
      assert.ok(
        await page.locator(".panel-scroll").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        label,
      );
      assert.ok(await board.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), label);
    };
    const theme = mobile ? "" : "&dark";
    await page.goto(base + "?report=0&lang=es" + theme);
    await metric.waitFor({ timeout: 90_000 });
    assert.equal(await metric.textContent(), "96 €");
    assert.equal(await board.getAttribute("data-board-theme"), null);
    await capture("board");
    const allCsv = await downloadCsv(page, board);
    assert.ok(allCsv.includes("'=1+1") && allCsv.includes("Semana 18"));
    if (!mobile) {
      const allRows = await printView(page, output, "all-pages", mobile);
      assert.equal(allRows.rows.length, 21);
      assert.match(allRows.rows.at(-1), /Semana 18/);
      assert.equal(allRows.charts, 2);
    }
    await board.getByRole("button", { name: "Página siguiente" }).press("Enter");
    assert.equal(await board.locator("tbody tr").count(), 1);
    await board.locator(".board-filter-trigger").click();
    await page.getByRole("option", { name: "Norte" }).click();
    await page.waitForFunction(
      () => document.querySelector(".board-value")?.textContent === "42 €",
    );
    assert.equal(await board.locator("tbody tr").count(), 2);
    const share = page.locator(".panel-masthead").getByRole("button", { name: "Compartir" });
    if (mobile) await share.tap();
    else await share.press("Enter");
    const sharing = page.getByRole("dialog", { name: "Enlace para compartir" });
    await sharing.getByText(/sin tus filtros/).waitFor();
    await sharing.getByRole("button", { name: "Crear enlace" }).waitFor();
    await page.keyboard.press("Escape");
    await sharing.waitFor({ state: "hidden" });
    assert.equal(await metric.textContent(), "42 €");
    await board.locator(".board-sort").last().press("Enter");
    assert.ok((await board.locator("tbody tr").first().textContent()).includes("Marzo"));
    const csv = await downloadCsv(page, board);
    assert.ok(
      csv.includes("Norte") && !csv.includes("Sur") && csv.indexOf("Marzo") < csv.indexOf("Enero"),
    );
    const sorted = await printView(page, output, "ordered", mobile);
    assert.equal(sorted.rows.length, 2);
    assert.match(sorted.rows[0], /Marzo.*Norte/);
    assert.doesNotMatch(sorted.text, /Febrero|Sur|Semana 18/);
    const search = board.getByRole("searchbox", { name: "Buscar en los datos del panel" });
    await search.fill("enero");
    assert.equal(await metric.textContent(), "24 €");
    await search.fill("no-match");
    await board.locator(".board-empty").waitFor();
    await board.locator(".board-clear").click();
    assert.equal(await metric.textContent(), "96 €");

    // Earlier versions can produce a plain Markdown table. Keep its local search across tabs.
    await page.getByRole("tab", { name: "Resumen mensual" }).click();
    await page.locator('[data-version="1"] .board-value').first().waitFor();
    assert.equal(await metric.textContent(), "46");
    assert.equal(await page.locator(".panel-report table").count(), 1);
    await search.fill("febrero");
    assert.equal(await metric.textContent(), "34");
    await page.getByRole("tab", { name: "Seguimiento comercial" }).click();
    await page.locator('[data-version="2"] .board-value').first().waitFor();
    assert.equal(await board.getAttribute("data-board-theme"), "forest");
    await capture("goals");
    assert.equal(await metric.textContent(), "350,00 €");
    assert.match(await board.locator(".board-change-values").first().innerText(), /\+30,00 €/);
    const lastChange = board.locator(".board-change-values").last();
    assert.match(await lastChange.innerText(), /\+50\s*%/);
    assert.equal(await board.getByRole("progressbar").count(), 2);
    assert.equal(await board.getByRole("progressbar").last().getAttribute("max"), "140");
    assert.equal(
      await board.getByRole("progressbar").last().getAttribute("aria-valuetext"),
      "145 €",
    );
    const table = board.locator(".board-table");
    assert.deepEqual(await table.locator("thead th").allTextContents(), ["Mes", "Ingresos"]);
    assert.deepEqual(await table.locator("tbody td").allTextContents(), [
      "Abril",
      "120",
      "Febrero",
      "90",
    ]);
    const selected = await downloadCsv(page, board);
    assert.ok(!/Referencia|id-0|Enero|Marzo|Previsión/.test(selected));
    const printed = await printView(page, output, "monthly", mobile);
    assert.equal(printed.charts, 2);
    assert.equal(printed.rows.length, 2);
    assert.match(printed.text, /Zona.*Norte/);
    assert.match(printed.text, /350,00/);
    assert.doesNotMatch(printed.text, /Referencia|id-0|Sur/);
    assert.match(printed.rows[0], /Abril.*120/);
    const chart = board.locator('[data-kind="chart"]').first();
    const cursor = chart.getByRole("slider").first();
    const header = await chart.locator("h3").boundingBox();
    const expand = await chart.getByRole("button", { name: "Ampliar" }).boundingBox();
    assert.ok(expand.width >= 44 && expand.height >= 44);
    assert.ok(Math.abs(header.y + header.height / 2 - expand.y - expand.height / 2) < 4);
    await cursor.press("Home");
    assert.match(await cursor.getAttribute("aria-valuetext"), /Enero.*60.*55/);
    await cursor.press("ArrowRight");
    assert.match(await cursor.getAttribute("aria-valuetext"), /Febrero.*90.*80/);
    await chart.getByRole("button", { name: "Ampliar" }).press("Enter");
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    assert.equal(
      await dialog.locator(".panel-explorer-body").getAttribute("data-board-theme"),
      "forest",
    );
    await dialog.getByRole("slider", { name: "Inicio del intervalo" }).press("Home");
    const plot = dialog.locator("svg.panel-chart");
    await plot.locator(".board-line-dashed").waitFor();
    assert.equal(await plot.locator("use[filter]").count(), 0);
    const strokes = await plot
      .locator("path.panel-line[fill='none']:not(mask path), path.board-line-dashed")
      .evaluateAll((paths) => paths.map((path) => getComputedStyle(path).stroke));
    assert.equal(new Set(strokes).size, 2);
    assert.ok(
      await plot
        .locator(".panel-axis text")
        .evaluateAll(
          (labels) => labels.length > 0 && labels.every((label) => label.getBBox().x >= -0.5),
        ),
    );
    if (!mobile) assert.ok((await plot.locator("text").allTextContents()).includes("Febrero"));
    const stats = dialog.locator(".board-series-stat-group");
    assert.deepEqual(await stats.first().locator("dd").allTextContents(), [
      "60 €",
      "87,5 €",
      "120 €",
    ]);
    const second = stats.nth(1);
    if (mobile) {
      assert.equal(await second.isVisible(), false);
      await dialog.locator(".board-series-picker button").tap();
      await page.getByRole("option", { name: "Previsión" }).tap();
      await second.waitFor();
      assert.equal(await stats.first().isVisible(), false);
    }
    assert.equal(await second.isVisible(), true);
    assert.deepEqual(await second.locator("dd").allTextContents(), ["45 €", "80 €", "100 €"]);
    assert.equal(
      await dialog.getByRole("slider", { name: "Inicio del intervalo" }).inputValue(),
      "0",
    );
    await page.screenshot({
      path: path.join(output, width + "-series.png"),
      animations: "disabled",
    });
    await dialog.getByRole("button", { name: "Ver datos" }).click();
    assert.deepEqual(await dialog.locator("thead th").allTextContents(), [
      "Etiqueta",
      "Ingresos",
      "Previsión",
    ]);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    const bars = board.locator(".board-bar-rows");
    await bars.press("Home");
    await bars.press("ArrowDown");
    assert.match(await bars.getAttribute("aria-valuetext"), /Febrero.*60.*30/);
    const last = bars.locator(".board-bar-row").last();
    if (mobile) await last.tap();
    else await last.click();
    assert.match(await bars.getAttribute("aria-valuetext"), /Abril.*70.*50/);
    assert.equal(await last.locator("[data-board-bar]").count(), 2);
    if (mobile) await board.locator(".board-filter-toggle").tap();
    await board.getByRole("searchbox", { name: "Mes" }).fill("bri");
    assert.equal(await metric.textContent(), "120,00 €");
    assert.equal(await board.locator(".board-change").count(), 1);
    assert.equal(await board.getByRole("progressbar").count(), 2);
    await board.locator(".board-clear").click();
    assert.equal(await metric.textContent(), "390,00 €");
    // Two regions contributed in April, so the change is 160 vs 80, not 40 vs 120.
    assert.equal(await board.locator(".board-value").nth(1).textContent(), "160 €");
    assert.match(await lastChange.innerText(), /\+100\s*%/);
    assert.equal(await board.getByRole("progressbar").count(), 3);
    await page.getByRole("tab", { name: "Resumen mensual" }).click();
    await page.locator('[data-version="1"] .board-value').first().waitFor();
    assert.equal(await search.inputValue(), "febrero");
    assert.equal(await metric.textContent(), "34");

    await page.goto(base + "?report=0&lang=es&formats" + theme);
    await metric.waitFor();
    assert.equal(await board.getAttribute("data-board-theme"), "indigo");
    const euro = new Intl.NumberFormat("es", { style: "currency", currency: "EUR" });
    const percent = new Intl.NumberFormat("es", { style: "percent", minimumFractionDigits: 1 });
    const rate = percent.format(0.215);
    assert.equal(await metric.textContent(), euro.format(160.25));
    assert.equal(await board.locator(".board-value").nth(1).textContent(), rate);
    assert.match(await board.locator(".board-value").nth(2).textContent(), /60\s*mil/i);
    assert.match(await board.locator(".board-change-values").innerText(), /\+70,25\s*€/);
    assert.equal(await board.getByRole("progressbar").getAttribute("aria-valuetext"), rate);
    await capture("formats");
    const raw = await downloadCsv(page, board);
    assert.ok(raw.includes("0.215") && raw.includes("160.25") && !/[€%]/.test(raw));
    const figures = await printView(page, output, "formats", mobile);
    assert.match(figures.text, /21,5\s*%/);
    assert.match(figures.text, /160,25\s*€/);
    const rateChart = board.locator('[data-kind="chart"]').last();
    await rateChart.getByRole("button", { name: "Ampliar" }).press("Enter");
    await dialog.waitFor();
    assert.equal(
      await dialog.locator(".panel-explorer-body").getAttribute("data-board-theme"),
      "indigo",
    );
    await dialog.getByRole("button", { name: "Ver datos" }).click();
    assert.match(await dialog.locator("tbody").innerText(), /21,5\s*%/);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });

    await page.goto(base + "?empty&dark&createBoard");
    const create = page.getByRole("button", { name: "Crear panel completo" });
    await create.click();
    const input = page.locator(".rk-composer textarea");
    await page.waitForFunction(() =>
      document.querySelector(".rk-composer textarea")?.value.includes("Crea un panel completo"),
    );
    assert.equal(await input.isEditable(), true);
    const draft = (await input.inputValue()) + " Ventas semanales.";
    await input.fill(draft);
    await page.getByRole("button", { name: "Volver al panel" }).click();
    await create.click();
    await input.waitFor();
    assert.equal(await input.inputValue(), draft);
    assert.equal(await page.evaluate(() => window.panelReply), undefined);
    // The fixture creates three reports at once. Only the third belongs to this submitted run.
    await input.press("Enter");
    await page.waitForFunction(() => window.panelReply && window.streamTurn);
    await page.evaluate(() => window.streamTurn());
    await page.waitForFunction(() => window.finishTurn);
    await page.evaluate(() => window.finishTurn());
    await page.waitForURL((url) => url.searchParams.get("report") === "2", { timeout: 15_000 });
    await page.getByRole("button", { name: "Volver al panel" }).click();
    await metric.waitFor();
    assert.equal(await metric.textContent(), "350,00 €");
    if (!mobile) {
      // Selecting a different report while the Mico works must cancel auto-navigation.
      await page.goto(base + "?report=0&lang=es&createBoard");
      await page.getByRole("button", { name: "Nuevo panel" }).click();
      await page.waitForFunction(() =>
        document.querySelector(".rk-composer textarea")?.value.includes("Crea un panel completo"),
      );
      await input.press("Enter");
      await page.waitForFunction(() => window.panelReply && window.streamTurn);
      await page.evaluate(() => window.streamTurn());
      await page.waitForFunction(() => window.finishTurn);
      await page.getByRole("tab", { name: "Resumen mensual" }).click();
      await page.locator('[data-version="1"] .board-value').first().waitFor();
      await page.evaluate(() => window.finishTurn());
      await page.getByRole("tab", { name: /Seguimiento comercial/ }).waitFor();
      assert.equal(new URL(page.url()).searchParams.get("report"), "1");
      assert.equal(await metric.textContent(), "46");
    }
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log(
    "Dashboard board OK · desktop and mobile, filters, comparisons, goals, charts, CSV, Markdown and editable creation",
  );
}
