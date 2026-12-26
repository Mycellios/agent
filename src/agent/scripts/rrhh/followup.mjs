import { readFileSync, statSync } from "node:fs";
import { checkLink, proposalPath } from "./link.mjs";
import { compareModelReceipt } from "./receipt.mjs";
import { digest, lastWeek } from "./review.mjs";
import { readWeekly } from "./source.mjs";

// A local link locates evidence. It is never a decision or permission to act.
export async function followup(folder,report,policy,read=readWeekly,now=new Date()) {
  const {reportId,...body}=report;
  if (digest(body)!==reportId || digest(report.week)!==digest(lastWeek(now)) ||
      report.scope!==digest([policy.userId,policy.spaceId]) || !statSync(folder).isDirectory())
    throw Error("Revisión semanal no disponible");
  const rows=[];
  for (const [index,{kind}] of report.proposals.entries()) {
    const row={index,kind,status:"revisión manual"};
    rows.push(row);
    if (kind!=="modelo") continue;
    row.status="sin confirmar";
    let link;
    try {
      link=JSON.parse(readFileSync(proposalPath(folder,reportId,index),"utf8"));
    } catch (error) {
      if (error.code==="ENOENT") row.status="sin enlace";
      continue;
    }
    if (link?.reportId!==reportId || link.index!==index ||
        typeof link.effectId!=="string" || !link.effectId.trim()) continue;
    try {
      const current=await read(policy,report.week,{kind:"model-receipt",effectId:link.effectId});
      const receipt=compareModelReceipt(report,index,policy,current,now);
      checkLink(folder,receipt,current.evidence);
      row.status=receipt.decision==="deny"?"denegación registrada":"cambio comprobado";
      row.decidedAt=receipt.decidedAt;
    } catch {
      // Missing, ambiguous or inaccessible evidence remains unresolved.
    }
  }
  return {reportId,rows,authorizesExecution:false};
}
