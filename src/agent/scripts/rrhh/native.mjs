import { digest, lastWeek, review } from "./review.mjs";

// Read-only input for the owner's normal fleet approval flow. No execution capability.
export function modelDraft(report,index,policy,current,now = new Date()) {
  const {reportId,...body}=report;
  const week=lastWeek(now);
  if (digest(body)!==reportId || digest(report.week)!==digest(week) ||
      !Number.isSafeInteger(index) || index<0) throw Error("Informe o índice inválido");
  const proposal=report.proposals[index];
  if (proposal?.kind!=="modelo") throw Error("Esta acción requiere revisión manual");
  const refreshed=review(current,policy,week);
  const bot=refreshed.people.find(p=>p.id===proposal.id);
  const previous=report.people.find(p=>p.id===proposal.id);
  if (refreshed.scope!==report.scope || !bot || !previous || bot.busy!==false ||
      !bot.updatedAt || digest(bot)!==digest(previous) ||
      !refreshed.proposals.some(p=>digest(p)===digest(proposal)))
    throw Error("Revisar de nuevo el Mico y su presupuesto");
  const {provider,model}=proposal;
  const level=bot.thinkingLevel;
  for (const field of [bot.id,provider,model,...(level===null?[]:[level])]) {
    if (typeof field!=="string" || !field || field!==field.trim() || /[\x00-\x1f\x7f]/.test(field))
      throw Error("Parámetro de modelo inválido");
  }
  return {reportId,index,scope:report.scope,expires:week.expires,executed:false,approved:false,
    requiresOwnerCard:true,tool:"set_child_bot_model",
    previous:{provider:bot.modelProvider,model:bot.modelId,thinkingLevel:level},
    args:{bot_id:bot.id,provider,model,...(level===null?{}:{thinking_level:level})}};
}

const safeguards = {
  crear: {
    risk:"Duplicar una función o conceder accesos innecesarios.",
    check:"Confirmar que el puesto sigue vacante y el borrador queda inactivo y sin permisos.",
    rollback:"Descartar el borrador antes de activarlo."
  },
  fusionar: {
    risk:"Perder tareas, dependencias o contexto al archivar el origen.",
    check:"Inventariar dependencias, comprobar la transferencia al destino y solo entonces valorar el archivo.",
    rollback:"Restaurar el origen y revertir las asignaciones según el inventario previo."
  },
  retirar: {
    risk:"Interrumpir trabajo que dependa del Mico.",
    check:"Descartar dependencias y comprobar el archivo reversible sin borrar datos.",
    rollback:"Restaurar el Mico desde el archivo y revisar sus dependencias."
  },
  pausar: {
    risk:"Dejar de recibir resultados del proceso.",
    check:"Comprobar que solo esa rutina queda inactiva y conserva su configuración.",
    rollback:"Reactivar la rutina con la programación previa."
  },
  modelo: {
    risk:"Cambiar la calidad o el coste de las respuestas.",
    check:"Contrastar la tarjeta con el borrador y verificar después proveedor, modelo y razonamiento.",
    rollback:"Solicitar una nueva aprobación para restaurar los valores anteriores."
  }
};

export function proposalGuidance(kind) {
  if (!Object.hasOwn(safeguards,kind)) throw Error("Propuesta desconocida");
  return {...safeguards[kind],route:kind==="modelo"?"owner-card":"manual"};
}

export function decisionDraft(report,index,policy,current,now = new Date()) {
  const {reportId,...body}=report;
  const week=lastWeek(now);
  if (digest(body)!==reportId || digest(report.week)!==digest(week) ||
      !Number.isSafeInteger(index) || index<0) throw Error("Informe o índice inválido");
  const proposal=report.proposals[index];
  const guidance=proposalGuidance(proposal?.kind);
  const refreshed=review(current,policy,week);
  if (refreshed.scope!==report.scope ||
      !refreshed.proposals.some(p=>digest(p)===digest(proposal)))
    throw Error("La propuesta ya no es aplicable");

  const targets=[proposal.id,proposal.into].filter(id=>id!==undefined).map(id=>{
    const before=report.people.find(p=>p.id===id);
    const live=refreshed.people.find(p=>p.id===id);
    if (!before || !live || live.protected || live.busy!==false || !live.updatedAt ||
        digest(before)!==digest(live)) throw Error("El Mico ha cambiado o no está disponible");
    return {id,role:live.role,updatedAt:live.updatedAt,costs:live.costs,results:live.results};
  });
  if (proposal.kind==="pausar") {
    const routine=refreshed.people.find(p=>p.id===proposal.id)?.routines.find(r=>r.id===proposal.routine);
    if (!routine?.updatedAt || routine.managed!==false) throw Error("Rutina sin versión o protegida");
  }
  return {
    reportId,index,scope:report.scope,expires:week.expires,
    proposal,targets,...guidance,approved:false,executed:false,
    ...(guidance.route==="owner-card"?{draft:modelDraft(report,index,policy,current,now)}:{})
  };
}

// An observed configuration cannot establish who approved or applied a change.
export function modelState(report,index,policy,current,now = new Date()) {
  const {reportId,...body}=report;
  const proposal=report.proposals[index];
  if (!Number.isSafeInteger(index) || index<0 || proposal?.kind!=="modelo" ||
      digest(body)!==reportId || digest(report.week)!==digest(lastWeek(now)) ||
      report.scope!==digest([policy.userId,policy.spaceId]))
    throw Error("Informe, ámbito o propuesta inválidos");
  const before=report.people.find(p=>p.id===proposal.id);
  const bot=current.agents.find(p=>p.id===proposal.id);
  const member=policy.members.find(p=>p.id===proposal.id);
  if (!before || !bot || before.protected!==false || member?.protected!==false ||
      member.alternative?.model!==proposal.model || member.alternative?.provider!==proposal.provider ||
      !before.updatedAt || !bot.updatedAt || before.thinkingLevel===undefined ||
      !(+new Date(bot.updatedAt)>+new Date(before.updatedAt)) ||
      bot.modelProvider!==proposal.provider || bot.modelId!==proposal.model ||
      bot.thinkingLevel!==before.thinkingLevel ||
      (before.modelProvider===bot.modelProvider && before.modelId===bot.modelId))
    throw Error("No se pudo confirmar la configuración propuesta");
  return {reportId,index,scope:report.scope,botId:bot.id,observedAt:now.toISOString(),
    updatedAt:bot.updatedAt,provider:bot.modelProvider,model:bot.modelId,thinkingLevel:bot.thinkingLevel,
    configurationMatches:true,approvalVerified:false,executionVerified:false};
}

export function transferState(report,index,policy,current,now = new Date()) {
  if (report.proposals[index]?.kind!=="fusionar") throw Error("Se requiere una fusión");
  return decisionState(report,index,policy,current,now,true);
}

export function decisionState(report,index,policy,current,now = new Date(),beforeArchive=false) {
  const {reportId,...body}=report;
  const proposal=report.proposals[index];
  if (!Number.isSafeInteger(index) || index<0 || !proposal || !Object.hasOwn(safeguards,proposal.kind) ||
      digest(body)!==reportId || digest(report.week)!==digest(lastWeek(now)) ||
      report.scope!==digest([policy.userId,policy.spaceId]))
    throw Error("Informe, ámbito o propuesta inválidos");
  if (proposal.kind==="modelo") return modelState(report,index,policy,current,now);
  const base={reportId,index,scope:report.scope,kind:proposal.kind,observedAt:now.toISOString(),
    approvalVerified:false,executionVerified:false};
  if (proposal.kind==="crear")
    return {...base,observation:"sin evidencia de borrador",manualCheck:"Revisar el borrador inactivo y sus permisos."};
  const target=id=>{
    const before=report.people.find(p=>p.id===id);
    const member=policy.members.find(m=>m.id===id);
    if (!before?.updatedAt || before.protected!==false || member?.protected!==false || member.role!==before.role)
      throw Error("Mico protegido o fuera del ámbito");
    return before;
  };
  const before=target(proposal.id);
  const active=id=>current.agents.some(p=>p.id===id);
  if (proposal.kind==="pausar") {
    const prior=before.routines.find(r=>r.id===proposal.routine);
    const r=current.routine;
    if (!active(before.id) || !prior?.updatedAt || prior.managed!==false ||
        !r?.updatedAt || r.id!==proposal.routine || r.botId!==before.id || r.active!==false ||
        r.managed!==false || !(new Date(r.updatedAt)>new Date(prior.updatedAt)))
      throw Error("Pausa sin confirmar");
    return {...base,observation:"rutina inactiva",routineId:r.id,botId:r.botId,updatedAt:r.updatedAt,
      manualCheck:"Contrastar la programación conservada con el inventario anterior."};
  }
  if (before.externalBinding!==false || current.remainingBinding!==false)
    throw Error("Vínculos externos registrados o sin comprobar");
  if (before.internalWork!==false || current.remainingWork!==false)
    throw Error("Trabajo interno pendiente o sin comprobar");
  const archive=current.archive;
  if (beforeArchive) {
    const source=current.agents.find(p=>p.id===before.id);
    if (proposal.kind!=="fusionar" || archive || source?.busy!==false || source.internalWork!==false || source.externalBinding!==false ||
        source.boardTickets?.length!==0 || current.routines.some(r=>r.botId===before.id))
      throw Error("Origen no disponible para comprobar el traspaso");
  } else if (active(before.id) || archive?.id!==before.id || !archive.archivedAt ||
      !(new Date(archive.archivedAt)>new Date(before.updatedAt)))
    throw Error("Archivo sin confirmar");
  if (!Array.isArray(before.boardTickets) || !Array.isArray(current.remainingTickets) ||
      current.remainingTickets.length) throw Error("Inventario ausente o fichas pendientes en el origen");
  const result={...base,botId:before.id,archivedAt:archive?.archivedAt ?? null};
  if (proposal.kind==="retirar" && before.boardTickets.length) throw Error("Retirada con fichas pendientes");
  if (proposal.kind==="retirar") return {...result,observation:"Mico archivado",
    manualCheck:"Comprobar dependencias y recuperación."};
  const destination=target(proposal.into);
  if (!active(destination.id) || destination.role!==before.role) throw Error("Destino sin confirmar");
  const assigned=current.agents.find(p=>p.id===destination.id).boardTickets;
  if (!Array.isArray(assigned) || !before.boardTickets.every(id=>assigned.includes(id)))
    throw Error("Faltan fichas del origen en el destino");
  return {...result,observation:beforeArchive?"fichas comprobadas antes del archivo":"origen archivado y destino activo",into:destination.id,
    matchingBoardTickets:before.boardTickets.length,
    manualCheck:"Verificar por separado el traspaso de tareas y dependencias."};
}
