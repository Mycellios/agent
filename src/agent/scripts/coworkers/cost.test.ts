import assert from "node:assert/strict";
import test from "node:test";
import receipt from "./clientes/recibo.json" with { type: "json" };
import { example } from "./clients.js";
import { account, estimate, sampleBatch } from "./cost.js";

const desk = example("hotel");
const job = desk.select(desk.orders.find((order) => order.caso === receipt.caso));
const [first, second] = receipt.llamadas;
assert.ok(first && second);

test("los reintentos cuentan una vez y el total distingue un coste estimado", () => {
  const summary = account(job, { ...receipt, llamadas: [first, second, first] });
  assert.equal(summary.llamadas, 2);
  assert.equal(summary.tokens_totales, 3060);
  assert.equal(summary.estado_modelo, "estimated");
  assert.equal(summary.usd_modelo, 0.0092);
  assert.equal(summary.usd_total, 1.5092);
  assert.equal(account(job, { ...receipt, llamadas: [first] }).estado_modelo, "confirmed");
});

test("cargos pendientes, ausencias y recibos contradictorios no se presentan como gratuitos", () => {
  const pending = account(job, { ...receipt, llamadas: [{ ...first, costPending: true }] });
  assert.equal(pending.estado_modelo, "pending");
  assert.equal(pending.usd_total, null);
  const empty = account(job, { ...receipt, llamadas: [] });
  assert.equal(empty.estado_modelo, "unavailable");
  assert.equal(empty.tokens_totales, null);
  assert.equal(empty.usd_total, null);
  assert.equal(account(job, { ...receipt, revision_minutos: null }).usd_total, null);
  assert.equal(
    account(job, { ...receipt, llamadas: [{ ...first, costUsd: null }] }).usd_total,
    null,
  );
  assert.throws(() => account(job, { ...receipt, empresa: "taller" }));
  assert.throws(() => account(job, { ...receipt, llamadas: [first, { ...first, costUsd: 0 }] }));
  assert.throws(() => account(job, { ...receipt, usd_otros: -1 }));
});

test("el presupuesto interno separa revisión, inferencia, intentos y trabajos aceptados", () => {
  const estimateAdmin = estimate("administracion");
  assert.equal(estimateAdmin.usd_revision_intento, 1.2);
  assert.equal(estimateAdmin.usd_modelo_intento, 0.0052);
  assert.equal(estimateAdmin.usd_total_lote, 162.572);
  assert.equal(estimateAdmin.usd_por_trabajo, 1.62572);
  assert.equal(estimateAdmin.usd_por_aceptado, 1.806356);
  assert.equal(estimate("redes", { ...sampleBatch, aceptados: 0 }).usd_por_aceptado, null);
  assert.throws(() => estimate("comercial", { ...sampleBatch, aceptados: 101 }));
  assert.throws(() => estimate("comercial", { ...sampleBatch, trabajos: 0 }));
});
