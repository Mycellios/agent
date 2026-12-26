// Offline rehearsal only. No credentials, network calls or changes to Mycellios.
import { verify } from "node:crypto";
import { digest, lastWeek } from "./review.mjs";

export const message = (id, index, vote) =>
  Buffer.from(JSON.stringify(["rrhh-sandbox-v1", id, index, vote]));

export function rehearse(report, votes, ownerKey, now = new Date()) {
  const {reportId, ...body} = report;
  if (digest(body) !== reportId || digest(report.week) !== digest(lastWeek(now)))
    throw Error("Informe alterado o caducado");
  if (ownerKey?.asymmetricKeyType !== "ed25519" || ownerKey.type !== "public")
    throw Error("Clave incorrecta");
  const people = structuredClone(report.people);
  const receipts = [];
  const seen = new Set();
  for (const {index,vote,signature} of votes) {
    if (!Number.isSafeInteger(index) || !report.proposals[index] || seen.has(index) ||
        !["sí","no"].includes(vote) || !verify(null, message(reportId,index,vote),
          ownerKey,Buffer.from(signature,"base64"))) throw Error("Decisión inválida o repetida");
    seen.add(index);
    const action = report.proposals[index];
    const before = digest(people);
    if (vote === "sí") {
      const person = people.find(p => p.id === action.id);
      if (action.kind !== "crear" && (!person || person.protected || person.archived || person.results.open))
        throw Error("Mico no disponible");
      switch (action.kind) {
        case "crear":
          if (people.some(p => p.role === action.role)) throw Error("Puesto cubierto");
          people.push({id:"draft-"+index, role:action.role, active:false, protected:true});
          break;
        case "fusionar": {
          const target = people.find(p => p.id === action.into);
          if (!target || target === person || target.protected || target.archived ||
              target.role !== person.role || target.results.open || person.routines.length)
            throw Error("Destino incompatible");
          if (person.boardTickets?.length) {
            if (!Array.isArray(target.boardTickets)) throw Error("Destino sin inventario");
            target.boardTickets.push(...person.boardTickets);
            person.boardTickets=[];
          }
          person.mergedInto = target.id;
          person.archived = true;
          break;
        }
        case "retirar":
          if (person.routines.length || person.boardTickets?.length) throw Error("Trabajo pendiente");
          person.archived = true;
          break;
        case "modelo":
          person.modelId = action.model;
          person.modelProvider = action.provider;
          break;
        case "pausar": {
          const routine = person.routines.find(r => r.id === action.routine);
          if (!routine || routine.managed || routine.paused) throw Error("Proceso protegido");
          routine.paused = true;
          break;
        }
        default: throw Error("Acción desconocida");
      }
    }
    const after = digest(people);
    if ((vote === "sí") !== (before !== after)) throw Error("Efecto inesperado");
    receipts.push({index,vote,before,after});
  }
  return {simulation:true, reportId, people, receipts,
    pending:report.proposals.map((_,i)=>i).filter(i=>!seen.has(i))};
}
