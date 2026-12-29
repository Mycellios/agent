import {expect,it,vi} from 'vitest';
import type {AgentRunRequest} from '@mycellios/adapter-kit';
import {WorkContinuation,withWorkContinuation,workContinuationEnabled,workPlanBlock,WORK_PLAN_TOOL,toolFailed} from './work-continuation.js';
it('restores the work plan and continuation budget across runtime instances',async()=>{
 let snapshot:unknown;
 const first=new WorkContinuation();first.configure(undefined,async value=>{snapshot=value;});
 first.update({steps:[{id:'verify',title:'Verify the existing command result',status:'running'}]});
 first.next('Working');await first.flush();
 const restored=new WorkContinuation();restored.configure(snapshot);
 expect(restored.pendingTitles()).toHaveLength(1);
 expect(restored.next('Working')).toContain('different approach');
 expect(()=>restored.next('Working')).toThrow('No progress');
 const exhausted=new WorkContinuation();exhausted.configure({version:1,steps:[],count:8,nextCount:0,repairs:0});
 expect(()=>exhausted.afterWait('finished')).toThrow('budget');
});
it('does not execute a tool when persisting its preceding plan failed',async()=>{
 const executeTool=vi.fn();
 const wrapped=withWorkContinuation({instructions:'existing scope',tools:[{name:'shell'}],executeTool,
  saveWorkState:async()=>{throw new Error('storage unavailable');}} as unknown as AgentRunRequest,new WorkContinuation());
 await expect(wrapped.executeTool!(WORK_PLAN_TOOL,{steps:[{id:'one',title:'One',status:'pending'}]},'plan')).rejects.toThrow('storage unavailable');
 await expect(wrapped.executeTool!('shell',{command:'never execute'},'tool')).rejects.toThrow('storage unavailable');
 expect(executeTool).not.toHaveBeenCalled();
});
const plan=(status:string)=>({steps:[{id:'verify',title:'Verify the change',status}]});
it('continues pending work, changes approach once on no progress, then reports incomplete',()=>{
 const state=new WorkContinuation();state.update(plan('running'));
 expect(state.next('Partial result')).toContain('Pending steps');
 expect(state.next('Partial result')).toContain('different approach');
 expect(()=>state.next('Partial result')).toThrow('WORK_INCOMPLETE');
});
it('finishes when verified plan steps are done',()=>{
 const state=new WorkContinuation();state.update(plan('running'));state.next('Working');
 state.update(plan('done'));expect(state.next('Verified')).toBeUndefined();
});
it.each(['Voy a comprobar el resultado.','Ahora revisaré el archivo.','Now I will verify it.','¿Continúo?','¿Quieres que continúe?', "I'll continue fetching the remaining pages sequentially. Here's the count so far: 3 out of 22."])( 'continues a promised next step: %s',answer=>{
 const state=new WorkContinuation();expect(state.next(answer)).toContain('unfinished next step');
 expect(state.next(answer)).toBeTruthy();expect(()=>state.next(answer)).toThrow('WORK_INCOMPLETE');
});

it("ends a progress report when all work is done or access is still needed", () => {
 const state = new WorkContinuation();
 expect(state.next("I'll continue monitoring. Here's the count so far: 22 out of 22.")).toBeUndefined();
 expect(state.next("I need your permission. I'll continue fetching. Here's the count so far: 3 out of 22.")).toBeUndefined();
});
it.each(['La traducción es: «Voy a revisar el archivo».','¿Continúo con el despliegue?','The explanation is complete.'])( 'does not reinterpret explanations or approval questions: %s',answer=>{
 expect(new WorkContinuation().next(answer)).toBeUndefined();
});
it.each(['Necesito que introduzcas la contraseña.','¿Qué cuenta debo usar?','Esperando tu aprobación.','Access denied.'])( 'respects user input and access blockers: %s',answer=>{
 const state=new WorkContinuation();state.update(plan('pending'));expect(state.next(answer)).toBeUndefined();
});
it('bounds continuations even when the model keeps changing its plan',()=>{
 const state=new WorkContinuation();for(let i=0;i<8;i++){state.update({steps:[{id:String(i),title:'Step '+i,status:'running'}]});expect(state.next('Working')).toBeTruthy();}
 state.update(plan('pending'));expect(()=>state.next('Working')).toThrow('budget');
});
it('stops after explicit steering and never treats a cancellation as unfinished work',async()=>{
 const state=new WorkContinuation();state.update(plan('pending'));
 const request={instructions:'Scope',tools:[],claimSteering:async()=>[{id:'s',messageId:'m',text:'No sigas'}]} as unknown as AgentRunRequest;
 await withWorkContinuation(request,state).claimSteering!([]);
 expect(state.next('Partial result')).toBeUndefined();
 expect(state.afterWait('command finished')).toBeUndefined();
 const other=new WorkContinuation();other.update(plan('pending'));expect(other.next('Me detengo.')).toBeUndefined();
});
it('replans after a tool failure but never retries the tool itself',()=>{
 const state=new WorkContinuation();state.result({details:{code:1}});expect(state.next('')).toContain('alternative');
 state.result({code:0});expect(state.next('Verified')).toBeUndefined();
 expect(toolFailed({details:{error:'failed'}})).toBe(true);
});
it('requires valid unique steps and respects a disabled continuation policy',()=>{
 const state=new WorkContinuation(false);state.update(plan('pending'));expect(state.next('Voy a comprobarlo.')).toBeUndefined();
 expect(()=>state.update({steps:[...plan('pending').steps,...plan('pending').steps]})).toThrow('unique');
 expect(()=>state.update(plan('imaginary'))).toThrow('Invalid');
});

it('continues a diagnostic step announced in Spanish after tool work', () => {
  const state = new WorkContinuation();
  state.result({ code: 0 });
  expect(state.next('La primera comprobación quedó incompleta. Lo próximo es comprobar la configuración.')).toContain('unfinished next step');
});

it.each([
  'Lo próximo es comprobar la configuración cuando me des acceso.',
  'El siguiente paso es que compruebes tu configuración.',
])('leaves a diagnostic step that depends on the user open: %s', (answer) => {
  const state = new WorkContinuation();
  state.result({ code: 0 });
  expect(state.next(answer)).toBeUndefined();
});

it('allows coordination during a partial return without checking off the request', async () => {
  const state = new WorkContinuation();
  const executeTool = vi.fn(async () => ({ result: 'Checked available evidence' }));
  const request = {
    instructions: 'Existing scope',
    waitingForTasks: true,
    tools: [{ name: 'work_status' }],
    executeTool,
  } as unknown as AgentRunRequest;
  const wrapped = withWorkContinuation(request, state);
  await wrapped.executeTool!(WORK_PLAN_TOOL, plan('running'), 'plan');
  await wrapped.executeTool!('work_status', {}, 'received');
  expect(executeTool).toHaveBeenCalledOnce();
  expect(state.canCheckFinish('Evidence received', true)).toBe(false);
  expect(state.next('NO_RESPONSE')).toBeUndefined();
});

it('continues a silent durable routine until its plan is complete without requiring a visible answer',async()=>{
 const saved:unknown[]=[];
 const request={instructions:'Existing authorized scope',tools:[{name:'check',description:'fixture',inputSchema:{type:'object'}}],allowSilentEmpty:true,routineId:'routine',
  saveWorkState:async(state:unknown)=>{saved.push(state);},executeTool:vi.fn(async()=>({changed:false}))} as unknown as AgentRunRequest;
 const state=new WorkContinuation(workContinuationEnabled(request));const wrapped=withWorkContinuation(request,state);
 await wrapped.executeTool!(WORK_PLAN_TOOL,plan('running'),'plan');
 await wrapped.executeTool!('check',{},'read');
 expect(state.next('NO_RESPONSE')).toContain('Pending steps');
 await wrapped.executeTool!(WORK_PLAN_TOOL,plan('done'),'done');
 expect(state.next('')).toBeUndefined();
 expect(request.executeTool).toHaveBeenCalledOnce();expect(saved.length).toBeGreaterThan(1);
});

it.each([
 {allowSilentEmpty:true},
 {allowSilentEmpty:true,routineId:'routine',ephemeral:true},
 {allowSilentEmpty:true,routineId:'routine',usageOperationKind:'compaction'},
 {allowSilentEmpty:true,routineId:'routine',usageOperationKind:'retrieval'},
 {allowSilentEmpty:true,routineId:'routine',usageOperationKind:'setup'},
 {allowSilentEmpty:true,routineId:'routine',script:[]},
])('does not add autonomous work to an internal or FYI generation: %j',flags=>{
 const request={instructions:'Internal generation',tools:[],...flags} as unknown as AgentRunRequest;
 expect(workContinuationEnabled(request)).toBe(false);
 expect(withWorkContinuation(request,new WorkContinuation(false))).toBe(request);
});

it('allows durable silent task returns but stops while delegated work waits and preserves its budget',async()=>{
 const state=new WorkContinuation();
 const request={instructions:'Existing scope',tools:[{name:'await_event',description:'fixture',inputSchema:{type:'object'}}],allowSilentEmpty:true,
  saveWorkState:async()=>{},executeTool:async()=>({waitingForTasks:true})} as unknown as AgentRunRequest;
 expect(workContinuationEnabled(request)).toBe(true);
 const wrapped=withWorkContinuation(request,state);
 await wrapped.executeTool!(WORK_PLAN_TOOL,plan('running'),'plan');
 state.next('Working');
 await wrapped.executeTool!('await_event',{},'wait');
 expect(state.next('')).toBeUndefined();expect(state.afterWait('unrelated command result')).toBeUndefined();
 const restored=new WorkContinuation();restored.configure(state.snapshot());
 expect(restored.next('Event received')).toContain('2/8');
 restored.stop();expect(restored.next('NO_RESPONSE')).toBeUndefined();
});
it('keeps working after list_waits or close_wait: only a saved wait parks the request',async()=>{
 const state=new WorkContinuation();
 const executeTool=vi.fn(async(name:string)=>name==='list_waits'?{waits:[{waitId:'w',status:'waiting'}]}:{ok:true,waitId:'w',closed:true,cancelled:true});
 const request={instructions:'Existing scope',tools:['list_waits','close_wait'].map(name=>({name,description:'fixture',inputSchema:{type:'object'}})),
  saveWorkState:async()=>{},executeTool} as unknown as AgentRunRequest;
 const wrapped=withWorkContinuation(request,state);
 await wrapped.executeTool!(WORK_PLAN_TOOL,plan('running'),'plan');
 await wrapped.executeTool!('list_waits',{},'list');
 await wrapped.executeTool!('close_wait',{wait_id:'w'},'close');
 expect(executeTool).toHaveBeenCalledTimes(2);
 expect(state.next('Working')).toContain('Pending steps');
});
it('changes strategy before executing a fourth identical no-progress action, but permits changing results',async()=>{
 const executeTool=vi.fn(async()=>({code:1}));
 const request={instructions:'Original scope',tools:[{name:'shell',description:'fixture',inputSchema:{type:'object'}}],executeTool} as unknown as AgentRunRequest;
 const wrapped=withWorkContinuation(request,new WorkContinuation());
 for(let i=0;i<3;i++)await wrapped.executeTool!('shell',{command:'missing'},String(i));
 expect(await wrapped.executeTool!('shell',{command:'missing'},'four')).toHaveProperty('error');
 expect(executeTool).toHaveBeenCalledTimes(3);
 await wrapped.executeTool!(WORK_PLAN_TOOL,plan('running'),'plan');expect(executeTool).toHaveBeenCalledTimes(3);
 let n=0;executeTool.mockImplementation(async()=>({code:n++}));
 for(let i=0;i<5;i++)await wrapped.executeTool!('shell',{command:'changing'},'new'+i);
 expect(executeTool).toHaveBeenCalledTimes(8);
});

it('keeps pure chat requests unchanged and accepts an explicit final failure report',()=>{
 const request={instructions:'Original',tools:[]} as unknown as AgentRunRequest;
 expect(withWorkContinuation(request,new WorkContinuation())).toBe(request);
 const state=new WorkContinuation();state.failed();expect(state.next('The requested action failed because the service is unavailable.')).toBeUndefined();
});

it('turns a work plan into the chat task list, dropping invalid steps and redacting text',()=>{
  expect(workPlanBlock({explanation:'Deploy',steps:[{id:'a',title:'Read sk-secret',status:'done'},{id:'b',title:'',status:'done'},{id:'c',title:'Ship',status:'later'}]},text=>text.replace('sk-secret','[redacted]'))).toEqual({kind:'plan',explanation:'Deploy',steps:[{title:'Read [redacted]',status:'done'}]});
  expect(workPlanBlock({steps:[]})).toBeUndefined();
});

it('bounds finish reviews across recovery and never starts them while waiting or stopped',()=>{
 const state=new WorkContinuation();
 expect(state.canCheckFinish('Done')).toBe(false);
 expect(state.canCheckFinish('Done', true)).toBe(true);
 state.result({code:0});
 expect(state.canCheckFinish('Done')).toBe(true);
 expect(state.canCheckFinish('¿Qué cuenta debo usar?')).toBe(false);
 state.beginFinishCheck();
 state.beginFinishCheck();
 const restored=new WorkContinuation();
 restored.configure(state.snapshot());
 restored.result({code:0});
 expect(restored.canCheckFinish('Done')).toBe(false);
 state.result({waitingForTasks:true});
 expect(state.afterFinishCheck('Done','Inspect the pending result.')).toBeUndefined();
 restored.stop();
 expect(restored.afterFinishCheck('Done','Inspect the pending result.')).toBeUndefined();
});

const closingRequest=(extra:Partial<AgentRunRequest>={})=>({instructions:'Scope',tools:[{name:'shell'},{name:'await_event'}],
  executeTool:async()=>({ok:true}),...extra} as unknown as AgentRunRequest);
it("honors the opt-out without losing plan tracking, finished commands or the repeated-call guard", async () => {
  const state = new WorkContinuation();
  const executeTool = vi.fn(async () => ({ ok: true }));
  const request = withWorkContinuation(closingRequest({ autoContinue: false, finishCheck: "interactive", executeTool }), state);
  await request.executeTool!(WORK_PLAN_TOOL, plan("running"), "plan");
  expect(state.pendingTitles()).toEqual(["Verify the change"]);
  expect(state.next("Now I will verify it.")).toBeUndefined();
  expect(state.canCheckFinish("Inspect this?", true)).toBe(false);
  expect(state.afterFinishCheck("Done", "Verify.")).toBeUndefined();
  expect(state.afterWait("exit 0")).toContain("exit 0");
  for (let n = 0; n < 4; n++) await request.executeTool!("shell", {}, String(n));
  expect(executeTool).toHaveBeenCalledTimes(3);
});
it("continues generic prompts across plan updates when the completion reviewer is unavailable", async () => {
  const state = new WorkContinuation();
  const request = withWorkContinuation(closingRequest({ prompt: "Verify it", history: [], finishCheck: "interactive" }), state);
  const evaluate = vi.fn().mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce("invalid");
  const options = { request, evaluate, signal: new AbortController().signal, tools: () => [] };
  for (const [status, answer] of [["pending", "¿Quieres que continúe?"], ["running", "Should I continue?"]] as const) {
    state.update(plan(status));
    expect(await state.finish(answer, () => state.review(answer, options))).toContain("Pending steps");
  }
  expect(state.snapshot().questionChecked).not.toBe(true);
  expect(await state.finish("¿Continúo?", async () => ({ verdict: "hold" }))).toBeUndefined();
  expect(await state.finish("Necesito tu autorización.\n¿Continúo?", async () => undefined)).toBeUndefined();
  expect(await state.finish("¿Continúo con el despliegue?", async () => undefined)).toBeUndefined();
  expect(await state.finish("¿Autorizas el pago?\n¿Continúo?", async () => undefined)).toBeUndefined();
  expect(state.snapshot().count).toBe(2);
});
it("continues a bare invitation directly without spending a question review", async () => {
  const state = new WorkContinuation();
  withWorkContinuation(closingRequest({ finishCheck: "interactive" }), state);
  const review = vi.fn(async () => undefined);
  expect(await state.finish("¿Continúo?", review)).toContain("authorized step");
  expect(review).not.toHaveBeenCalled();
});
it("keeps the partial report when a non-question blocker leaves independent work", async () => {
  const state = new WorkContinuation();
  withWorkContinuation(closingRequest({ finishCheck: "interactive" }), state);
  state.result({ error: "access denied" });
  const note = await state.finish("First file verified. Access denied to the second.",
    async () => ({ verdict: "continue", gap: "Read the third file." }));
  expect(note).toContain("Read the third file.");
  expect(state.takeReplacingNote()).toBe(false);
});
it("limits a proposed question to one reconsideration across recovery and holds a real stop", async () => {
  const state = new WorkContinuation();
  const request = withWorkContinuation(closingRequest({
    prompt: "Check the report", history: [], finishCheck: "interactive",
    claimSteering: async () => [{ id: "one", messageId: "one", text: "Stop" }],
  }), state);
  const evaluate = vi.fn(async () => '{"verdict":"continue","gap":"Check the first file.","canProceedWithoutUser":true}');
  state.result({ ok: true });
  const options = { request, evaluate, signal: new AbortController().signal, tools: () => [] };
  expect(await state.finish("Can I check it?", () => state.review("Can I check it?", options))).toBeTruthy();
  expect(state.takeReplacingNote()).toBe(true);
  const restored = new WorkContinuation();
  withWorkContinuation({ ...closingRequest({ finishCheck: "interactive" }), workState: state.snapshot() }, restored);
  expect(restored.canCheckFinish("What account?")).toBe(false);
  expect(await restored.review("Which file?", { ...options, questionCard: true })).toBeUndefined();
  await request.claimSteering!([]);
  expect(await state.review("Done", { ...options, reviewWithoutTools: true })).toBeUndefined();
  expect(evaluate).toHaveBeenCalledOnce();
});
it("discards a review when steering arrives and never reconsiders a restored card", async () => {
  const state = new WorkContinuation();
  const steeringPending = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);
  const request = withWorkContinuation(closingRequest({ prompt: "Check", history: [], finishCheck: "interactive", steeringPending }), state);
  const evaluate = vi.fn(async () => "Read the report.");
  const options = { request, evaluate, signal: new AbortController().signal, tools: () => [], questionCard: true };
  expect(await state.review("Start?", { ...options, request: { ...request, turnCheckpoint: "saved" } })).toBeUndefined();
  expect(evaluate).not.toHaveBeenCalled();
  expect(await state.review("Start?", options)).toEqual({ verdict: "hold" });
  expect(evaluate).toHaveBeenCalledOnce();
  expect(state.snapshot().count).toBe(0);
});
it.each([
  '{"verdict":"user"}', '{"verdict":"blocked"}', '{"verdict":"waiting"}', '{"verdict":"done","waitsForUser":true}',
  '{"verdict":"continue","gap":"Apply the proposal.","asksApproval":true,"alreadyApproved":false}',
])(
  "a requested stop holds an open plan without charging a continuation on %s", async result => {
    const state = new WorkContinuation();
    const request = withWorkContinuation(closingRequest({ prompt: "Plan only", history: [], finishCheck: "interactive" }), state);
    state.update(plan("pending"));
    const review = () => state.review("Plan attached.", { request, evaluate: async () => result,
      signal: new AbortController().signal, tools: () => [] });
    expect(await state.finish("Plan attached.", review)).toBeUndefined();
    expect(state.snapshot()).toMatchObject({ count: 0, finishChecks: 1 });
    expect(state.pendingTitles()).toHaveLength(1);
  },
);
it("keeps the original plan progress guard when the reviewer is unavailable", async () => {
  const state = new WorkContinuation();
  state.update(plan("running"));
  const review = async () => undefined;
  expect(await state.finish("Partially done", review)).toContain("Pending steps");
  expect(await state.finish("Partially done", review)).toContain("different approach");
  await expect(state.finish("Partially done", review)).rejects.toThrow("No progress");
});
it("checks a teammate acknowledgement only once, keeping the limit across a restart", async () => {
  const state = new WorkContinuation();
  const request = withWorkContinuation(closingRequest({
    prompt: "Review the draft.", history: [], finishCheck: "peer-request",
  }), state);
  const answer = "Understood. I'll do it now.";
  const evaluate = vi.fn(async () => JSON.stringify({
    verdict: "continue", onlyAcknowledgesRequest: true, gap: "Read the requested draft.",
  }));
  const options = { request, evaluate, signal: new AbortController().signal, tools: () => [] };
  const review = () => state.review(answer, options);
  expect(await state.finish(answer, review)).toContain("Read the requested draft.");
  expect(state.takeReplacingNote()).toBe(true);
  expect(await state.finish(answer, review)).toBeUndefined();
  const resumed = new WorkContinuation();
  resumed.configure(state.snapshot(), undefined, request);
  expect(await resumed.finish(answer, () => resumed.review(answer, options))).toBeUndefined();
  expect(evaluate).toHaveBeenCalledOnce();
});

it("never treats an actual peer response, activity or a question as a mere receipt", async () => {
  const state = new WorkContinuation();
  const request = withWorkContinuation(closingRequest({ finishCheck: "peer-request" }), state);
  expect(state.canCheckFinish("Which report?")).toBe(false);
  expect(state.canCheckFinish("Ask", false, true)).toBe(false);
  expect(state.canCheckFinish("NO_RESPONSE")).toBe(false);
  await request.executeTool!("shell", {}, "read");
  expect(state.canCheckFinish("Reviewed.")).toBe(false);
  const pending = new WorkContinuation();
  pending.configure(undefined, undefined, request);
  pending.update(plan("running"));
  expect(pending.canCheckFinish("Working on it.")).toBe(false);
});

it("keeps verified results in a rewritten task report and appends a normal chat follow-up", async () => {
  const state = new WorkContinuation();
  state.result({ code: 0 });
  const review = async () => ({ verdict: "continue" as const, gap: "Check the second document." });
  expect(await state.finish("First result.", review, true)).toContain("including those already verified");
  expect(state.takeReplacingNote()).toBe(true);
  expect(await state.finish("First result.", review)).toContain("Do not repeat the previous report");
  expect(state.takeReplacingNote()).toBe(false);
});

it('asks a turn that closes delegated work for its final report once, replacing an empty or NO_RESPONSE answer',()=>{
 const state=new WorkContinuation();
 withWorkContinuation(closingRequest({closingReport:true,finishCheck:'returned-work'}),state);
 const note=state.next('NO_RESPONSE');
 expect(note).toContain('Write the final report now');
 expect(state.takeReplacingNote()).toBe(true);
 // Bounded: a second silent answer is left to the host's factual fallback.
 expect(state.next('')).toBeUndefined();
 expect(state.next('Hecho: los dos arreglos están en main.')).toBeUndefined();
});
it('asks once to back or drop a promise of a later report that nothing will bring the Mico back for',async()=>{
 const state=new WorkContinuation();
 withWorkContinuation(closingRequest({finishCheck:'interactive'}),state);
 const note=state.next('He revisado el servidor. Te avisaré cuando termine la copia.');
 expect(note).toContain('promises the person a later report');
 expect(note).toContain('await_event');
 expect(state.takeReplacingNote()).toBe(true);
 expect(state.next('He revisado el servidor. Te avisaré cuando termine la copia.')).toBeUndefined();
 // Restored across runtime instances, the question is not asked again.
 let snapshot:unknown;state.configure(state.snapshot(),async value=>{snapshot=value;});
 const restored=new WorkContinuation();restored.configure(state.snapshot());
 restored.closing={reportRequired:false,promises:true,followUpTools:true};
 expect(restored.next('Te avisaré mañana.')).toBeUndefined();
 void snapshot;
});
it('accepts a promise backed by a routine, a wait or delegated work',async()=>{
 const routine=new WorkContinuation();
 const wrapped=withWorkContinuation(closingRequest({finishCheck:'interactive',tools:[{name:'schedule_create'}]} as Partial<AgentRunRequest>),routine);
 await wrapped.executeTool!('schedule_create',{prompt:'check'},'call-1');
 expect(routine.next("I'll let you know tomorrow morning.")).toBeUndefined();
 const waiting=new WorkContinuation();
 withWorkContinuation(closingRequest({finishCheck:'interactive',waitingForTasks:true}),waiting);
 expect(waiting.next('Te aviso cuando termine.')).toBeUndefined();
 const background=new WorkContinuation();
 withWorkContinuation(closingRequest(),background);
 expect(background.next('Te aviso cuando termine.')).toBeUndefined();
});
