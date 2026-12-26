import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { review,lastWeek } from "./review.mjs";
import { rehearse,message } from "./sandbox.mjs";

const now = new Date("2026-12-26T11:00:00Z");
const week = lastWeek(now);
const keys = generateKeyPairSync("ed25519");
function sample() {
  const agents = ["a","b","c","d","e"].map(id => ({id,boardTickets:[],externalBinding:false,internalWork:false}));
  const members = agents.map(({id},i)=>({id,role:["qa","qa","old","dev","ops"][i],protected:false}));
  Object.assign(members[3],{weeklyUsd:2,alternative:{provider:"local",model:"small"}});
  const policy = {userId:"test",spaceId:"demo",required:["qa","legal"],obsolete:["old"],members};
  Object.assign(agents[3],{modelProvider:"demo",modelId:"big"});
  const usage = [{botId:"d",calls:1,confirmed:"3",currentModelConfirmed:"3",unknown:0,pending:0,estimates:0}];
  const results = agents.map(({id})=>({botId:id,completed:id==="a"?1:0,failed:id==="a"?0:3,
    cancelled:0,open:0,routineId:id==="e"?"job":null}));
  const routines = [{botId:"e",id:"job",managed:false}];
  return {policy,data:{agents,usage,results,routines}};
}
const {policy,data}=sample();
const report=review(data,policy,week);
const decide=(index,vote="sí")=>({index,vote,signature:sign(null,message(report.reportId,index,vote),keys.privateKey).toString("base64")});
const run=(votes,r=report)=>rehearse(r,votes,keys.publicKey,now);

test("lunes UTC y cambio de año",()=>{
  assert.equal(week.start,"2026-12-14T00:00:00.000Z");
  assert.equal(lastWeek(new Date("2027-01-04T00:00:00Z")).start,"2026-12-28T00:00:00.000Z");
});
test("cinco propuestas independientes y efecto local de cada sí",()=>{
  assert.deepEqual(report.proposals.map(p=>p.kind),["crear","fusionar","retirar","modelo","pausar"]);
  const {people,receipts,pending}=run(report.proposals.map((_,i)=>decide(i)));
  assert.equal(people[5].active,false);
  assert.equal(people[1].mergedInto,"a");
  assert.ok(people[2].archived);
  assert.equal(people[3].modelId,"small");
  assert.ok(people[4].routines[0].paused);
  assert.equal(receipts.length,5);
  assert.deepEqual(pending,[]);
});
test("sin voto y no conservan el estado, sí parcial y repetición determinista",()=>{
  assert.deepEqual(run([]).people,report.people);
  const votes=[decide(2,"no"),decide(3)];
  const result=run(votes);
  assert.deepEqual(result,run(votes));
  assert.equal(result.people[2].archived,undefined);
  assert.equal(result.people[3].modelId,"small");
  assert.deepEqual(result.pending,[0,1,4]);
});
test("rechaza suplantación, cambios, duplicados, caducidad y otro espacio",()=>{
  const vote=decide(0);
  assert.throws(()=>run([vote,vote]));
  assert.throws(()=>run([{...vote,index:1}]));
  assert.throws(()=>run([{...vote,vote:"no"}]));
  assert.throws(()=>run([vote],{...report,proposals:[]}));
  assert.throws(()=>run([vote],review(data,{...policy,spaceId:"other"},week)));
  assert.throws(()=>rehearse(report,[vote],generateKeyPairSync("ed25519").publicKey,now));
  assert.throws(()=>rehearse(report,[vote],keys.publicKey,new Date(week.expires)));
});
test("no propone cambiar modelo con precios dudosos ni pausar procesos gestionados",()=>{
  for(const field of ["estimates","pending","unknown"]) {
    const {data,policy}=sample();
    data.usage[0][field]=1;
    data.routines[0].managed=true;
    assert.equal(review(data,policy,week).proposals.length,3);
  }
});
test("sin actividad, puesto sin mapear y trabajo abierto quedan protegidos",()=>{
  const {data,policy}=sample();
  policy.members.pop();
  data.results[3].open=1;
  assert.deepEqual(review(data,policy,week).proposals,[]);
  assert.deepEqual(review({...data,usage:[],results:[]},policy,week).proposals,[]);
  assert.throws(()=>review(data,{...policy,userId:""},week));
});

test("resumen privado con decisión por propuesta y comprobación de integridad",async()=>{
  const {summary}=await import("./summary.mjs");
  const text=summary(JSON.parse(JSON.stringify(report)),now);
  for (const date of [new Date(week.start),new Date(week.expires)]) {
    const historical=summary(report,date);
    assert.doesNotMatch(historical,/¿Sí o no|Propuestas para decidir/);
    assert.match(historical,/Fuera del plazo/);
    assert.match(historical,/Terminadas/);
  }
  assert.equal(text.match(/¿Sí o no\?/g).length,5);
  assert.ok(text.includes("2 USD"));
  assert.throws(()=>summary({...report,mapped:false}));
});

test("la CLI admite decisiones sucesivas sin sobrescribir ni mezclar firmas",async()=>{
  const {spawnSync}=await import("node:child_process");
  const {mkdtempSync,writeFileSync,readFileSync,rmSync,statSync}=await import("node:fs");
  const {tmpdir}=await import("node:os");
  const {join}=await import("node:path");
  const {fileURLToPath}=await import("node:url");
  const tmp=mkdtempSync(join(tmpdir(),"rrhh-"));
  try {
    const r=review(data,policy,lastWeek());
    const votes=[{index:0,vote:"no",signature:sign(null,message(r.reportId,0,"no"),keys.privateKey).toString("base64")}];
    writeFileSync(join(tmp,"report"),JSON.stringify(r));
    writeFileSync(join(tmp,"votes"),JSON.stringify(votes));
    writeFileSync(join(tmp,"key"),keys.publicKey.export({format:"pem",type:"spki"}));
    const invoke=(...args)=>spawnSync(process.execPath,[fileURLToPath(new URL("./weekly.mjs",import.meta.url)),...args],
      {cwd:tmp,encoding:"utf8",env:{}});
    assert.equal(invoke("summary","report").status,0);
    const args=["sandbox",tmp,"report","votes","key"];
    assert.equal(invoke(...args).status,0);
    const path=join(tmp,r.reportId+".simulation.json");
    assert.deepEqual(JSON.parse(readFileSync(path,"utf8")).people,r.people);
    if(process.platform!=="win32") assert.equal(statSync(path).mode & 0o077,0);
    assert.equal(invoke(...args).status,1);
    assert.equal(invoke("report",tmp,"report").status,1);
    const cast=(index,vote,pair=keys)=>({index,vote,signature:sign(null,
      message(r.reportId,index,vote),pair.privateKey).toString("base64")});
    const submit=entries=>{
      writeFileSync(join(tmp,"votes"),JSON.stringify(entries));
      return invoke(...args).status;
    };
    const first=readFileSync(path,"utf8");
    assert.equal(submit([cast(3,"sí"),cast(0,"sí")]),1);
    assert.equal(submit([]),1);
    const other=generateKeyPairSync("ed25519");
    writeFileSync(join(tmp,"key"),other.publicKey.export({format:"pem",type:"spki"}));
    assert.equal(submit([cast(3,"sí",other)]),1);
    writeFileSync(join(tmp,"key"),keys.publicKey.export({format:"pem",type:"spki"}));
    assert.equal(submit([cast(3,"sí")]),0);
    const next=join(tmp,r.reportId+".simulation.2.json");
    const second=JSON.parse(readFileSync(next,"utf8"));
    assert.deepEqual(second.pending,[1,2,4]);
    assert.equal(second.people[3].modelId,"small");
    assert.equal(second.people.length,r.people.length);
    assert.equal(readFileSync(path,"utf8"),first);
    assert.equal(submit([cast(3,"no")]),1);
    second.people[3].modelId="alterado";
    writeFileSync(next,JSON.stringify(second));
    assert.equal(submit([cast(4,"sí")]),1);
  } finally {rmSync(tmp,{recursive:true,force:true});}
});

test("borrador nativo individual, sin aprobación y con nueva lectura del Mico",async()=>{
  const {modelDraft}=await import("./native.mjs");
  const {data,policy}=sample();
  const target=data.agents[3];
  Object.assign(target,{busy:false,thinkingLevel:"high",modelProvider:"old",modelId:"big",updatedAt:now});
  const r=JSON.parse(JSON.stringify(review(data,policy,week)));
  const draft=modelDraft(r,3,policy,data,now);
  assert.deepEqual(draft.args,{bot_id:"d",provider:"local",model:"small",thinking_level:"high"});
  assert.equal(draft.approved,false);
  assert.equal(draft.executed,false);
  assert.equal(draft.requiresOwnerCard,true);
  for (const i of [0,1,2,4,-1,5,"3"]) assert.throws(()=>modelDraft(r,i,policy,data,now));
  assert.throws(()=>modelDraft(r,3,{...policy,spaceId:"otro"},data,now));
  assert.throws(()=>modelDraft(r,3,policy,data,new Date(week.expires)));
  for (const patch of [{busy:true},{updatedAt:new Date(0)},{thinkingLevel:null},{modelId:"otro"}]) {
    const changed=structuredClone(data);
    Object.assign(changed.agents[3],patch);
    assert.throws(()=>modelDraft(r,3,policy,changed,now));
  }
  policy.members[3].weeklyUsd=9;
  assert.throws(()=>modelDraft(r,3,policy,data,now));
});

test("cinco fichas individuales con riesgos, comprobación y recuperación sin delegar permisos",async()=>{
  const {decisionDraft}=await import("./native.mjs");
  const {data,policy}=sample();
  for(const agent of data.agents) Object.assign(agent,{updatedAt:now,busy:false,thinkingLevel:null});
  data.routines[0].updatedAt=now;
  const r=JSON.parse(JSON.stringify(review(data,policy,week)));
  const prepare=(i,input=data,config=policy)=>decisionDraft(r,i,config,input,now);
  const {summary}=await import("./summary.mjs");
  const sections=summary(r,now).split("¿Sí o no?");
  for(const [i,p] of r.proposals.entries()) {
    const d=prepare(i);
    assert.equal(d.executed,false);
    assert.equal(d.approved,false);
    assert.ok(d.risk && d.check && d.rollback);
    for (const detail of [d.risk,d.check,d.rollback]) assert.ok(sections[i].includes(detail));
    assert.deepEqual(d.proposal,p);
    assert.equal(d.route,i===3?"owner-card":"manual");
    assert.equal("draft" in d,i===3);
    assert.equal(d.targets.length,[0,2,1,1,1][i]);
  }
  assert.throws(()=>prepare(0,data,{...policy,required:[]}));
  assert.throws(()=>prepare(0,data,{...policy,spaceId:"x"}));
  assert.throws(()=>prepare(-1));
  assert.throws(()=>prepare(5));
  assert.throws(()=>decisionDraft(r,0,policy,data,new Date(week.expires)));
  for (const [i,agent] of [[1,0],[1,1],[2,2],[4,4]]) {
    const changed=structuredClone(data);
    changed.agents[agent].updatedAt=new Date(0);
    assert.throws(()=>prepare(i,changed));
    changed.agents[agent].busy=true;
    assert.throws(()=>prepare(i,changed));
  }
  for(const update of [{managed:true},{updatedAt:null},{updatedAt:new Date(0)}]) {
    const changed=structuredClone(data);
    Object.assign(changed.routines[0],update);
    assert.throws(()=>prepare(4,changed));
  }
});

test("una lectura posterior confirma solo la configuración, nunca la decisión ni su autoría",async()=>{
  const {modelState}=await import("./native.mjs");
  const {data,policy}=sample();
  const bot=data.agents[3];
  Object.assign(bot,{updatedAt:new Date(+now-100),modelProvider:"old",modelId:"big",thinkingLevel:"low",busy:false});
  const r=JSON.parse(JSON.stringify(review(data,policy,week)));
  const check=(change={},config=policy)=>modelState(r,3,config,{agents:[{...bot,...change}]},now);
  assert.throws(()=>check());
  Object.assign(bot,{updatedAt:now,modelProvider:"local",modelId:"small"});
  const state=check();
  assert.ok(state.configurationMatches);
  assert.equal(state.approvalVerified,false);
  assert.equal(state.executionVerified,false);
  for (const change of [{id:"other"},{updatedAt:new Date(+now-100)},{updatedAt:null},
    {modelId:"big"},{modelProvider:"old"},{thinkingLevel:null}]) assert.throws(()=>check(change));
  assert.throws(()=>check({},{...policy,userId:"other"}));
  assert.throws(()=>modelState(r,3,policy,data,new Date(week.expires)));
  assert.throws(()=>modelState(r,1,policy,data,now));
  policy.members[3].protected=true;
  assert.throws(()=>check());
});

test("las observaciones de organización no acreditan aprobaciones ni traspasos",async()=>{
  const {decisionState}=await import("./native.mjs");
  const {data,policy}=sample();
  for(const agent of data.agents) Object.assign(agent,{updatedAt:new Date(+now-500),busy:false});
  Object.assign(data.routines[0],{updatedAt:new Date(+now-500)});
  const r=JSON.parse(JSON.stringify(review(data,policy,week)));
  const check=(i,extra={})=>decisionState(r,i,policy,{...data,remainingBinding:false,remainingWork:false,remainingTickets:[],...extra},now);
  assert.equal(check(0).observation,"sin evidencia de borrador");
  for(const i of [1,2]) {
    const {id,into}=r.proposals[i];
    const agents=data.agents.filter(p=>p.id!==id);
    const archive={id,archivedAt:now};
    assert.throws(()=>check(i,{agents}));
    assert.throws(()=>check(i,{archive}));
    assert.throws(()=>check(i,{agents,archive:{id,archivedAt:new Date(0)}}));
    for (const remainingWork of [true,undefined]) assert.throws(()=>check(i,{agents,archive,remainingWork}));
    for (const remainingBinding of [true,undefined]) assert.throws(()=>check(i,{agents,archive,remainingBinding}));
    const result=check(i,{agents,archive});
    assert.equal(result.executionVerified,false);
    assert.equal(result.approvalVerified,false);
    if (into) {
      assert.match(result.manualCheck,/traspaso/);
      assert.throws(()=>check(i,{agents:agents.filter(p=>p.id!==into),archive}));
    }
  }
  const routine={...data.routines[0],updatedAt:now,active:false};
  assert.equal(check(4,{routine}).observation,"rutina inactiva");
  assert.throws(()=>check(4));
  for(const patch of [{active:true},{managed:true},{id:"otro"},{botId:"otro"},{updatedAt:new Date(0)}])
    assert.throws(()=>check(4,{routine:{...routine,...patch}}));
  assert.throws(()=>decisionState(r,4,{...policy,spaceId:"otro"},{...data,routine},now));
});

test("una fusión requiere las mismas fichas en destino y ninguna restante en origen",async()=>{
  const {decisionState}=await import("./native.mjs");
  const {data,policy}=sample();
  for(const bot of data.agents) bot.updatedAt=new Date(+now-500);
  data.agents[1].boardTickets=["ticket"];
  data.agents[2].boardTickets=["pendiente"];
  const r=review(data,policy,week);
  assert.ok(!r.proposals.some(p=>p.kind==="retirar"));
  const index=r.proposals.findIndex(p=>p.kind==="fusionar");
  const check=(boardTickets,remainingTickets)=>decisionState(r,index,policy,{
    remainingBinding:false,remainingWork:false,agents:[{id:"a",boardTickets}],archive:{id:"b",archivedAt:now},remainingTickets
  },now);
  assert.throws(()=>check(["otra"],[]));
  assert.throws(()=>check(["ticket"],["nueva"]));
  assert.throws(()=>check(["ticket"],undefined));
  assert.equal(check(["otra","ticket"],[]).matchingBoardTickets,1);
  const {transferState}=await import("./native.mjs");
  const checkFirst=(busy=false,routines=[])=>transferState(r,index,policy,{remainingBinding:false,remainingWork:false,remainingTickets:[],routines,
    agents:[{id:"a",boardTickets:["ticket"]},{id:"b",busy,externalBinding:false,internalWork:false,boardTickets:[]}]},now);
  assert.equal(checkFirst().archivedAt,null);
  assert.throws(()=>checkFirst(true));
  assert.throws(()=>checkFirst(false,[{botId:"b"}]));
  const vote={index,vote:"sí",signature:sign(null,message(r.reportId,index,"sí"),keys.privateKey).toString("base64")};
  const result=rehearse(r,[vote],keys.publicKey,now);
  assert.deepEqual(result.people[0].boardTickets,["ticket"]);
  assert.deepEqual(result.people[1].boardTickets,[]);
});

test("sin inventario interno o con tareas pendientes no se recomienda archivar el origen",()=>{
  for (const state of [true,undefined]) {
    const {data,policy}=sample();
    for(const agent of data.agents.slice(1,3)) agent.internalWork=state;
    const r=review(data,policy,week);
    assert.equal(r.proposals.some(p=>["retirar","fusionar"].includes(p.kind)),false);
    assert.ok(r.proposals.some(p=>p.kind==="modelo"));
  }
});

test("un vínculo externo o la falta de inventario impiden recomendar el archivo",async()=>{
  const {decisionDraft}=await import("./native.mjs");
  for (const state of [true,undefined]) {
    const {data,policy}=sample();
    for(const agent of data.agents) Object.assign(agent,{updatedAt:now,busy:false});
    const original=review(data,policy,week);
    for(const agent of data.agents.slice(1,3)) agent.externalBinding=state;
    const r=review(data,policy,week);
    assert.equal(r.proposals.some(p=>["retirar","fusionar"].includes(p.kind)),false);
    for(const i of [1,2]) assert.throws(()=>decisionDraft(original,i,policy,data,now));
    assert.ok(r.proposals.some(p=>p.kind==="modelo"));
  }
});

test("el recibo de modelo distingue la operación de la propuesta y nunca permite repetirla",async()=>{
  const {compareModelReceipt}=await import("./receipt.mjs");
  const {data,policy}=sample();
  const bot=data.agents[3];
  Object.assign(bot,{modelProvider:"demo",modelId:"old",thinkingLevel:"low",updatedAt:new Date(+now-5000)});
  const original=review(data,policy,week);
  const evidence={botId:"d",effectId:"fixture",provider:"local",model:"small",level:"low",
    oldProvider:"demo",oldModel:"old",oldLevel:"low",decision:"allow",status:"completed",success:true,
    createdAt:new Date(+now-4000),decidedAt:new Date(+now-3000),updatedAt:new Date(+now-1000)};
  Object.assign(bot,{modelProvider:"local",modelId:"small",updatedAt:new Date(+now-2000)});
  const check=patch=>compareModelReceipt(original,3,policy,{...data,evidence:{...evidence,...patch}},now);
  assert.equal(check().reportLinkVerified,false);
  // A matching final model is insufficient if the decision was logged later.
  assert.throws(()=>check({decidedAt:new Date(+now-1500)}));
  assert.throws(()=>check({decidedAt:new Date(+now-500)}));
  assert.equal(check({decidedAt:bot.updatedAt}).configurationMatches,true);
  assert.equal(check().authorizesExecution,false);
  for(const patch of [{botId:"a"},{oldProvider:"other"},{oldModel:"other"},{oldLevel:null},
    {level:"high"},{success:false},{decision:"deny"},{status:"approved"},{updatedAt:new Date(+now-2500)}])
    assert.throws(()=>check(patch));
  assert.equal(check({decision:"deny",status:"denied",success:false,emptyResult:true}).decision,"deny");
});

test("vínculo local único mientras la tarjeta sigue pendiente, sin permiso de ejecución",async t=>{
  const {linkCard,checkLink}=await import("./link.mjs");
  const {mkdtempSync,rmSync,readdirSync}=await import("node:fs");
  const {tmpdir}=await import("node:os");
  const {join}=await import("node:path");
  const dir=mkdtempSync(join(tmpdir(),"rrhh-link-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {data,policy}=sample();
  Object.assign(data.agents[3],{modelProvider:"demo",modelId:"old",thinkingLevel:null,
    updatedAt:new Date(+now-4000),busy:false});
  const report=review(data,policy,week);
  const card={kind:"ask",status:"pending",approvalEffectId:"e",actions:[{id:"allow"},{id:"deny"}]};
  const evidence={botId:"d",effectId:"e",runId:"r",provider:"local",model:"small",level:null,
    oldProvider:"demo",oldModel:"old",oldLevel:null,status:"intended",emptyResult:true,
    createdAt:new Date(+now-3000),observedAt:new Date(+now-2000)};
  const save=(patch={},change={})=>linkCard(dir,{...card,...patch},report,3,policy,
    {...data,evidence:{...evidence,...change}},now);
  assert.throws(()=>save({actions:[...card.actions,{id:"always"}]}));
  assert.throws(()=>save({status:"answered"}));
  assert.throws(()=>save({approvalEffectId:"otro"}));
  assert.throws(()=>save({},{status:"completed"}));
  assert.throws(()=>save({},{oldModel:"distinto"}));
  assert.equal(save().authorizesExecution,false);
  assert.throws(()=>save());
  assert.throws(()=>save({approvalEffectId:"otro"},{effectId:"otro"}));
  assert.equal(readdirSync(dir).length,2);
  const receipt={reportId:report.reportId,index:3,effectId:"e",reportLinkVerified:false};
  const verify=patch=>checkLink(dir,receipt,{...evidence,updatedAt:now,decidedAt:now,...patch});
  assert.equal(verify().localLinkMatches,true);
  assert.equal(verify().authorizesExecution,false);
  assert.throws(()=>verify({runId:"otro"}));
  assert.throws(()=>verify({decidedAt:evidence.createdAt}));
});

test("la captura conserva la pausa nativa y descarta turnos ajenos y errores sin reintentos",async()=>{
  const {captureModelPause}=await import("./capture.mjs");
  const {policy,data}=sample();
  const selected={folder:"unused",policy,report:review(data,policy,lastWeek()),index:3,
    runId:"r",threadId:"t",botId:"director"};
  const input={runId:"r",threadId:"t",botId:"director",spaceId:policy.spaceId,
    blocks:[{kind:"ask",approvalEffectId:"e",status:"pending",actions:[{id:"allow"},{id:"deny"}]}]};
  let calls=0,reads=0;
  const paused={continuationRunId:null};
  const events={async pauseRunForInput(){calls++;return paused;}};
  const read=async()=>{reads++;throw Error("private");};
  const adapter=captureModelPause(events,selected,read);
  for(const patch of [{runId:"other"},{threadId:"other"},{spaceId:"other"},{botId:"other"},{blocks:[]}])
    assert.equal(await adapter.pauseRunForInput({...input,...patch}),paused);
  assert.equal(reads,0);
  assert.equal(await adapter.pauseRunForInput(input),paused);
  assert.equal(adapter.status(),"unconfirmed");
  assert.equal(calls,6);
  assert.equal(reads,1);
  const failed=captureModelPause({pauseRunForInput:async()=>false},selected,read);
  assert.equal(await failed.pauseRunForInput(input),false);
  assert.equal(reads,1);
  const error=captureModelPause({pauseRunForInput:async()=>{throw Error("pause");}},selected,read);
  await assert.rejects(error.pauseRunForInput(input),/pause/);
  assert.equal(reads,1);
});

test("el worker respeta la pausa con selección ausente, dañada o de otro turno",async t=>{
  const {withModelCapture}=await import("./worker.mjs");
  const {mkdtempSync,writeFileSync,rmSync}=await import("node:fs");
  const {tmpdir}=await import("node:os");
  const {join}=await import("node:path");
  const {digest}=await import("./review.mjs");
  const folder=mkdtempSync(join(tmpdir(),"rrhh-worker-"));
  t.after(()=>rmSync(folder,{recursive:true,force:true}));
  let calls=0;
  const events={pauseRunForInput:async()=>++calls};
  const warnings=[];
  const worker=withModelCapture(events,folder,code=>warnings.push(code));
  const input={runId:"r",blocks:[{approvalEffectId:"e"}]};
  assert.equal(await worker.pauseRunForInput(input),1);
  assert.deepEqual(warnings,[]);
  const path=join(folder,digest(["run","r"])+".selection.json");
  writeFileSync(path,"private");
  assert.equal(await worker.pauseRunForInput(input),2);
  writeFileSync(path,JSON.stringify({runId:"other"}));
  assert.equal(await worker.pauseRunForInput(input),3);
  assert.deepEqual(warnings,["rrhh.capture_unconfirmed","rrhh.capture_unconfirmed"]);
});

test("seguimiento semanal sin inferir decisiones de simulaciones o enlaces incompletos",async t=>{
  const {followup}=await import("./followup.mjs");
  const {linkCard,proposalPath}=await import("./link.mjs");
  const {mkdtempSync,rmSync,writeFileSync}=await import("node:fs");
  const {tmpdir}=await import("node:os");
  const {join}=await import("node:path");
  const dir=mkdtempSync(join(tmpdir(),"rrhh-followup-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const {data,policy}=sample();
  const bot=data.agents[3];
  Object.assign(bot,{modelProvider:"demo",modelId:"old",thinkingLevel:null,
    updatedAt:new Date(+now-5000),busy:false});
  const report=review(data,policy,week);
  writeFileSync(join(dir,report.reportId+".simulation.json"),'{"decision":"allow"}');
  const evidence={botId:"d",effectId:"e",runId:"r",provider:"local",model:"small",level:null,
    oldProvider:"demo",oldModel:"old",oldLevel:null,status:"intended",emptyResult:true,
    createdAt:new Date(+now-4000),observedAt:new Date(+now-3500)};
  let reads=0;
  const read=async(p,w,target)=>{
    reads++;
    assert.deepEqual(target,{kind:"model-receipt",effectId:"e"});
    return {...data,evidence};
  };
  const check=()=>followup(dir,report,policy,read,now);
  assert.deepEqual((await check()).rows.map(r=>r.status),
    ["revisión manual","revisión manual","revisión manual","sin enlace","revisión manual"]);
  await assert.rejects(followup(dir,report,{...policy,userId:"otro"},read,now));
  await assert.rejects(followup(dir,report,policy,read,new Date(week.expires)));
  assert.equal(reads,0);
  linkCard(dir,{kind:"ask",status:"pending",approvalEffectId:"e",actions:[{id:"allow"},{id:"deny"}]},
    report,3,policy,{...data,evidence},now);
  assert.equal((await check()).rows[3].status,"sin confirmar");
  Object.assign(evidence,{decision:"deny",status:"denied",decidedAt:new Date(+now-3000),updatedAt:now});
  assert.equal((await check()).rows[3].status,"denegación registrada");
  Object.assign(evidence,{decision:"allow",status:"completed",success:true,emptyResult:false});
  assert.equal((await check()).rows[3].status,"sin confirmar");
  Object.assign(bot,{modelProvider:"local",modelId:"small",updatedAt:new Date(+now-2000)});
  evidence.decidedAt=new Date(+now-1000);
  assert.equal((await check()).rows[3].status,"sin confirmar");
  evidence.decidedAt=new Date(+now-3000);
  const result=await check();
  assert.equal(result.rows[3].status,"cambio comprobado");
  assert.equal(result.authorizesExecution,false);
  assert.ok(!JSON.stringify(result).includes("effectId"));
  rmSync(proposalPath(dir,report.reportId,3));
  assert.equal((await check()).rows[3].status,"sin enlace");
});

test("el gasto de otros modelos no justifica sustituir el actual",()=>{
  const {data,policy}=sample();
  const row=data.usage[0];
  const proposed=()=>review(data,policy,week).proposals.some(p=>p.kind==="modelo");
  for (const amount of [undefined,"0","1.99","2","Infinity","4"]) {
    row.currentModelConfirmed=amount;
    assert.equal(proposed(),false);
  }
  row.currentModelConfirmed="2.01";
  assert.equal(proposed(),true);
  data.agents[3].modelProvider=null;
  assert.equal(proposed(),false);
});

test("no ofrece alternativas con espacios exteriores o controles",()=>{
  for (const value of [" local ","small\u0007evil","x\n","a\u0085b","small\u200b","a\u202eb","a\u2028b","a\u2029b"]) {
    for (const field of ["model","provider","modelProvider","modelId","thinkingLevel"]) {
      const {data,policy}=sample();
      const target=["model","provider"].includes(field)?policy.members[3].alternative:data.agents[3];
      target[field]=value;
      assert.equal(review(data,policy,week).proposals.some(p=>p.kind==="modelo"),false,field);
    }
  }
});

test("el resumen muestra los controles de dirección sin alterar el texto",async()=>{
  const {summary}=await import("./summary.mjs");
  const {data,policy}=sample();
  policy.required.push("le\u202egal");
  data.routines[0].id=data.results[4].routineId="a\u2028b";
  const text=summary(review(data,policy,week),now);
  assert.doesNotMatch(text,/[\u202e\u2028]/);
  assert.ok(text.includes("le\\u202egal") && text.includes("a\\u2028b"));
});

test("una lectura lenta devuelve la pausa ya confirmada sin repetirla",async()=>{
  const {captureModelPause}=await import("./capture.mjs");
  const selection={folder:"unused",policy,report,index:3,runId:"r",threadId:"t",botId:"director"};
  let calls=0;
  const events={async pauseRunForInput(){calls++;return true;}};
  const adapter=captureModelPause(events,selection,()=>new Promise(()=>{}),5);
  const card={kind:"ask",status:"pending",approvalEffectId:"e",actions:[{id:"allow"},{id:"deny"}]};
  assert.equal(await adapter.pauseRunForInput({...selection,spaceId:policy.spaceId,blocks:[card]}),true);
  assert.equal(calls,1);
  assert.equal(adapter.status(),"unconfirmed");
});

test("Dirección exige tres dictámenes separados del informe vigente sin atribuir votos",async()=>{
  const {teamReview}=await import("./opinions.mjs");
  const opinions=["costes","resultados","organizacion"].map(area=>({
    area,reportId:report.reportId,
    checks:report.proposals.map((_,index)=>({index,finding:"sin_objecion"}))
  }));
  const result=teamReview(report,opinions,now);
  assert.equal(result.draft.match(/¿Sí o no\?/g).length,5);
  assert.equal(result.authorizesExecution,false);
  assert.equal(result.authorshipVerified,false);
  const partial=teamReview(report,opinions.slice(1),now);
  assert.deepEqual(partial.missing,["costes"]);
  assert.equal(partial.draft,undefined);
  assert.throws(()=>teamReview(report,[...opinions,opinions[0]],now));
  assert.throws(()=>teamReview(report,opinions,new Date(week.expires)));
  assert.throws(()=>teamReview({...report,scope:"otro"},opinions,now));
  for (const patch of [{reportId:"otro"},{area:"direccion"},{approved:true},{checks:[]}])
    assert.throws(()=>teamReview(report,[{...opinions[0],...patch}],now));
  for (const patch of [{index:1},{index:-1},{index:5},{finding:"sí"},{vote:"no"}]) {
    const copy=structuredClone(opinions);
    Object.assign(copy[0].checks[0],patch);
    assert.throws(()=>teamReview(report,copy,now));
  }
  opinions[0].checks[3].finding="faltan_datos";
  opinions[2].checks[0].finding="revisar";
  const held=teamReview(report,opinions,now);
  assert.equal(held.draft,undefined);
  assert.deepEqual(held.concerns,[{area:"costes",index:3,finding:"faltan_datos"},
    {area:"organizacion",index:0,finding:"revisar"}]);
});
