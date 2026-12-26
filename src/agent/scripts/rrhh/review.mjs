import { createHash } from "node:crypto";

export const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const weekMs = 7 * 86400000;
export function lastWeek(now = new Date()) {
  const monday = new Date(now);
  monday.setUTCHours(0,0,0,0);
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay()+6)%7);
  return {start:new Date(+monday-weekMs).toISOString(), end:monday.toISOString(),
    expires:new Date(+monday+weekMs).toISOString()};
}

function costs(usage, botId) {
  const row = usage.find(u => u.botId === botId);
  if (!row) return {calls:0, state:"sin registros"};
  const state = row.pending ? "pendiente" : row.unknown ? "incompleto" :
    row.estimates ? "estimado" : "confirmado";
  return {...row, state};
}

function outcomes(results, botId) {
  const totals = {completed:0, failed:0, cancelled:0, open:0};
  for (const row of results.filter(r => r.botId === botId)) {
    for (const key of Object.keys(totals)) totals[key] += row[key];
  }
  return totals;
}

function organization(people, policy) {
  const changes = [];
  for (const role of new Set(policy.required)) {
    if (!people.some(p => p.role === role)) changes.push({kind:"crear", role, reason:"Puesto requerido sin cobertura"});
  }
  const covered = new Map();
  for (const p of people) {
    if (!p.role || p.protected || p.busy || p.results.open || p.routines.length) continue;
    if (p.results.completed) {
      if (!covered.has(p.role)) covered.set(p.role,p.id);
    }
  }
  for (const p of people) {
    if (p.externalBinding!==false || p.internalWork!==false || !Array.isArray(p.boardTickets) || !p.role || p.protected || p.busy || p.results.open || p.routines.length || p.results.completed || p.results.failed < 3) continue;
    const into = covered.get(p.role);
    if (into) changes.push({kind:"fusionar", id:p.id, into, reason:"Misma función, solo el destino completó ejecuciones"});
    else if (!p.boardTickets?.length && policy.obsolete.includes(p.role) && !policy.required.includes(p.role))
      changes.push({kind:"retirar", id:p.id, reason:"Función obsoleta con fallos y sin ejecuciones completadas"});
  }
  return changes;
}

const valid = x => typeof x === "string" && x.length > 0 && x.trim()===x && !/[\x00-\x1f\x7f]/.test(x);
const validModelField = x => valid(x) && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(x);
export function review(data, policy, week) {
  if (![policy.userId,policy.spaceId].every(valid) ||
      ![policy.required,policy.obsolete].every(a => Array.isArray(a) && a.every(valid)) ||
      !Array.isArray(policy.members) || policy.members.some(m => !valid(m.id) || !valid(m.role) ||
        typeof m.protected !== "boolean") || new Set(policy.members.map(m => m.id)).size !== policy.members.length)
    throw Error("Política incompleta");
  const people = data.agents.map(bot => {
    const m = policy.members.find(x => x.id === bot.id);
    return {...bot, role:m?.role ?? null, protected:m?.protected ?? true,
      costs:costs(data.usage,bot.id), results:outcomes(data.results,bot.id),
      routines:data.routines.filter(r => r.botId === bot.id)};
  });
  const mapped = people.every(p => p.role);
  const proposals = mapped ? organization(people, policy) : [];
  const reserved = new Set(proposals.flatMap(p => [p.id,p.into]));
  for (const p of people) {
    if (p.protected || p.busy || reserved.has(p.id) || p.results.open) continue;
    const member = policy.members.find(m => m.id === p.id);
    const alternative = member.alternative;
    const modelSpend=Number(p.costs.currentModelConfirmed);
    const total=Number(p.costs.confirmed);
    if (p.costs.state === "confirmado" && validModelField(p.modelProvider) && validModelField(p.modelId) &&
        (p.thinkingLevel==null || validModelField(p.thinkingLevel)) &&
        Number.isFinite(total) && Number.isFinite(modelSpend) && modelSpend<=total &&
        Number.isFinite(member.weeklyUsd) && member.weeklyUsd >= 0 && modelSpend>member.weeklyUsd &&
        validModelField(alternative?.provider) && validModelField(alternative?.model) &&
        (p.modelProvider !== alternative.provider || p.modelId !== alternative.model)) {
      proposals.push({kind:"modelo", id:p.id, provider:alternative.provider, model:alternative.model,
        reason:"Gasto confirmado del modelo actual por encima del límite semanal", limitUsd:member.weeklyUsd});
    }
    for (const routine of p.routines) {
      const r = data.results.find(x => x.botId === p.id && x.routineId === routine.id);
      if (!routine.managed && r && r.failed >= 3 && !r.completed && !r.open)
        proposals.push({kind:"pausar", id:p.id, routine:routine.id, failed:r.failed,
          reason:"Proceso sin ejecuciones completadas y con fallos repetidos"});
    }
  }
  const report = {week, scope:digest([policy.userId,policy.spaceId]), mapped, people,
    unattributed:data.usage.filter(u => !people.some(p => p.id === u.botId)), proposals};
  return {...report, reportId:digest(report)};
}
