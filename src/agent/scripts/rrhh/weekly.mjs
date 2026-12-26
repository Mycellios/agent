import { teamReview } from "./opinions.mjs";
import { followup } from "./followup.mjs";
import { pendingCardId,linkCard,checkLink } from "./link.mjs";
import { compareModelReceipt } from "./receipt.mjs";
import { transferState, decisionState, decisionDraft, modelDraft, modelState } from "./native.mjs";
import { summary } from "./summary.mjs";
import { readdirSync, readFileSync, writeFileSync, linkSync, unlinkSync } from "node:fs";
import { randomUUID, createPublicKey } from "node:crypto";
import { join } from "node:path";
import { digest, lastWeek, review } from "./review.mjs";
import { readWeekly } from "./source.mjs";
import { rehearse } from "./sandbox.mjs";

const json = path => JSON.parse(readFileSync(path,"utf8"));
function save(folder,name,value) {
  const tmp = join(folder,randomUUID());
  writeFileSync(tmp,JSON.stringify(value,null,2)+"\n",{flag:"wx",mode:0o600});
  try { linkSync(tmp,join(folder,name)); }
  finally { unlinkSync(tmp); }
}

// Each revision contains only this batch of signed decisions and the cumulative result.
// Replay all earlier decisions from the report before accepting another batch.
function appendSimulation(folder,report,batch,key) {
  const {reportId}=report;
  if (!Array.isArray(batch) || !batch.length || !/^[a-f0-9]{64}$/.test(reportId))
    throw Error("Faltan decisiones o informe");
  const name=n=>reportId+".simulation"+(n===1?"":"."+n)+".json";
  const count=readdirSync(folder).filter(file=>file.startsWith(reportId+".simulation.") &&
    file.endsWith(".json")).length;
  if (count>=report.proposals.length) throw Error("Sin revisiones disponibles");
  const previous=[];
  for (let n=1;n<=count;n++) {
    const saved=json(join(folder,name(n)));
    if (!Array.isArray(saved.batch) || !saved.batch.length) throw Error("Historial incompleto");
    previous.push(...saved.batch);
    const expected=rehearse(report,previous,key);
    if (digest(saved)!==digest({...expected,batch:saved.batch})) throw Error("Historial alterado");
  }
  const result=rehearse(report,[...previous,...batch],key);
  // Concurrent writers target the same next revision. The exclusive link admits one.
  save(folder,name(count+1),{...result,batch});
  console.log(JSON.stringify({simulation:true,revision:count+1,pending:result.pending}));
}

const checks={"model-receipt":compareModelReceipt,"transfer-state":transferState,
  "decision-state":decisionState,"model-draft":modelDraft,"decision-draft":decisionDraft,"model-state":modelState};
try {
  const [command,folder,input,votes,key] = process.argv.slice(2);
  if (command === "report") {
    const policy = json(input);
    const week = lastWeek();
    const report = review(await readWeekly(policy,week),policy,week);
    save(folder,report.scope+"-"+week.start.slice(0,10)+".json",report);
  } else if (command==="followup") {
    console.log(JSON.stringify(await followup(folder,json(votes),json(input)),null,2));
  } else if (command==="select-run") {
    const [directory,policyPath,reportPath,rawIndex,runId,threadId,botId]=process.argv.slice(3);
    if (!/^(0|[1-9][0-9]*)$/.test(rawIndex) ||
        ![runId,threadId,botId].every(id=>typeof id==="string" && id.trim()))
      throw Error("Selección incompleta");
    const policy=json(policyPath);
    const report=json(reportPath);
    const index=Number(rawIndex);
    modelDraft(report,index,policy,await readWeekly(policy,lastWeek()));
    save(directory,digest(["run",runId])+".selection.json",{policy,report,index,runId,threadId,botId});
  } else if (command==="model-link" || Object.hasOwn(checks,command)) {
    const [policyPath,reportPath,rawIndex,reference,directory]=process.argv.slice(3);
    if (!/^(0|[1-9][0-9]*)$/.test(rawIndex)) throw Error("Índice inválido");
    const index=Number(rawIndex);
    const policy=json(policyPath);
    const report=json(reportPath);
    const card=command==="model-link"?json(reference):undefined;
    const target=command==="model-link"?{kind:command,effectId:pendingCardId(card)}:
      command==="model-receipt"?{kind:command,effectId:reference}:
      ["decision-state","transfer-state"].includes(command)?report.proposals[index]:undefined;
    const current=await readWeekly(policy,lastWeek(),target);
    const result=command==="model-link"?linkCard(directory,card,report,index,policy,current):
      checks[command](report,index,policy,current);
    console.log(JSON.stringify(command==="model-receipt" && directory?
      checkLink(directory,result,current.evidence):result));
  } else if (command === "team-review") {
    console.log(JSON.stringify(teamReview(json(folder),process.argv.slice(4).map(json)),null,2));
  } else if (command === "summary") {
    console.log(summary(json(folder)));
  } else if (command === "sandbox") {
    appendSimulation(folder,json(input),json(votes),createPublicKey(readFileSync(key)));
  } else throw Error("Comando desconocido");
} catch (error) {
  console.error(error.code === "EEXIST" ? "Ya existe un resultado para esta revisión." :
    "Revisión interrumpida. Verifica el ámbito, la conexión, los archivos y las decisiones.");
  process.exitCode = 1;
}
