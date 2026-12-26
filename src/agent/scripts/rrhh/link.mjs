import { linkSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { digest } from "./review.mjs";
import { modelDraft } from "./native.mjs";

export function pendingCardId(card) {
  if (card?.kind!=="ask" || card.status!=="pending" || card.answer!==undefined ||
      typeof card.approvalEffectId!=="string" || !card.approvalEffectId.trim() ||
      !Array.isArray(card.actions) || card.actions.length!==2 ||
      card.actions[0]?.id!=="allow" || card.actions[1]?.id!=="deny")
    throw Error("Tarjeta no disponible para una decisión individual");
  return card.approvalEffectId;
}

function identity(reportId,index,e) {
  return {reportId,index,effectId:e.effectId,runId:e.runId,createdAt:e.createdAt.toISOString(),
    request:digest([e.botId,e.provider,e.model,e.level,e.oldProvider,e.oldModel,e.oldLevel])};
}

export function proposalPath(folder,reportId,index) {
  return join(folder,digest(["proposal",reportId,index])+".link.json");
}

function paths(folder,record) {
  return [join(folder,digest(["effect",record.effectId])+".link.json"),
    proposalPath(folder,record.reportId,record.index)];
}

// Only accept the pending native block from a trusted operator. Never save the block itself.
export function linkCard(folder,card,report,index,policy,current,now=new Date()) {
  const draft=modelDraft(report,index,policy,current,now);
  const e=current.evidence;
  if (pendingCardId(card)!==e.effectId || e.status!=="intended" || !e.emptyResult ||
      e.botId!==draft.args.bot_id || e.provider!==draft.args.provider || e.model!==draft.args.model ||
      e.level!==draft.previous.thinkingLevel || e.oldProvider!==draft.previous.provider ||
      e.oldModel!==draft.previous.model || e.oldLevel!==draft.previous.thinkingLevel ||
      !(Date.parse(report.week.end)<=+e.createdAt && +e.createdAt<=+e.observedAt &&
        +e.observedAt<Date.parse(draft.expires)))
    throw Error("La operación pendiente no corresponde al borrador");
  const record={...identity(report.reportId,index,e),observedAt:e.observedAt.toISOString()};
  const [effect,proposal]=paths(folder,record);
  const tmp=join(folder,randomUUID());
  writeFileSync(tmp,JSON.stringify(record),{flag:"wx",mode:0o600});
  try {
    linkSync(tmp,effect);
    try {linkSync(tmp,proposal);}
    catch(error) {unlinkSync(effect); throw error;}
  } finally {unlinkSync(tmp);}
  return {...record,authorizesExecution:false};
}

export function checkLink(folder,receipt,e) {
  const expected=identity(receipt.reportId,receipt.index,e);
  const [effect,proposal]=paths(folder,expected).map(path=>JSON.parse(readFileSync(path,"utf8")));
  const {observedAt,...record}=effect;
  if (receipt.effectId!==e.effectId || digest(effect)!==digest(proposal) ||
      digest(record)!==digest(expected) ||
      !(+e.createdAt<=Date.parse(observedAt) && Date.parse(observedAt)<=+e.decidedAt &&
        Date.parse(observedAt)<=+e.updatedAt))
    throw Error("Enlace incompleto o incompatible");
  return {...receipt,localLinkMatches:true,linkedAt:observedAt,authorizesExecution:false};
}
