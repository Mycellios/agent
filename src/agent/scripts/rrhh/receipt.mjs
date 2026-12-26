import { digest, lastWeek } from "./review.mjs";
import { modelState } from "./native.mjs";

// The audit event names a run and a tool, not an effect or a weekly proposal.
// Require a unique pair and never use this retrospective evidence as authorization.
export async function readModelEvidence(db,userId,spaceId,effectId,pending=false) {
  if (typeof effectId!=="string" || !effectId.trim()) throw Error("Falta la operación");
  const {rows}=await db.query(`
    SELECT e."runId",r."threadId",r."botId" AS "actorId",clock_timestamp() AS "observedAt",e.status,e."createdAt",e."updatedAt",s."createdAt" AS "decidedAt",
      s.metadata->>'decision' AS decision,
      e.request->'botId' AS "botId",e.request->'provider' AS provider,e.request->'model' AS model,
      e.request->'thinkingLevel' AS level,
      e.request#>'{previous,provider}' AS "oldProvider",e.request#>'{previous,model}' AS "oldModel",
      e.request#>'{previous,thinkingLevel}' AS "oldLevel",
      e.result IS NULL AS "emptyResult",
      (e.result @> jsonb_build_object('ok',true,'botId',e.request->'botId',
        'provider',e.request->'provider','model',e.request->'model',
        'thinkingLevel',e.request->'thinkingLevel') AND NOT (e.result ? 'error')) AS success
    FROM external_effects e JOIN runs r ON r.id=e."runId" AND r."spaceId"=e."spaceId"
    JOIN threads t ON t.id=r."threadId" AND t."userId"=r."userId" AND t."spaceId"=r."spaceId"
      AND t."groupId" IS NULL AND t."memberUserId" IS NULL AND t."externalConversationId" IS NULL
    LEFT JOIN security_events s ON s."spaceId"=e."spaceId" AND s."userId"=r."userId"
      AND s.type='approval.decided' AND s.metadata->>'runId'=r.id AND s.metadata->>'effectKind'=e.kind
    WHERE r."userId"=$1 AND r."spaceId"=$2 AND r.trigger='user'
      AND (r."requestedByUserId" IS NULL OR r."requestedByUserId"=$1)
      AND (($4::boolean AND r.status='waiting_input' AND e.status='intended' AND e.result IS NULL
            AND s.type IS NULL) OR (NOT $4::boolean AND s.type IS NOT NULL))
      AND e.id=$3 AND e.kind='set_child_bot_model'
      AND (e.request->'previous') ?& ARRAY['provider','model','thinkingLevel']
      AND NOT EXISTS (SELECT 1 FROM external_effects x WHERE x."runId"=e."runId"
        AND x."spaceId"=e."spaceId" AND x.kind=e.kind AND x.id<>e.id)
    LIMIT 2`,[userId,spaceId,effectId,pending]);
  if (rows.length!==1) throw Error("Evidencia ausente o ambigua");
  return {...rows[0],effectId};
}

export function compareModelReceipt(report,index,policy,current,now=new Date()) {
  const {reportId,...body}=report;
  const p=report.proposals[index];
  const e=current.evidence;
  const previous=report.people.find(a=>a.id===p?.id);
  const member=policy.members.find(a=>a.id===p?.id);
  const start=Date.parse(report.week.end);
  if (!Number.isSafeInteger(index) || index<0 || p?.kind!=="modelo" || !e ||
      digest(body)!==reportId || digest(report.week)!==digest(lastWeek(now)) ||
      report.scope!==digest([policy.userId,policy.spaceId]) ||
      previous?.protected!==false || member?.protected!==false ||
      member.alternative?.model!==p.model || member.alternative?.provider!==p.provider ||
      e.botId!==p.id || e.provider!==p.provider || e.model!==p.model ||
      e.oldProvider!==previous.modelProvider || e.oldModel!==previous.modelId ||
      e.oldLevel!==previous.thinkingLevel || e.level!==previous.thinkingLevel ||
      !(start<=+e.createdAt && +new Date(previous.updatedAt)<=+e.createdAt &&
        +e.createdAt<=+e.decidedAt && +e.decidedAt<=+now &&
        +e.createdAt<=+e.updatedAt && +e.updatedAt<=+now))
    throw Error("La operación no coincide con la propuesta");
  const evidence={reportId,index,effectId:e.effectId,decision:e.decision,decidedAt:e.decidedAt,
    reportLinkVerified:false,authorizesExecution:false};
  if (e.decision==="deny" && e.status==="denied" && e.emptyResult===true)
    return {...evidence,observation:"denegación registrada para esta operación"};
  if (e.decision!=="allow" || e.status!=="completed" || e.success!==true)
    throw Error("Resultado sin confirmar");
  const state=modelState(report,index,policy,current,now);
  // The audit event is written after the answer transaction. A late event cannot
  // establish the order of execution, even if the final configuration matches.
  const changedAt=+new Date(state.updatedAt);
  if (!(+e.decidedAt<=changedAt && changedAt<=+e.updatedAt))
    throw Error("La versión del Mico no corresponde al intervalo de la operación");
  return {...evidence,observation:"aprobación, resultado y configuración coincidentes",configurationMatches:true};
}
