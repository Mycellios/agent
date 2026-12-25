import { I18nProvider } from "@lingui/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { TooltipProvider } from "@mycellios/ui-web";
import { withSpaceHeaders } from "../../src/lib/rpc";
import { bootstrapI18n, i18n } from "../../src/lib/i18n";
import { applyResolvedAppearance } from "../../src/lib/ui-appearance";
import { queryClient, QueryUserProvider, setQueryUser } from "../../src/lib/query";
import { DesktopUpdatesProvider } from "../../src/components/DesktopUpdates";
import { ShellPage } from "../../src/pages/Shell";
import "../../src/styles.css";

// `projectLink` opens a link saved from a project and `archivedChats` opens that Settings section.
// Exercise the real Shell and its navigation without an account or any external actions.
const spaceId = "local-demo", userId = "demo-owner";
const ago = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
const bots = [
  ["mico","Mico","Asistente personal","#9051e1","¿En qué te ayudo hoy?"],
  ["jarvis","Jarvis","Automatizaciones","#825ad8","Ya está listo el informe de esta mañana."],
  ["bruno","Bruno","Infraestructura","#de6537","¿Quieres que conserve las copias de los últimos 30 días?"],
  ["leo","Leo","Prospección","#169a97","¿Revisamos los borradores antes de enviarlos?"],
  ["entrenador","Entrenador","Gimnasio","#d69836","He preparado tu resumen de la semana."],
  ["vera","Vera","Documentación","#8862d1","El PDF está actualizado."],
  ["nereo","Nereo","Marketing","#e57563","Estoy revisando el calendario de enero."],
  ["elena","Elena","Operaciones","#bc5fb3","He actualizado la planificación."],
].map(([id,name,title,color,preview],index) => ({
  id,name,title,color,preview,spaceId,threadId:id+"-main",pinned:index===0,sectionId:null,archivedAt:null,
  description:title,instructions:"",notifyOnFinish:true,parentBotId:null,memoryScope:null,runErrorId:null,
  status:index===2||index===3?"waiting_input":index===6?"running":"idle",
  waitingQuestion:index===2||index===3?preview:undefined,unread:index===4||index===5,unreadCount:index===4||index===5?1:0,
  createdAt:ago(1800),updatedAt:ago(index*17+2),
  conversations:index===1?{open:2,unread:1,waiting:0,working:0,revision:"1"}:undefined,
}));
if (new URLSearchParams(location.search).has("favorites")) {
  for (const bot of bots) bot.pinned = true;
  bots.find(bot => bot.id === "nereo")!.name = "Nereo · Marketing";
  bots.push({ ...bots[0]!, id: "luna", threadId: "luna-main", name: "Luna", preview: "Hola desde Luna", updatedAt: ago(200) });
}
if (new URLSearchParams(location.search).has("seven")) {
  bots.forEach((bot, index) => { bot.pinned = index < 7; });
}
const largeRoster = new URLSearchParams(location.search).has("largeRoster");
if (largeRoster) {
  while (bots.length < 70) {
    const id = "extra-" + bots.length;
    bots.push({ ...bots[0]!, id, threadId: id + "-main", name: id, pinned: false, updatedAt: ago(200 + bots.length) });
  }
}
const topics = ["Integración con LeadFlow","Informe semanal"].map((title,index)=>({
  id:"topic-"+index,threadId:"topic-"+index,botId:"jarvis",title,taskKey:"demo"+index,projectKey:"demo",
  kind:"conversation",state:"idle",outcome:"completed",status:"completed",archivedAt:null,unread:index===0,
  createdAt:ago(1800),updatedAt:ago(10+index*60),runId:null,error:null,progress:null
}));
const me = { spaceId,userId,timezone:"Europe/Madrid",needsSignupSurvey:false,needsModel:false,billingEnabled:false,
  defaultModel:"demo",defaultProvider:"demo",email:"demo@example.invalid",name:"Demo" };
const current = {bots,groups:[],botSections:[]};
const project = { ...current,id:"marketing",name:"Marketing",isDefault:false,hasContent:true,
  bots:[{...bots[7]!,id:"hugo",spaceId:"marketing",threadId:"hugo-main",name:"Hugo",unread:true,
    unreadCount:1,preview:"He preparado el calendario de publicaciones para enero."}] };
const spaces = [{...current,id:spaceId,name:"Personal",isDefault:true,hasContent:true},project];
if (location.search.includes("quiet")) for (const bot of bots) { bot.waitingQuestion = undefined; bot.status = "idle"; }
const items = bots.filter(b=>b.waitingQuestion).map(b=>({key:b.id,kind:"question",level:"now",botId:b.id,
  botName:b.name,botColor:b.color,detail:b.preview,count:1,since:b.updatedAt,threadId:null}));
const failures = location.search.includes("failures=1") ? topics.map((topic, index) => ({
  key: "failure-" + index, kind: "failed_work", level: "today", botId: topic.botId,
  botName: bots[1]!.name, botColor: bots[1]!.color, detail: null, count: 1,
  since: topic.updatedAt, threadId: topic.threadId,
})) : [];
// Mix server decisions and a roster-only takeover to exercise rows without a Done control.
if (failures.length) {
  items[0]!.detail = "¿Quieres que conserve las copias de los últimos 30 días o prefieres liberar espacio antes de ejecutar la siguiente tarea programada?";
  items[1]!.kind = "takeover";
  items[1]!.botName = "Leo · Coordinación de proyectos y seguimiento comercial";
  bots[6]!.status = "waiting_takeover";
}
const interventions = new URLSearchParams(location.search).has("interventions");
const pending = interventions ? [
  { ...items[0], key: "run:question", threadId: null },
  { key: "run:control", botId: "jarvis", botName: "Jarvis", botColor: bots[1]!.color, count: 1,
    kind: "takeover", level: "now", since: ago(10), detail: null, threadId: "topic-1" },
] : items;
const original = window.fetch.bind(window);
window.fetch = async (resource, init) => {
  const request = new Request(resource,init), url = new URL(request.url);
  if(url.origin!==location.origin) throw Error("Local preview only");
  if(url.pathname.endsWith("/auth/get-session")) return Response.json({user:{id:userId,email:me.email,name:me.name,emailVerified:true},session:{id:"example",userId}});
  const path = url.pathname.split("/rpc/")[1];
  if(!path) {
    if(/^\/(api|v1|mobile|public)\//.test(url.pathname)) return Response.json({});
    return original(resource,init);
  }
  if (interventions && ["computer/takeover","threads/send","runs/answer","threads/answer","needsYou/update"].includes(path))
    document.body.dataset.write = path;
  const raw = request.method==="GET"?url.searchParams.get("data"):await request.text();
  const input = raw?JSON.parse(raw).json??{}:{};
  const inProject = Array.from(withSpaceHeaders(undefined, "marketing")).some(
    ([key, value]) => value === "marketing" && request.headers.get(key) === value,
  );
  const roster = inProject ? project : current;
  const navigation = {current:roster,spaces,sharedSpaces:[]};
  const bot = roster.bots.find(b=>b.id===input.botId)??roster.bots[0]!;
  const threadId = input.taskThreadId??bot.threadId;
  const topic = topics.find(t=>t.threadId===threadId);
  const text = topic ? topic===topics[0]?"La sincronización ha terminado. Hay 8 contactos nuevos en LeadFlow.":"He preparado el informe semanal." : bot.preview;
  const requestItem = interventions && pending.find(item => item.botId === bot.id && (item.threadId ?? bot.threadId) === threadId);
  const control = requestItem && requestItem.kind === "takeover";
  const run = requestItem ? { id: requestItem.key.slice(4), botId:bot.id, threadId,
    trigger:"user", status:control?"waiting_takeover":"waiting_input", createdAt:bot.updatedAt } : null;
  const thread = {botId:bot.id,threadId,cursor:1,olderCursor:null,run,activeRuns:run?[run]:[],messages:run ? [
    { id:threadId+"-pending",threadId,seq:1,role:"bot",botId:bot.id,runId:run.id,createdAt:bot.updatedAt,
      blocks:[control ? {kind:"computer",state:"Needs you",text:"Inicia sesión para continuar"} : {kind:"ask",status:"pending",text}] },
    ...Array.from({length:22},(_,index)=>({id:"later-"+index,threadId,seq:index+2,role:"bot",botId:bot.id,
      createdAt:ago(1),blocks:[{kind:"text",text:"Actualización posterior "+index}]})),
  ] : [
    {id:threadId+"-answer",threadId,seq:1,role:"bot",botId:bot.id,createdAt:bot.updatedAt,blocks:[{kind:"text",text}]}
  ]};
  let result:unknown=[];
  switch(path) {
    case "me": result=me;break;
    case "bootstrap": result={me:{...me,spaceId:bot.spaceId},...roster,...navigation,archivedBots:largeRoster ? [{...bots[0],id:"archived",name:"Anterior",archivedAt:ago(60)}] : [],archivedGroups:[],thread,routines:[]};break;
    case "spaces/list": result=navigation;break;
    case "bots/list": result=roster.bots;break;
    case "runs/list": result={runs:[]};break;
    case "threads/get": case "threads/head": result=thread;break;
    case "threads/answer":
      if(!interventions || input.botId !== "bruno" || input.runId !== "question" ||
        input.messageId !== "bruno-main-pending" || input.answer !== "Conserva las copias") throw Error("Wrong decision");
      pending.splice(0,1);
      bot.status="idle";
      bot.waitingQuestion=undefined;
      result={ok:true};break;
    case "threads/markRead":
      if(topic){topic.unread=false;bots[1]!.conversations!.unread=0;}
      else {bot.unread=false;bot.unreadCount=0;}
      result={ok:true};break;
    case "taskInbox/available": result={enabled:true};break;
    case "taskInbox/list": result=inProject?[]:topics;break;
    case "development/projects": result=[];break;
    case "development/list": result=topics.filter(t=>t.botId===input.botId);break;
    case "needsYou/list": result={available:true,actions:interventions || failures.length > 0,items:inProject?[]:[...pending,...failures],counts:{now:inProject?0:items.length,today:inProject?0:failures.length},nextCursor:null,truncated:failures.length > 0};break;
    case "models/planLimits": result={accounts:[],checkedAt:ago(0)};break;
    default: if(request.method!=="GET") return Response.json({}, {status:404});
  }
  return Response.json({json:result});
};
localStorage.setItem("mycellios.chrome-extension-card.dismissed","true");
localStorage.removeItem("mycellios.activity-mode");
// Left by an earlier version; the Shell must keep opening the personal Micos.
localStorage.setItem("mycellios:space-id",project.id);
const entry = location.search.includes("legacy") ? "/app/mico?view=activity"
  : location.search.includes("projectLink") ? `/app/hugo?settings=space&space=${project.id}`
  : location.search.includes("archivedChats") ? "/app/mico?settings=archived-chats" : "/app/mico";
applyResolvedAppearance(failures.length ? "dark" : "light");
setQueryUser(userId);
void bootstrapI18n("es").then(()=>createRoot(document.getElementById("root")!).render(
  <I18nProvider i18n={i18n}><MemoryRouter initialEntries={[entry]}>
    <QueryClientProvider client={queryClient}><QueryUserProvider value={userId}>
      <DesktopUpdatesProvider><TooltipProvider><Routes>
        <Route path="/app/:botId?" element={<ShellPage/>}/>
      </Routes></TooltipProvider></DesktopUpdatesProvider>
    </QueryUserProvider></QueryClientProvider>
  </MemoryRouter></I18nProvider>
));
