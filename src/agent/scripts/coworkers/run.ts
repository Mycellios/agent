import { estimate } from "./cost.js";
import { draft } from "./deliveries.js";
import { brief, type openPilot } from "./pilot.js";

const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
type Desk = ReturnType<typeof openPilot>;

export async function rehearse(desk: Desk, orders: Desk["orders"], signal?: AbortSignal) {
  const trabajos = [];
  const projections = new Map<string, ReturnType<typeof estimate>>();
  for (const order of orders) {
    signal?.throwIfAborted();
    const start = performance.now();
    const cpu = process.cpuUsage();
    const job = desk.select(order, signal);
    const packet = await brief(job, signal);
    const entrega = draft(job);
    const elapsed = performance.now() - start;
    const spent = process.cpuUsage(cpu);
    signal?.throwIfAborted();
    trabajos.push({
      entrada: packet.ficha.entrada,
      entrega,
      medicion_local: {
        duracion_ms: Number(elapsed.toFixed(4)),
        cpu_proceso_us: spent.user + spent.system,
        bytes_ficha_mico: size(packet),
        bytes_entrega: size(entrega),
        llamadas_modelo: 0,
        tokens_facturados: null,
        coste_real_usd: null,
      },
    });
    if (!projections.has(job.perfil)) projections.set(job.perfil, estimate(job.perfil));
  }
  signal?.throwIfAborted();
  return {
    modo: "referencia_local_con_hechos_anotados",
    trabajos,
    escenarios_ficticios_usd: [...projections.values()],
  };
}
