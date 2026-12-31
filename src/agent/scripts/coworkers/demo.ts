import { stdin, stdout } from "node:process";
import { example } from "./clients.js";
import { account } from "./cost.js";
import { draft } from "./deliveries.js";
import { grade } from "./grade.js";
import { brief } from "./pilot.js";
import { rehearse } from "./run.js";

const usage =
  "node --import tsx scripts/coworkers/demo.ts ensayo|entrada|evaluar|coste hotel|taller [caso]";

async function readInput(signal: AbortSignal) {
  const buffers: Buffer[] = [];
  let size = 0;
  for await (const part of stdin) {
    signal.throwIfAborted();
    size += part.length;
    if (size > 65_536) throw Error("Entrada demasiado larga.");
    buffers.push(part);
  }
  return JSON.parse(Buffer.concat(buffers).toString("utf8")) as unknown;
}

async function run(args: string[], signal: AbortSignal) {
  const [action, company, id] = args;
  if (!company || args.length > 3) throw Error(usage);
  const desk = example(company);
  if (action === "ensayo" && id === undefined) return rehearse(desk, desk.orders, signal);
  const order = desk.orders.find((entry) => entry.caso === id);
  if (!order) throw Error(usage);
  if (action === "ensayo") return rehearse(desk, [order], signal);
  const job = desk.select(order, signal);
  if (action === "entrada") return brief(job, signal);
  if (action === "coste") return account(job, await readInput(signal));
  if (action !== "evaluar") throw Error(usage);
  const result = grade(draft(job), await readInput(signal));
  if (result.errores.length) process.exitCode = 1;
  return result;
}

const controller = new AbortController();
function stop() {
  controller.abort();
  stdin.destroy();
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
try {
  const report = await run(process.argv.slice(2), controller.signal);
  controller.signal.throwIfAborted();
  stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} catch {
  // Parse errors may contain the operator's input. Do not print or persist it.
  process.stderr.write(
    controller.signal.aborted ? "Ensayo detenido.\n" : `Entrada no válida. ${usage}\n`,
  );
  process.exitCode = controller.signal.aborted ? 130 : 2;
}
