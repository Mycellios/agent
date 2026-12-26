import {withModelCapture} from "./worker.mjs";
import {writeFileSync} from "node:fs";
import {digest} from "./review.mjs";
import {mkdtempSync,rmSync,readdirSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {pendingCardId} from "./link.mjs";
import { buildApprovalAskBlock } from '../../packages/adapters/src/approval-ask.ts';
import { toolRequiresExplicitApproval } from '../../packages/core/src/action-approval.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { isFleetApprovalTool,prepareFleetRequest } from '../../packages/adapters/src/fleet-tools.ts';
import { review,lastWeek } from './review.mjs';
import { decisionDraft } from './native.mjs';
test('el preparador nativo exige aprobación y refleja el modelo anterior y el nuevo',async()=>{
 const run={userId:"u",spaceId:"s",botId:"director",threadId:"t",runId:"r",groupId:null};
 const bot={id:"target",modelProvider:"anthropic",modelId:"claude-old",thinkingLevel:null,updatedAt:new Date(),busy:false};
 const data={agents:[bot],routines:[],results:[],usage:[{botId:"target",calls:1,confirmed:"3",currentModelConfirmed:"3",unknown:0,pending:0,estimates:0}]};
 const policy={userId:"u",spaceId:"s",required:[],obsolete:[],members:[{id:"target",role:"ops",protected:false,weeklyUsd:1,alternative:{provider:"custom",model:"my-model"}}]};
 const {draft}=decisionDraft(review(data,policy,lastWeek()),0,policy,data);
 assert.equal(isFleetApprovalTool(draft.tool),true);
 const prisma={bot:{findMany:async({where})=>{
   assert.equal(where.userId,"u");assert.equal(where.spaceId,"s");assert.equal(where.id,"target");
   return [{...bot,name:"Demo"}];
 }},userModelCredential:{findMany:async()=>[]},userModelPreference:{findMany:async()=>[
  {id:"pref",modelId:"my-model",position:0,createdAt:new Date(0),credential:{id:"cred",userId:"u",provider:"custom",label:"Custom",secretId:"dummy",createdAt:new Date(0)}}]}};
 const prepared=await prepareFleetRequest({prisma,modelChange:{secretStore:{load:async()=>undefined},defaultModel:async()=>({provider:null,model:null})}},run,draft.tool,draft.args);
 assert.equal(prepared.ok,true,prepared.error);
 const card=buildApprovalAskBlock("fixture",draft.tool,prepared.canonical,[],{summary:prepared.summary});
 assert.equal(pendingCardId(card),"fixture");
 const folder=mkdtempSync(join(tmpdir(),"rrhh-capture-"));
 try {
   let calls=0;
   const events={pauseRunForInput:async input=>{calls++;assert.equal(input.blocks[0],card);return {continuationRunId:null};}};
   const selection={...run,folder,policy,report:review(data,policy,lastWeek()),index:0};
   const read=async (scope,week,query)=>{
     assert.equal(calls,1);
     const c=prepared.canonical;
     return {...data,evidence:{effectId:query.effectId,runId:"r",threadId:"t",actorId:"director",
       status:"intended",emptyResult:true,createdAt:new Date(),observedAt:new Date(),
       botId:c.botId,provider:c.provider,model:c.model,level:c.thinkingLevel??null,
       oldProvider:c.previous.provider,oldModel:c.previous.model,oldLevel:c.previous.thinkingLevel}};
   };
   const warnings=[];
   assert.equal(withModelCapture(events,undefined,()=>{}),events);
   const adapter=withModelCapture(events,folder,c=>warnings.push(c),read);
   writeFileSync(join(folder,digest(["run",run.runId])+".selection.json"),JSON.stringify(selection));
   await adapter.pauseRunForInput({...run,blocks:[card]});
   assert.deepEqual(warnings,[]);
   assert.equal(calls,1);
   assert.equal(readdirSync(folder).length,3);
   for(const file of readdirSync(folder).filter(f=>f.endsWith(".link.json"))){
     const record=readFileSync(join(folder,file),"utf8");
     assert.equal(JSON.parse(record).effectId,"fixture");
     assert.equal(record.includes("Demo"),false);
   }
 } finally {rmSync(folder,{recursive:true,force:true});}
 assert.equal(card.status,"pending");
 assert.deepEqual(card.actions.map(a=>a.id),["allow","deny"]);
 assert.equal(card.detail,prepared.summary.lines.join("\n"));
 for(const tool of ["archive_bot","spawn_bot","schedule_update"]) assert.equal(toolRequiresExplicitApproval(tool),false);
 assert.equal(prepared.canonical.botId,draft.args.bot_id);
 assert.deepEqual(prepared.canonical.previous,draft.previous);
 assert.equal(prepared.canonical.model,draft.args.model);
 assert.equal(prepared.canonical.provider,draft.args.provider);
 assert.deepEqual(prepared.summary.lines,["From: claude-old (Anthropic)","To: my-model (custom)"]);
});
