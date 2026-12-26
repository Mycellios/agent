import { linkCard, pendingCardId } from "./link.mjs";
import { lastWeek } from "./review.mjs";
import { readWeekly } from "./source.mjs";

// Optional adapter for one trusted, preselected private turn. Never subscribe to chat history.
export function captureModelPause(events,selection,read=readWeekly,timeoutMs=5000) {
  const {folder,policy,report,index,runId,threadId,botId}=structuredClone(selection);
  if (![folder,runId,threadId,botId].every(x=>typeof x==="string" && x.trim()) ||
      !Number.isSafeInteger(index) || report.proposals[index]?.kind!=="modelo")
    throw Error("Selección de turno incompleta");
  let status="pending";
  async function pauseRunForInput(input) {
    const selected=input.runId===runId && input.threadId===threadId && input.botId===botId &&
      input.spaceId===policy.spaceId && input.blocks?.length===1;
    const paused=await events.pauseRunForInput(input);
    if (!selected || !paused || status!=="pending") return paused;
    // The native pause has already committed. A local failure must never replay it.
    status="unconfirmed";
    try {
      const card=input.blocks[0];
      const effectId=pendingCardId(card);
      // A slow audit must not hold the executor or link a card after timeout.
      let timer;
      const deadline=new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error("Tiempo de captura agotado")),timeoutMs);
      });
      const current=await Promise.race([
        Promise.resolve().then(()=>read(policy,lastWeek(),{kind:"model-link",effectId})),
        deadline
      ]).finally(()=>clearTimeout(timer));
      const e=current.evidence;
      if (e.runId!==runId || e.threadId!==threadId || e.actorId!==botId) return paused;
      linkCard(folder,card,report,index,policy,current);
      status="linked";
    } catch {
      // No raw messages, database errors or credentials in the operator result.
    }
    return paused;
  }
  return {pauseRunForInput,status:()=>status};
}
