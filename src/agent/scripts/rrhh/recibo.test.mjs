import {PGlite} from "@electric-sql/pglite";
import {readModelEvidence,compareModelReceipt} from "./receipt.mjs";
import {lastWeek,review} from "./review.mjs";
import test from "node:test";
import assert from "node:assert/strict";
test("contrasta el registro del titular con una única operación del turno y su resultado",async()=>{
 const db=new PGlite();
 try {
 await db.exec(`
 CREATE TABLE runs(id text,"userId" text,"spaceId" text,trigger text,"requestedByUserId" text,"threadId" text,status text,"botId" text);
 CREATE TABLE threads(id text,"userId" text,"spaceId" text,"memberUserId" text,"groupId" text,"externalConversationId" text);
 INSERT INTO threads VALUES ('t','u','s',null,null,null);
 CREATE TABLE security_events("userId" text,"spaceId" text,type text,metadata jsonb,"createdAt" timestamp);
 CREATE TABLE external_effects(id text,"spaceId" text,"runId" text,kind text,status text,request jsonb,result jsonb,"createdAt" timestamp,"updatedAt" timestamp);
 INSERT INTO runs VALUES ('r','u','s','user',null,'t','completed','director');
 INSERT INTO security_events VALUES ('u','s','approval.decided','{"runId":"r","effectKind":"set_child_bot_model","decision":"allow"}','2026-12-23');
 INSERT INTO external_effects VALUES ('e','s','r','set_child_bot_model','completed',
 '{"botId":"a","model":"new","provider":"demo","previous":{"model":"old","provider":"demo","thinkingLevel":null}}',
 '{"botId":"a","model":"new","provider":"demo","thinkingLevel":null,"ok":true}','2026-12-22','2026-12-25');
 `);
 const now=new Date("2026-12-26");
 const policy={userId:"u",spaceId:"s",required:[],obsolete:[],members:[{id:"a",role:"dev",protected:false,weeklyUsd:1,alternative:{provider:"demo",model:"new"}}]};
 const bot={id:"a",modelId:"old",modelProvider:"demo",thinkingLevel:null,updatedAt:new Date("2026-12-21"),busy:false};
 const report=review({agents:[bot],usage:[{botId:"a",confirmed:"2",currentModelConfirmed:"2",calls:1}],results:[],routines:[]},policy,lastWeek(now));
 const check=async()=>compareModelReceipt(report,0,policy,{agents:[{...bot,modelId:"new",updatedAt:new Date("2026-12-24")}],evidence:await readModelEvidence(db,"u","s","e")},now);
 const pending=()=>readModelEvidence(db,"u","s","e",true);
 await assert.rejects(pending);
 await db.exec(`BEGIN; UPDATE runs SET status='waiting_input'; UPDATE external_effects SET status='intended',result=null;`);
 await assert.rejects(pending);
 await db.exec("DELETE FROM security_events");
 assert.equal((await pending()).runId,"r");
 await db.exec(`UPDATE threads SET "groupId"='group'`);
 await assert.rejects(pending);
 await db.exec("ROLLBACK");
 const match=await check();
 assert.equal(match.configurationMatches,true);
 assert.equal(match.reportLinkVerified,false);
 assert.equal(match.authorizesExecution,false);
 for(const sql of [
  "UPDATE runs SET \"requestedByUserId\"='other'",
  "UPDATE runs SET trigger='routine'",
  "UPDATE security_events SET \"userId\"='other'",
  "UPDATE security_events SET \"spaceId\"='other'",
  "INSERT INTO security_events SELECT * FROM security_events",
  "INSERT INTO external_effects SELECT 'e2','s','r',kind,status,request,result,\"createdAt\",\"updatedAt\" FROM external_effects",
  "UPDATE external_effects SET status='executing'",
  "UPDATE external_effects SET result='{}'",
  "UPDATE external_effects SET request=request-'previous'",
  "UPDATE external_effects SET \"createdAt\"='2026-12-10'",
  "UPDATE external_effects SET result=result || '{\"model\":\"other\"}'",
  "UPDATE security_events SET metadata=metadata || '{\"decision\":\"always\"}'"
 ]) {
   await db.exec("BEGIN");
   await db.exec(sql);
   await assert.rejects(check,undefined,sql);
   await db.exec("ROLLBACK");
 }
 await db.exec(`UPDATE security_events SET metadata=metadata || '{"decision":"deny"}';
 UPDATE external_effects SET status='denied',result=null;`);
 const denied=await check();
 assert.equal(denied.decision,"deny");
 assert.equal(denied.configurationMatches,undefined);
 } finally {await db.close();}
});
