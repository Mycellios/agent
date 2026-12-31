import { readFile } from "node:fs/promises";
import { AgentImportPlanSchema, AgentImportPreviewInput } from "@mycellios/contracts";
import { z } from "zod";
import {
  combineImportedInstructions,
  parseAgentImport,
} from "../../packages/core/src/agent-import/index.js";

const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
const text = z.string().trim().min(1).max(1600);
const count = z.int().min(1).max(10000);
const scope = z.strictObject({ empresa: id, titular: id, espacio: id });
const role = z.enum(["comercial", "administracion", "redes"]);
const assignment = z.strictObject({ ambito: scope, caso: id, perfil: role });
const source = { ambito: scope, caso: id, entrada: text };
const time = z.iso.time({ precision: -1 });
const table = {
  comensales: count.nullable(),
  hora_local: time.nullable(),
  fecha: z.iso.date().nullable(),
};
const record = z.discriminatedUnion("perfil", [
  z.strictObject({
    ...source,
    perfil: z.literal("comercial"),
    hechos: z.strictObject({
      servicio: id.nullable(),
      personas: count.nullable(),
      plazo_dias: z.int().min(0).max(3650).nullable(),
      decide: z.boolean().nullable(),
    }),
  }),
  z.strictObject({
    ...source,
    perfil: z.literal("administracion"),
    hechos: z.strictObject({
      peticiones: z.array(z.enum(["mesa", "habitacion", "factura", "otra"])).max(4),
      ...table,
    }),
  }),
  z.strictObject({ ...source, perfil: z.literal("redes"), canal: id, ficha: id.nullable() }),
]);

const client = z.strictObject({
  ambito: scope,
  responsables: z.record(role, id.nullable()),
  criterios: z.strictObject({
    servicios: z.array(id).min(1),
    minimo_personas: count,
    maximo_dias: count,
  }),
  marca: z.strictObject({
    nombre: text,
    canales: z.array(id),
    fichas: z.array(
      z.strictObject({
        empresa: id,
        id,
        aprobada: z.boolean(),
        publico: text,
        hecho: text,
        invitacion: text,
        imagen: text,
      }),
    ),
  }),
  casos: z.array(record).min(1).max(100),
});

type Client = z.infer<typeof client>;
export type Profile = z.infer<typeof role>;

const sameScope = (a: Client["ambito"], b: Client["ambito"]) =>
  a.empresa === b.empresa && a.titular === b.titular && a.espacio === b.espacio;

export function openPilot(configuration: unknown) {
  // The operator supplies a single synthetic company. A job cannot choose a data source.
  const parsed = client.safeParse(configuration);
  if (!parsed.success) throw Error("Configuración no válida.");
  const { ambito, casos, responsables, marca, criterios } = parsed.data;
  const records = new Map(casos.map((row) => [row.caso, row]));
  const materials = new Map(marca.fichas.map((item) => [item.id, item]));
  if (
    records.size !== casos.length ||
    materials.size !== marca.fichas.length ||
    casos.some((row) => !sameScope(row.ambito, ambito) || materials.has(row.caso)) ||
    marca.fichas.some((item) => item.empresa !== ambito.empresa)
  )
    throw Error("Ámbito o identificadores no válidos.");

  function select(order: unknown, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const request = assignment.safeParse(order);
    const denied = "Caso no disponible.";
    if (!request.success || !sameScope(request.data.ambito, ambito)) throw Error(denied);
    const row = records.get(request.data.caso);
    const responsable = responsables[request.data.perfil];
    if (!row || row.perfil !== request.data.perfil || !responsable) throw Error(denied);

    const common = { empresa: ambito.empresa, caso: row.caso, responsable, entrada: row.entrada };
    if (row.perfil === "comercial") {
      return {
        ...common,
        perfil: "comercial" as const,
        criterios: structuredClone(criterios),
        hechos: { ...row.hechos },
      };
    }
    if (row.perfil === "administracion") {
      return { ...common, perfil: "administracion" as const, hechos: structuredClone(row.hechos) };
    }
    const material = row.ficha ? materials.get(row.ficha) : undefined;
    return {
      ...common,
      perfil: "redes" as const,
      canal: row.canal,
      marca: marca.nombre,
      canales: [...marca.canales],
      ficha: material?.aprobada ? { ...material } : null,
    };
  }

  return {
    orders: casos.map(({ caso, perfil }) => ({ ambito: { ...ambito }, caso, perfil })),
    select,
  };
}

export type Job = ReturnType<ReturnType<typeof openPilot>["select"]>;

// The model sees the original request and the applicable rules, never the annotations.
function participantInput(job: Job) {
  if (job.perfil === "redes") return job;
  const { hechos: _annotations, ...ficha } = job;
  return ficha;
}

// This is the product's preview parser. Do not call the import or provisioning APIs.
export async function brief(job: Job, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const path = `${role.parse(job.perfil)}.md`;
  const content = await readFile(new URL(`./team/${path}`, import.meta.url), {
    encoding: "utf8",
    signal,
  });
  signal?.throwIfAborted();
  const input = AgentImportPreviewInput.parse({ files: [{ path, content }] });
  const plan = AgentImportPlanSchema.parse(parseAgentImport(input.files));
  if (
    plan.source !== "document" ||
    !plan.suggestedName ||
    plan.instructions.length !== 1 ||
    plan.instructions.some((item) => item.containsKey || item.mentions.length) ||
    plan.model ||
    plan.memory.length ||
    plan.skills.length ||
    plan.mcpServers.length ||
    plan.apiKeys.length ||
    plan.routines.length ||
    plan.skipped.length
  ) {
    throw Error("El perfil necesita revisión antes del ensayo.");
  }
  return {
    nombre: plan.suggestedName,
    instrucciones: combineImportedInstructions(plan.instructions),
    ficha: participantInput(job),
  };
}
