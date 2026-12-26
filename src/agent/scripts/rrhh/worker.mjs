import { readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { captureModelPause } from "./capture.mjs";
import { digest } from "./review.mjs";

// An operator stages one trusted selection per run. No paths supplied by a Mico.
export function withModelCapture(events,directory,warn,read) {
  if (!directory) return events;
  if (!isAbsolute(directory)) throw Error("RRHH_CAPTURE_DIR must be absolute");
  const warning=()=>{try {warn("rrhh.capture_unconfirmed");} catch {}};
  return {...events,async pauseRunForInput(input) {
    if (input.blocks?.length!==1 || !input.blocks[0]?.approvalEffectId)
      return events.pauseRunForInput(input);
    let capture;
    try {
      const file=join(directory,digest(["run",input.runId])+".selection.json");
      const selection=JSON.parse(await readFile(file,"utf8"));
      if (selection.runId!==input.runId || selection.threadId!==input.threadId ||
          selection.botId!==input.botId || selection.policy.spaceId!==input.spaceId)
        throw Error("Wrong selection");
      capture=captureModelPause(events,{...selection,folder:directory},read);
    } catch (error) {
      if (error?.code!=="ENOENT") warning();
    }
    if (!capture) return events.pauseRunForInput(input);
    // Never catch or retry the native pause.
    const result=await capture.pauseRunForInput(input);
    if (capture.status()==="unconfirmed") warning();
    return result;
  }};
}
