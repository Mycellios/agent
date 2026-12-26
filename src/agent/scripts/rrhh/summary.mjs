import { proposalGuidance } from "./native.mjs";
import { digest, lastWeek } from "./review.mjs";

// Preserve the exact value without letting control characters reorder the question.
function quote(value) {
  return JSON.stringify(value)?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, char =>
    char.split("").map(unit=>"\\u"+unit.charCodeAt(0).toString(16).padStart(4,"0")).join(""));
}

export function summary({reportId,...body},now=new Date()) {
  if (reportId !== digest(body)) throw Error("Informe alterado");
  const {week,people,proposals,unattributed,mapped} = body;
  const lines = ["Revisión semanal de RR. HH. · "+week.start.slice(0,10)+" hasta "+week.end.slice(0,10)+" (excluido, UTC)",
    "Informe "+reportId, "Las finalizaciones miden actividad. La calidad requiere evidencia adicional."];
  if (!mapped) lines.push("Inventario incompleto. Se omiten las propuestas de estructura.");
  const costText = c => !c.calls ? "sin registros de coste" :
    c.confirmed+" USD confirmados, "+c.estimated+" USD estimados, "+"llamadas sin precio "+c.unknown+
    " (pendientes "+c.pending+")";
  for (const {id,role,costs,boardTickets,results:r,externalBinding,internalWork,busy,protected:locked} of people) {
    lines.push(quote(id)+" · "+quote(role ?? "sin puesto")+(locked?" · protegido":"")+(busy?" · trabajo en curso":""),
      "Vínculos externos registrados "+(externalBinding===false?"sin detectar":externalBinding===true?"revisar":"sin inventario"),
      "Trabajo interno o bandeja pendiente "+(internalWork===false?"no":internalWork===true?"sí":"sin inventario"),
      "Fichas sin cerrar "+(boardTickets?.length ?? "sin inventario"),costText(costs),
      "Gasto confirmado atribuible al modelo actual "+(costs.currentModelConfirmed==null?"sin desglose":costs.currentModelConfirmed+" USD"),
      "Terminadas "+r.completed+", fallidas "+r.failed+", canceladas "+r.cancelled+", abiertas "+r.open);
  }
  for (const row of unattributed) lines.push("Sin Mico activo · "+costText(row));
  if (digest(week)!==digest(lastWeek(now))) {
    lines.push("Fuera del plazo de decisión. Consulta el informe vigente.");
    return lines.join("\n");
  }
  if (proposals.length) lines.push("Este resumen no autoriza cambios. Cada acción requiere una decisión individual.");
  lines.push("Propuestas para decidir por separado antes del "+week.expires.slice(0,10)+" UTC");
  if (!proposals.length) lines.push("Sin propuestas.");
  proposals.forEach((p,i)=>{
    const person = people.find(x=>x.id===p.id);
    const change = {
      crear: "Crear borrador inactivo para "+quote(p.role),
      retirar: "Archivar "+quote(p.id),
      fusionar: "Fusionar "+quote(p.id)+" en "+quote(p.into)+" tras comprobar el traspaso de "+(person?.boardTickets?.length ?? "las")+" fichas sin cerrar y archivar el origen",
      modelo: "Cambiar modelo de "+quote(p.id)+" de "+quote([person?.modelProvider,person?.modelId])+
        " a "+quote([p.provider,p.model])+" conservando el nivel "+quote(person?.thinkingLevel ?? "predeterminado")+" con umbral de "+p.limitUsd+" USD",
      pausar: "Pausar "+quote(p.routine)+" de "+quote(p.id)+" tras "+p.failed+" fallos",
    }[p.kind];
    const {risk,check,rollback,route}=proposalGuidance(p.kind);
    lines.push("", "["+i+"] "+change+". "+p.reason+".",
      "Riesgo · "+risk, "Comprobación · "+check, "Cómo revertirlo · "+rollback,
      route==="owner-card"?"Requiere tarjeta individual del titular.":"Requiere revisión manual.",
      "¿Sí o no?");

  });
  return lines.join("\n");
}
