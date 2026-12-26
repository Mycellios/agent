import { modelState, decisionState } from "./native.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { summary } from "./summary.mjs";
import { collect } from "./source.mjs";
import { lastWeek, review } from "./review.mjs";
test("PostgreSQL embebido con cuentas, espacios, límites temporales y gastos parciales",async()=>{
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE TABLE bots (id text,"userId" text,"spaceId" text,"archivedAt" timestamp,"modelProvider" text,"modelId" text,"updatedAt" timestamp DEFAULT now(),"thinkingLevel" text);
      CREATE TABLE usage_records ("botId" text,"userId" text,"spaceId" text,"createdAt" timestamp,"costUsd" float8,"costSource" text,currency text,"usageSource" text,"pricingSnapshot" jsonb);
      CREATE TABLE tasks (id text,"botId" text,"userId" text,"spaceId" text,status text,"delegationState" text,
        "parentTaskId" text,"delegationRootId" text,dependencies text[] DEFAULT '{}',paused boolean DEFAULT false,
        "workStopPending" boolean DEFAULT false,"returnedToParentAt" timestamp);
      CREATE TABLE task_inbox ("botId" text,"userId" text,"spaceId" text,"archivedAt" timestamp);
      INSERT INTO tasks VALUES ('base','uno','u','s','completed'),('otra','uno','v','s','queued'),('fuera','uno','u','x','waiting');
      INSERT INTO task_inbox VALUES ('uno','u','s',now()),('uno','v','s',null),('uno','u','x',null);
      CREATE TABLE hosted_web_agents ("botId" text,"userId" text,"spaceId" text);
      CREATE TABLE messaging_identities (LIKE hosted_web_agents);
      CREATE TABLE messaging_installations (LIKE hosted_web_agents);
      CREATE TABLE external_conversations (LIKE hosted_web_agents);
      CREATE TABLE whatsapp_links (LIKE hosted_web_agents,"removedAt" timestamp);
      CREATE TABLE bot_mcp_servers (LIKE hosted_web_agents);
      CREATE TABLE mico_script_tokens (LIKE hosted_web_agents);
      CREATE TABLE mico_routine_tokens (LIKE hosted_web_agents,"expiresAt" timestamp);
      CREATE TABLE mico_api_keys (LIKE mico_routine_tokens);
      CREATE TABLE computers ("controlBotId" text,"executionBotId" text,"userId" text,"spaceId" text);
      INSERT INTO whatsapp_links VALUES ('uno','u','s',now());
      INSERT INTO mico_api_keys VALUES ('uno','u','s',now()-interval '1 hour');
      INSERT INTO messaging_identities VALUES ('uno','v','s'),('uno','u','x');
      CREATE TABLE tickets (id text,"spaceId" text,"assigneeBotId" text,status text);
      INSERT INTO tickets VALUES ('transferir','s','uno','done'),('privada','s','otro','todo'),
        ('espacio','x','uno','doing'),('fin','s','uno','closed');
      CREATE TABLE runs ("botId" text,"userId" text,"spaceId" text,"createdAt" timestamp,status text,"routineId" text);
      CREATE TABLE routines (id text, "botId" text,"userId" text,"spaceId" text,"updatedAt" timestamp,active boolean,"createdByTokenId" text,"createdByTokenName" text);
      INSERT INTO bots VALUES ('uno','u','s',null,'demo','grande'),('dos','u','s',null,null,null),('otro','v','s',null,null,null),('otro2','u','x',null,null,null),('cerrado','u','s','2026-12-01',null,null);
      INSERT INTO usage_records VALUES
        ('uno','u','s','2026-12-14',2.5,'provider-reported','usd',null,null),
        ('uno','v','s','2026-12-14',9,'provider-reported','usd',null,null),
        ('uno','u','x','2026-12-14',9,'provider-reported','usd',null,null),
        ('uno','u','s','2026-12-21',9,'provider-reported','usd',null,null),
        ('uno','u','s','2026-12-13 23:59:59',9,'provider-reported','usd',null,null),
        ('dos','u','s','2026-12-20',0.30,'pi-catalog-estimate','usd',null,null),
        ('dos','u','s','2026-12-20',null,null,'usd',null,'{"antseedReceiptState":"pending"}'),
        ('cerrado','u','s','2026-12-20',1,'provider-reported','usd',null,null);
      ALTER TABLE usage_records ADD COLUMN provider text DEFAULT 'demo', ADD COLUMN model text DEFAULT 'grande';
      INSERT INTO runs SELECT 'dos','u','s','2026-12-15','failed','job' FROM generate_series(1,3);
      INSERT INTO runs VALUES ('uno','u','s','2026-12-15','completed',null),('dos','v','s','2026-12-15','completed','job');
      INSERT INTO routines VALUES ('job','dos','u','s',null,true,null,null),('interno','dos','u','s',null,true,null,'mycellios:open-loops'),('ajeno','dos','u','x',null,true,null,null);
    `);
    await db.exec(`INSERT INTO runs VALUES ('uno','u','x','2026-12-25','queued',null)`);
    const week=lastWeek(new Date("2026-12-26T10:00:00Z"));
    const policy={userId:"u",spaceId:"s",required:["soporte"],obsolete:[],members:[
      {id:"uno",role:"análisis",protected:false,weeklyUsd:2,alternative:{provider:"demo",model:"pequeño"}},
      {id:"dos",role:"operaciones",protected:false}]};
    await db.exec(`UPDATE routines SET "updatedAt"='2026-12-19' WHERE id='job'`);
    const data=await collect(db,policy,week);
    const linked=async()=> (await collect(db,policy,week)).agents.filter(a=>a.externalBinding).map(a=>a.id).sort();
    assert.deepEqual(await linked(),[]);
    for(const table of ["hosted_web_agents","messaging_identities","messaging_installations","external_conversations",
      "whatsapp_links","bot_mcp_servers","mico_script_tokens","mico_routine_tokens","mico_api_keys"]) {
      const expiry=table==="mico_routine_tokens"||table==="mico_api_keys"?",now()+interval '1 hour'":"";
      await db.exec(`INSERT INTO ${table} VALUES ('dos','u','s'${expiry})`);
      assert.deepEqual(await linked(),["dos"],table);
      await db.exec(`DELETE FROM ${table} WHERE "botId"='dos'`);
    }
    await db.exec(`INSERT INTO computers VALUES ('uno','dos','u','s')`);
    assert.deepEqual(await linked(),["dos","uno"]);
    await db.exec("DELETE FROM computers");
    const pending=async()=> (await collect(db,policy,week)).agents.filter(a=>a.internalWork).map(a=>a.id).sort();
    assert.deepEqual(await pending(),[]);
    await db.exec(`INSERT INTO tasks VALUES ('hija','dos','u','s','completed','waiting',null,null,ARRAY['base'])`);
    assert.deepEqual(await pending(),['dos','uno']);
    await db.exec(`UPDATE tasks SET "delegationState"='completed',dependencies='{}',"parentTaskId"='base' WHERE id='hija'`);
    assert.deepEqual(await pending(),['dos','uno']);
    await db.exec(`UPDATE tasks SET "returnedToParentAt"=now() WHERE id='hija'`);
    assert.deepEqual(await pending(),[]);
    for(const field of ['paused','"workStopPending"']) {
      await db.exec('UPDATE tasks SET '+field+'=true WHERE id=$$base$$');
      assert.deepEqual(await pending(),['uno']);
      await db.exec('UPDATE tasks SET '+field+'=false WHERE id=$$base$$');
    }
    const r=review(data,policy,week);
    assert.equal(r.people.length,2);
    const uno=r.people.find(p=>p.id==="uno"),dos=r.people.find(p=>p.id==="dos");
    assert.equal(uno.costs.confirmed,"2.5");
    assert.equal(uno.costs.calls,1);
    assert.equal(uno.costs.currentModelConfirmed,"2.5");
    await db.exec(`UPDATE usage_records SET model='anterior' WHERE "botId"='uno';
      INSERT INTO usage_records VALUES ('uno','u','s','2026-12-15',3,'provider-reported','usd',null,null,'otro','grande'),
        ('uno','u','s','2026-12-15',1,'provider-reported','usd',null,null,'demo','grande');`);
    const mixed=review(await collect(db,policy,week),policy,week);
    const costs=mixed.people.find(p=>p.id==="uno").costs;
    assert.equal(Number(costs.confirmed),6.5);
    assert.equal(Number(costs.currentModelConfirmed),1);
    assert.equal(mixed.proposals.some(p=>p.kind==="modelo"),false);
    await db.exec(`DELETE FROM usage_records WHERE "botId"='uno' AND "createdAt"='2026-12-15';
      UPDATE usage_records SET model='grande' WHERE "botId"='uno'`);
    assert.equal(dos.costs.state,"pendiente");
    assert.equal(dos.costs.estimated,"0.3");
    assert.equal(dos.results.completed,0);
    assert.equal(dos.routines.length,2);
    assert.equal(dos.routines.find(x=>x.id==="interno").managed,true);
    assert.equal(r.unattributed[0].confirmed,"1");
    assert.deepEqual(r.proposals.map(x=>x.kind).sort(),["crear","modelo","pausar"]);
    assert.equal(uno.busy,false);
    assert.equal(uno.boardTickets.length,1);
    assert.equal(JSON.stringify(r).includes("transferir"),false);
    await db.exec(`INSERT INTO runs VALUES ('uno','u','s','2026-12-25','queued',null)`);
    const busy=review(await collect(db,policy,week),policy,week);
    assert.equal(busy.people.find(p=>p.id==="uno").busy,true);
    assert.equal(busy.proposals.some(p=>p.kind==="modelo"),false);
    const index=r.proposals.findIndex(p=>p.kind==="modelo");
    const check=async()=>modelState(r,index,policy,await collect(db,policy,week),new Date("2026-12-26T10:00:00Z"));
    await assert.rejects(check);
    await db.exec(`UPDATE bots SET "modelId"='pequeño',"updatedAt"="updatedAt"+interval '1 second' WHERE id='uno'`);
    assert.equal((await check()).configurationMatches,true);
    await db.exec(`UPDATE bots SET "archivedAt"=now() WHERE id='uno'`);
    await assert.rejects(check);
    const pause=r.proposals.findIndex(p=>p.kind==="pausar");
    const observe=async()=>decisionState(r,pause,policy,await collect(db,policy,week,r.proposals[pause]),new Date("2026-12-26T10:00:00Z"));
    await assert.rejects(observe);
    await db.exec(`UPDATE routines SET active=false,"updatedAt"='2026-12-26' WHERE id='job'`);
    assert.equal((await observe()).observation,"rutina inactiva");
    await db.exec(`UPDATE routines SET "spaceId"='x' WHERE id='job'`);
    await assert.rejects(observe);
    const archived=await collect(db,policy,week,{kind:"retirar",id:"uno"});
    assert.equal(archived.archive.id,"uno");
    assert.equal(archived.remainingWork,false);
    assert.equal(archived.remainingBinding,false);
    await db.exec(`INSERT INTO hosted_web_agents VALUES ('uno','u','s')`);
    assert.equal((await collect(db,policy,week,{kind:"retirar",id:"uno"})).remainingBinding,true);
    await db.exec(`INSERT INTO task_inbox VALUES ('uno','u','s',null)`);
    assert.equal((await collect(db,policy,week,{kind:"retirar",id:"uno"})).remainingWork,true);
    assert.deepEqual(archived.remainingTickets,uno.boardTickets);
    await db.exec(`UPDATE tickets SET "assigneeBotId"='dos' WHERE id='transferir'`);
    const moved=await collect(db,policy,week,{kind:"fusionar",id:"uno",into:"dos"});
    assert.deepEqual(moved.remainingTickets,[]);
    assert.deepEqual(moved.agents.find(a=>a.id==="dos").boardTickets,uno.boardTickets);
    assert.equal((await collect(db,{...policy,userId:"v"},week,{kind:"retirar",id:"uno"})).archive,undefined);
    assert.match(summary(r),/Gasto confirmado atribuible al modelo actual 2\.5 USD/);
  } finally {await db.close();}
});
