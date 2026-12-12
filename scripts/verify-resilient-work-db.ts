import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdtemp, writeFile, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import EmbeddedPostgres from "embedded-postgres";
import { createDb, asSystem, admitParkedWorkRun, holdResumedWorkRun, delegateWork, reconcileWork, saveWorkState, workStatus, controlWorkTree, settleObservedShell } from "@mycellios/db";
import { nativeWorkProjectSession } from "@mycellios/core";
import { reconcileWorkStops } from "../packages/adapters/src/work-stop-reconciler.js";

// Synthetic loopback cluster only. Do not load .env, credentials, existing users or models.
process.env.RAKAZO_PROJECT_LOCAL = "1";
process.env.CONTENT_ENCRYPTION = "off";
const server = createServer(); await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as {port:number}).port; await new Promise<void>(resolve => server.close(()=>resolve()));
const directory = await mkdtemp(path.join(tmpdir(), "mycellios-work-db-"));
// The temporary cluster's dedicated OS user must be able to traverse its parent.
if (process.platform !== "win32" && process.getuid?.() === 0) await chmod(directory, 0o755);
const password = randomBytes(24).toString("hex");
const database = new EmbeddedPostgres({ databaseDir: path.join(directory, "pg"), port, user: "postgres",
  password, persistent: true, createPostgresUser: process.platform !== "win32" && process.getuid?.() === 0,
  autoRehydrateSymlinks: true, onLog: ()=>{}, onError: ()=>{} });
let db: ReturnType<typeof createDb> | undefined;
const checks: string[] = [];
try {
  await database.initialise(); await database.start();
  const url = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
  await promisify(execFile)(process.execPath, [path.resolve("node_modules/prisma/build/index.js"), "db", "push", "--config", "packages/db/prisma.config.ts"],
    { cwd: process.cwd(), windowsHide: true, env: {...process.env, DATABASE_URL:url, DATABASE_MIGRATION_URL:url}, maxBuffer: 1024*1024 });
  // Exercise the actual additive migration on this brand-new, empty loopback schema.
  const migrationClient = database.getPgClient(); await migrationClient.connect();
  try {
    const columns = ["workPlan","parentTaskId","delegationRootId","delegationKey","delegationState","delegationRevision","delegatedRunId","expectedResult","resources","dependencies","returnRunId","returnedToParentAt","delegationCheckedAt","workStopPending","workStopTargets"];
    await migrationClient.query("ALTER TABLE tasks " + columns.map(name => `DROP COLUMN "${name}" CASCADE`).join(", "));
    await migrationClient.query(await readFile("packages/db/prisma/migrations/20261104180000_durable_work_delegation/migration.sql","utf8"));
    checks.push("actual additive migration applies to the isolated loopback schema");
  } finally { await migrationClient.end(); }
  db = createDb(url, { encryptContent: false, applicationName: "synthetic-work-acceptance" });
  const prisma = asSystem(db.prisma, "isolated synthetic durable work acceptance");
  const suffix = randomUUID(); const scope={ spaceId:`space-${suffix}`, userId:`user-${suffix}` };
  await prisma.user.create({ data:{id:scope.userId,name:"Synthetic owner",email:`${suffix}@example.invalid`} });
  await prisma.organization.create({data:{id:`org-${suffix}`,name:"Synthetic",slug:suffix,createdAt:new Date()}});
  await prisma.space.create({data:{id:scope.spaceId,organizationId:`org-${suffix}`,name:"Synthetic"}});
  const bots=[];
  for(let index=0;index<4;index++) bots.push(await prisma.bot.create({data:{...scope,name:`Synthetic Mico ${index}`,color:"green",thread:{create:{...scope}}},include:{thread:true}}));
  const parent=await prisma.task.create({data:{...scope,botId:bots[0]!.id,threadId:bots[0]!.thread!.id,prompt:"Prepare and verify synthetic files only",status:"running"}});
  const run=await prisma.run.create({data:{...scope,botId:parent.botId,threadId:parent.threadId,taskId:parent.id,status:"running",trigger:"user",leaseOwner:"synthetic-worker",leaseFence:1,leaseExpiresAt:new Date(Date.now()+60000)}});
  const source={...scope,id:run.id,taskId:parent.id,botId:parent.botId,threadId:parent.threadId,leaseOwner:"synthetic-worker",leaseFence:1};
  const input={key:`delegate-${suffix}`,botId:bots[1]!.id,instruction:"Produce synthetic A",expectedResult:"A exists and was checked",resources:["workspace:C:/Synthetic/App"]};
  const shellKey=`pending-shell-${suffix}`;
  await prisma.externalEffect.create({data:{spaceId:scope.spaceId,runId:run.id,kind:'shell',idempotencyKey:shellKey,status:'completed',request:{command:'synthetic command receipt only'},result:{running:true}}});
  await assert.rejects(delegateWork(prisma,source,input));
  await settleObservedShell(prisma,source,{commandId:`${run.id}:${shellKey}`,runId:run.id,code:7,stdout:'',stderr:'synthetic known failure'});
  checks.push("pending commands block overlapping delegation until their real observed result is settled");
  const [one,replayed]=await Promise.all([delegateWork(prisma,source,input),delegateWork(prisma,source,input)]);
  assert.equal(one.taskId,replayed.taskId);assert.equal(await prisma.task.count({where:{parentTaskId:parent.id}}),1);
  checks.push("concurrent duplicate delegation creates one child");
  await assert.rejects(delegateWork(prisma,{...source,spaceId:"foreign-space"},{...input,key:`foreign-${suffix}`}));
  await assert.rejects(delegateWork(prisma,source,{...input,key:`cycle-${suffix}`,dependencies:[parent.id]}));
  checks.push("cross-Space access and parent dependency cycles are refused");
  const two=await delegateWork(prisma,source,{...input,key:`second-${suffix}`,botId:bots[2]!.id,instruction:"Produce synthetic B",dependencies:[one.taskId]});
  const three=await delegateWork(prisma,source,{...input,key:`third-${suffix}`,botId:bots[3]!.id,instruction:"Produce synthetic C",resources:['workspace:c:/synthetic/app/src']});
  const isolated=await prisma.task.findUniqueOrThrow({where:{id:one.taskId},include:{thread:true}});
  assert.equal(isolated.thread.taskBotId,bots[1]!.id);assert.notEqual(isolated.threadId,bots[1]!.thread!.id);
  await assert.rejects(delegateWork(prisma,source,{...input,key:`unchanged-${suffix}`}));
  checks.push("delegated tasks have independent Mico conversations and repeated unchanged assignments are refused");
  await prisma.run.update({where:{id:run.id},data:{status:"completed",leaseOwner:null,leaseExpiresAt:null}});
  await Promise.all([reconcileWork(prisma),reconcileWork(prisma)]);
  const first=await prisma.task.findUniqueOrThrow({where:{id:one.taskId}});
  assert.ok(first.delegatedRunId);assert.equal(await prisma.run.count({where:{taskId:one.taskId}}),1);
  assert.equal((await prisma.task.findUniqueOrThrow({where:{id:two.taskId}})).delegatedRunId,null);
  assert.equal((await prisma.task.findUniqueOrThrow({where:{id:three.taskId}})).delegatedRunId,null);
  checks.push("two reconcilers dispatch once; dependent work waits");
  const durableRun=first.delegatedRunId;
  // New DB client represents a restarted worker; the queued run is the durable outbox.
  const restarted=createDb(url,{encryptContent:false});
  try {await reconcileWork(asSystem(restarted.prisma,"synthetic restart"));}
  finally {await restarted.prisma.$disconnect();await restarted.pool.end();}
  assert.equal((await prisma.task.findUniqueOrThrow({where:{id:one.taskId}})).delegatedRunId,durableRun);
  checks.push("restart and missed publication do not create another child execution");
  await prisma.run.update({where:{id:durableRun!},data:{status:"completed"}});
  await reconcileWork(prisma);
  const second=await prisma.task.findUniqueOrThrow({where:{id:two.taskId}});assert.ok(second.delegatedRunId);
  await prisma.run.update({where:{id:second.delegatedRunId!},data:{status:"failed",error:"synthetic expected failure"}});
  await reconcileWork(prisma);
  const third=await prisma.task.findUniqueOrThrow({where:{id:three.taskId}});assert.ok(third.delegatedRunId);
  await prisma.run.update({where:{id:third.delegatedRunId!},data:{status:'completed'}});
  checks.push("Windows ancestor resource reservations serialize independent children until ownership is released");
  await reconcileWork(prisma);await reconcileWork(prisma);
  const resumed=await prisma.task.findUniqueOrThrow({where:{id:parent.id}});assert.ok(resumed.returnRunId);
  assert.equal(await prisma.run.count({where:{taskId:parent.id,trigger:"task_return"}}),1);
  assert.equal((await workStatus(prisma,{...scope,taskId:parent.id})).find(task=>task.id===two.taskId)?.delegationState,"failed");
  checks.push("failure returns durably to the parent once, without claiming success");
  const cards=await prisma.message.findMany({where:{threadId:parent.threadId,clientNonce:{startsWith:"delegation-report:"}},select:{role:true,blocks:true,clientNonce:true}});
  // Only the first assignment has returned (a partial return); the others wait for the next one.
  assert.equal(cards.length,1);assert.equal(cards[0]!.role,"system");assert.equal(cards[0]!.clientNonce,`delegation-report:${one.taskId}`);
  const card=(cards[0]!.blocks as Array<{kind:string;outcome:string;fromBotId:string;taskId:string}>)[0];
  assert.equal(card?.kind,"task_report");assert.equal(card?.outcome,"completed");assert.equal(card?.fromBotId,bots[1]!.id);
  assert.equal(card?.taskId,first.threadId);
  checks.push("a returned assignment leaves one result card linking its conversation, also across repeated reconciliation");
  const fresh=await prisma.run.update({where:{id:resumed.returnRunId!},data:{status:"running",leaseOwner:"new-worker",leaseFence:2}});
  const owner={...source,id:fresh.id,leaseOwner:"new-worker",leaseFence:2};
  await saveWorkState(prisma,owner,{version:1,steps:[{id:"verify",title:"Verify synthetic output",status:"running"}],count:1,nextCount:0,repairs:0});
  await prisma.run.update({where:{id:fresh.id},data:{leaseFence:3}});
  await assert.rejects(saveWorkState(prisma,owner,{version:1,steps:[]}));
  assert.equal(((await prisma.task.findUniqueOrThrow({where:{id:parent.id}})).workPlan as {version:number}).version,1);
  checks.push("work checkpoints survive restart and reject an obsolete lease fence");
  const current=await prisma.task.findUniqueOrThrow({where:{id:parent.id}});
  const paused=await controlWorkTree(prisma,scope,{taskId:parent.id,expectedRevision:current.delegationRevision,action:'pause'});
  assert.equal(paused.paused,true);
  assert.equal((await prisma.run.findUniqueOrThrow({where:{id:fresh.id}})).status,'cancelled');
  await assert.rejects(controlWorkTree(prisma,scope,{taskId:parent.id,expectedRevision:paused.revision,action:'resume'}));
  const cancelledJobs:string[]=[];
  await reconcileWorkStops({prisma,sandbox:{} as never,jobs:{cancel:async(key:string)=>{cancelledJobs.push(key);}} as never},scope);
  assert.equal((await prisma.task.findUniqueOrThrow({where:{id:parent.id}})).workStopPending,false);
  const reassigned=await controlWorkTree(prisma,scope,{taskId:parent.id,expectedRevision:paused.revision,action:'reassign',botId:bots[3]!.id});
  assert.equal(reassigned.paused,false);
  const newOwner=await prisma.task.findUniqueOrThrow({where:{id:parent.id}});
  assert.equal(newOwner.botId,bots[3]!.id);assert.notEqual(newOwner.threadId,bots[3]!.thread!.id);
  const transferredThread=await prisma.thread.findUniqueOrThrow({where:{id:newOwner.threadId}});
  assert.equal(transferredThread.taskBotId,bots[3]!.id);
  assert.equal((await prisma.run.findUniqueOrThrow({where:{id:fresh.id}})).threadId,parent.threadId);
  assert.ok(newOwner.prompt.includes('inspect command_status'));
  await assert.rejects(controlWorkTree(prisma,scope,{taskId:parent.id,expectedRevision:paused.revision,action:'pause'}));
  checks.push("pause persists teardown; reassignment waits, preserves independent chats and prior run history, and rejects stale controls");
  const micoThread=await prisma.thread.create({data:{...scope,taskBotId:bots[0]!.id,projectKey:`mico:${bots[0]!.id}`,taskKey:`mico-task:${bots[0]!.id}:${suffix}`}});
  const micoTask=await prisma.task.create({data:{...scope,botId:bots[0]!.id,threadId:micoThread.id,prompt:"Synthetic ordinary Mico task",status:"running"}});
  const micoRun=await prisma.run.create({data:{...scope,botId:bots[0]!.id,threadId:micoThread.id,taskId:micoTask.id,status:"running",trigger:"user",leaseOwner:"synthetic-worker",leaseFence:1,leaseExpiresAt:new Date(Date.now()+60000)}});
  const micoChild=await delegateWork(prisma,{...micoRun,leaseOwner:"synthetic-worker"},{key:`mico-${suffix}`,botId:bots[1]!.id,instruction:"Synthetic reply only",expectedResult:"Synthetic reply",resources:["none"]});
  const childTask=await prisma.task.findUniqueOrThrow({where:{id:micoChild.taskId}});
  const childThread=await prisma.thread.findUniqueOrThrow({where:{id:childTask.threadId}});
  assert.equal(childThread.projectKey,`work:${micoTask.id}`);
  assert.equal(nativeWorkProjectSession(childThread,childTask),undefined);
  checks.push("delegation from an ordinary Mico tab retains the receiving Mico workspace without inventing a local project binding");
  // Development project conversations use the product's `project:<id>` / `project-task:<key>` keys.
  const projectKey=`project:synthetic-${suffix}`;
  await prisma.thread.update({where:{id:micoThread.id},data:{projectKey,taskKey:`project-task:${suffix}`}});
  const projectChild=await delegateWork(prisma,{...micoRun,leaseOwner:"synthetic-worker"},{key:`project-${suffix}`,botId:bots[1]!.id,instruction:"Synthetic explicit project task",expectedResult:"Project result",resources:["none"]});
  const projectChildTask=await prisma.task.findUniqueOrThrow({where:{id:projectChild.taskId}});
  const projectChildThread=await prisma.thread.findUniqueOrThrow({where:{id:projectChildTask.threadId}});
  assert.equal(projectChildThread.projectKey,projectKey);
  assert.equal(nativeWorkProjectSession(projectChildThread,projectChildTask),projectChildThread.id);
  checks.push("explicit project delegation still requires its independently admitted native binding");

  // Reservations per machine (specs/mico-progress): the 2026-12-06 incident and the PC's return,
  // in a Space of its own so the work above holds nothing here.
  const machineSuffix=randomUUID(),machines={spaceId:`space-${machineSuffix}`,userId:`user-${machineSuffix}`};
  await prisma.user.create({data:{id:machines.userId,name:"Synthetic owner",email:`${machineSuffix}@example.invalid`}});
  await prisma.organization.create({data:{id:`org-${machineSuffix}`,name:"Synthetic",slug:machineSuffix,createdAt:new Date()}});
  await prisma.space.create({data:{id:machines.spaceId,organizationId:`org-${machineSuffix}`,name:"Synthetic"}});
  await prisma.member.create({data:{id:`member-${machineSuffix}`,userId:machines.userId,organizationId:`org-${machineSuffix}`,role:"owner",createdAt:new Date()}});
  await prisma.spaceMember.create({data:{id:`space-member-${machineSuffix}`,userId:machines.userId,organizationId:`org-${machineSuffix}`,spaceId:machines.spaceId,role:"owner",createdAt:new Date()}});
  const placedMico=async(name:string,kind?:string,home?:string)=>{
    const computer=kind?await prisma.computer.create({data:{...machines,scope:kind==="desktop"?"dedicated":"isolated",scopeKey:`${name}-${machineSuffix}`,homeKey:`${name}-home-${machineSuffix}`,kind}}):undefined;
    const bot=await prisma.bot.create({data:{...machines,name,color:"green",computerId:computer?.id,thread:{create:{...machines}}},include:{thread:true}});
    if(home)await prisma.desktopBotDevice.create({data:{...machines,botId:bot.id,deviceKey:home}});
    return bot;
  };
  const leadMico=await placedMico("lead");
  const macMico=await placedMico("mac","desktop","mac-key"),macCodex=await placedMico("mac-codex","desktop","mac-key");
  const studioCodex=await placedMico("studio-codex","desktop","studio-key"),serverPi=await placedMico("server-pi","docker");
  const roaming=await placedMico("roaming","desktop");
  const leadTask=await prisma.task.create({data:{...machines,botId:leadMico.id,threadId:leadMico.thread!.id,prompt:"Synthetic machine reservations",status:"running"}});
  const leadRun=await prisma.run.create({data:{...machines,botId:leadTask.botId,threadId:leadTask.threadId,taskId:leadTask.id,status:"running",trigger:"user",leaseOwner:"synthetic-worker",leaseFence:1,leaseExpiresAt:new Date(Date.now()+60000)}});
  const lead={...machines,id:leadRun.id,taskId:leadTask.id,botId:leadTask.botId,threadId:leadTask.threadId,leaseOwner:"synthetic-worker",leaseFence:1};
  const assign=(name:string,botId:string,resources:string[])=>delegateWork(prisma,lead,{key:`${name}-${suffix}`,botId,instruction:`Synthetic ${name}`,expectedResult:`${name} checked`,resources});
  const runOf=async(taskId:string)=>(await prisma.task.findUniqueOrThrow({where:{id:taskId}})).delegatedRunId;
  const onMac=await assign("on-mac",macMico.id,["host"]);
  await reconcileWork(prisma);
  const macRun=await runOf(onMac.taskId);assert.ok(macRun);
  const onServer=await assign("on-server",serverPi.id,["browser"]);
  const onStudio=await assign("on-studio",studioCodex.id,["host"]);
  const onMacToo=await assign("on-mac-too",macCodex.id,["host"]);
  const onAnyPc=await assign("on-any-pc",roaming.id,["host"]);
  await reconcileWork(prisma);
  assert.ok(await runOf(onServer.taskId));assert.ok(await runOf(onStudio.taskId));
  assert.equal(await runOf(onMacToo.taskId),null);assert.equal(await runOf(onAnyPc.taskId),null);
  checks.push("host on one PC no longer blocks a server Mico's browser or another PC; the same PC and a PC not known yet still wait");
  // The Mac goes away: its first turn parks (checkPcAway) and holds nothing, as in the incident.
  const parkOnMac=(runId:string)=>prisma.run.update({where:{id:runId},data:{status:"queued",waitingForDevice:"mac-key",waitingSince:new Date(),wakeAt:new Date(Date.now()+7*86400000)}});
  await parkOnMac(macRun);
  await reconcileWork(prisma);
  const macTooRun=await runOf(onMacToo.taskId);assert.ok(macTooRun);
  assert.equal(await runOf(onAnyPc.taskId),null);
  assert.equal(await runOf(onMac.taskId),macRun);
  checks.push("a first turn parked for its away PC holds no reservation, while every other machine keeps its own");
  // Both Mac tasks parked; the Mac returns and two workers claim both turns at once.
  await parkOnMac(macTooRun);
  const claim=(runId:string,workerId:string)=>prisma.run.update({where:{id:runId},data:{status:"running",leaseOwner:workerId,leaseFence:7,leaseExpiresAt:new Date(Date.now()+60000)}});
  await claim(macRun,"mac-worker-1");await claim(macTooRun,"mac-worker-2");
  const admissions=await Promise.all([
    admitParkedWorkRun(prisma,{id:macRun,...machines},{workerId:"mac-worker-1",fence:7}),
    admitParkedWorkRun(prisma,{id:macTooRun,...machines},{workerId:"mac-worker-2",fence:7}),
  ]);
  assert.deepEqual([...admissions].sort(),["admitted","requeued"]);
  const [winnerRun,loserRun,loserTask]=admissions[0]==="admitted"?[macRun,macTooRun,onMacToo.taskId]:[macTooRun,macRun,onMac.taskId];
  assert.equal((await prisma.run.findUniqueOrThrow({where:{id:winnerRun}})).waitingForDevice,null);
  const ended=await prisma.run.findUniqueOrThrow({where:{id:loserRun}});
  assert.equal(ended.status,"cancelled");assert.equal(ended.startedAt,null);assert.equal(ended.waitingForDevice,null);
  const requeued=await prisma.task.findUniqueOrThrow({where:{id:loserTask}});
  assert.equal(requeued.delegationState,"queued");assert.equal(requeued.delegatedRunId,null);
  assert.equal(await admitParkedWorkRun(prisma,{id:loserRun,...machines},{workerId:"mac-worker-2",fence:7}),"lost");
  checks.push("when the PC returns, two parked tasks for it never both start: one is admitted, the other goes back to the queue unstarted");
  await reconcileWork(prisma);
  assert.equal((await prisma.task.findUniqueOrThrow({where:{id:loserTask}})).delegatedRunId,null);
  await prisma.run.update({where:{id:winnerRun},data:{status:"completed",completedAt:new Date(),leaseOwner:null,leaseExpiresAt:null}});
  await reconcileWork(prisma);
  const readmitted=await prisma.task.findUniqueOrThrow({where:{id:loserTask}});
  assert.ok(readmitted.delegatedRunId);assert.notEqual(readmitted.delegatedRunId,loserRun);
  assert.equal(readmitted.prompt.split("Coordination resources (not a permission grant)").length,2);
  assert.equal((await prisma.run.findUniqueOrThrow({where:{id:readmitted.delegatedRunId}})).trigger,"delegated_task");
  assert.equal(await runOf(onAnyPc.taskId),null);
  checks.push("the requeued task starts once the same machine is free, with one fresh turn and its brief once; unknown PCs stay conservative");
  // A task that stopped to ask its owner holds no reservation; it takes it again when it resumes.
  const askSuffix=randomUUID(),asks={spaceId:`space-${askSuffix}`,userId:`user-${askSuffix}`};
  await prisma.user.create({data:{id:asks.userId,name:"Synthetic owner",email:`${askSuffix}@example.invalid`}});
  await prisma.organization.create({data:{id:`org-${askSuffix}`,name:"Synthetic",slug:askSuffix,createdAt:new Date()}});
  await prisma.space.create({data:{id:asks.spaceId,organizationId:`org-${askSuffix}`,name:"Synthetic"}});
  await prisma.member.create({data:{id:`member-${askSuffix}`,userId:asks.userId,organizationId:`org-${askSuffix}`,role:"owner",createdAt:new Date()}});
  await prisma.spaceMember.create({data:{id:`space-member-${askSuffix}`,userId:asks.userId,organizationId:`org-${askSuffix}`,spaceId:asks.spaceId,role:"owner",createdAt:new Date()}});
  const askMico=async(name:string,home?:string)=>{
    const computer=await prisma.computer.create({data:{...asks,scope:"dedicated",scopeKey:`${name}-${askSuffix}`,homeKey:`${name}-home-${askSuffix}`,kind:"desktop"}});
    const bot=await prisma.bot.create({data:{...asks,name,color:"green",computerId:computer.id,thread:{create:{...asks}}},include:{thread:true}});
    if(home)await prisma.desktopBotDevice.create({data:{...asks,botId:bot.id,deviceKey:home}});
    return bot;
  };
  const askLead=await askMico("ask-lead","ask-lead-key"),askAsker=await askMico("asker","ask-key"),askOther=await askMico("other","ask-key");
  const askLeadTask=await prisma.task.create({data:{...asks,botId:askLead.id,threadId:askLead.thread!.id,prompt:"Synthetic questions",status:"running"}});
  const askLeadRun=await prisma.run.create({data:{...asks,botId:askLeadTask.botId,threadId:askLeadTask.threadId,taskId:askLeadTask.id,status:"running",trigger:"user",leaseOwner:"synthetic-worker",leaseFence:1,leaseExpiresAt:new Date(Date.now()+60000)}});
  const askSource={...asks,id:askLeadRun.id,taskId:askLeadTask.id,botId:askLeadTask.botId,threadId:askLeadTask.threadId,leaseOwner:"synthetic-worker",leaseFence:1};
  const askAssign=(name:string,botId:string)=>delegateWork(prisma,askSource,{key:`${name}-${askSuffix}`,botId,instruction:`Synthetic ${name}`,expectedResult:`${name} checked`,resources:["host"]});
  const askerTask=await askAssign("asker",askAsker.id),otherTask=await askAssign("other",askOther.id);
  const taskRun=async(taskId:string)=>(await prisma.task.findUniqueOrThrow({where:{id:taskId}})).delegatedRunId;
  await reconcileWork(prisma);
  const askerRun=await taskRun(askerTask.taskId);assert.ok(askerRun);assert.equal(await taskRun(otherTask.taskId),null);
  // Its first turn began and then asked the owner a question that nobody answers for hours.
  await prisma.run.update({where:{id:askerRun},data:{status:"waiting_input",startedAt:new Date(),leaseOwner:null,leaseExpiresAt:null}});
  await reconcileWork(prisma);
  const otherRun=await taskRun(otherTask.taskId);assert.ok(otherRun);
  checks.push("a task whose turn waits for its owner's answer holds no reservation: another task for the same machine starts");
  // The answer arrives and the asking turn is claimed again while the other task still works.
  const claimAsker=()=>prisma.run.update({where:{id:askerRun},data:{status:"running",leaseOwner:"ask-worker",leaseFence:9,leaseExpiresAt:new Date(Date.now()+60000)}});
  const askLease={workerId:"ask-worker",fence:9},wakeAt=new Date(Date.now()+15000);
  await claimAsker();
  assert.equal(await holdResumedWorkRun(prisma,{id:askerRun,...asks},{workerId:"someone-else",fence:9},wakeAt),"lost");
  assert.equal(await holdResumedWorkRun(prisma,{id:askerRun,...asks},askLease,wakeAt),"held");
  const held=await prisma.run.findUniqueOrThrow({where:{id:askerRun}});
  assert.equal(held.status,"queued");assert.equal(held.leaseOwner,null);assert.equal(held.wakeAt?.getTime(),wakeAt.getTime());assert.ok(held.startedAt);
  assert.equal((await prisma.task.findUniqueOrThrow({where:{id:askerTask.taskId}})).delegationState,"running");
  checks.push("the answered turn takes its reservation again: while the other task holds it, the claimed run goes back to the queue unchanged");
  // The other task finishes; the next claim of the asking turn is admitted and keeps its run.
  await prisma.task.update({where:{id:otherTask.taskId},data:{delegationState:"completed",status:"completed"}});
  await claimAsker();
  assert.equal(await holdResumedWorkRun(prisma,{id:askerRun,...asks},askLease,wakeAt),"admitted");
  assert.equal((await prisma.run.findUniqueOrThrow({where:{id:askerRun}})).status,"running");
  checks.push("once the reservation is free the resumed turn goes on with the same run");
  // A first turn, or any run that is not a started delegated turn, is never held.
  await prisma.task.update({where:{id:otherTask.taskId},data:{delegationState:"running",status:"running"}});
  await prisma.run.update({where:{id:askerRun},data:{startedAt:null}});
  assert.equal(await holdResumedWorkRun(prisma,{id:askerRun,...asks},askLease,wakeAt),"admitted");
  checks.push("a first turn that never began is left to the reconciler's own admission");
  await writeFile(path.join(directory,"result.json"),JSON.stringify({passed:true,checks,productionAccess:false},null,2));
  console.log(JSON.stringify({passed:true,checks,receipt:path.join(directory,"result.json"),productionAccess:false},null,2));
} finally {
  if(db){await db.prisma.$disconnect();await db.pool.end();}
  await database.stop();
}
