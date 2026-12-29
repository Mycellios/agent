// @vitest-environment jsdom

import type { Bot, MicoSettingsState } from "@mycellios/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RpcClient } from "../../lib/rpc";

const mocked = vi.hoisted(() => ({ client: {} as RpcClient }));
vi.mock("../../lib/space-rpc", () => ({ useSpaceRpc: () => mocked.client }));
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: (strings: TemplateStringsArray, ...values: unknown[]) => strings.reduce((out, text, i) => out + text + (values[i] ?? ""), "") }) }));
vi.mock("@mycellios/ui-web", () => ({
  BotAvatar: () => null,
  Button: ({ children, variant: _, size: __, ...props }: Record<string, unknown> & { children: ReactNode }) => <button {...props}>{children}</button>,
  Input: (props: Record<string, unknown>) => <input {...props} />,
  Textarea: (props: Record<string, unknown>) => <textarea {...props} />,
  Switch: ({ checked, onCheckedChange, ...props }: Record<string, unknown> & { checked: boolean; onCheckedChange: (value: boolean) => void }) => <button {...props} role="switch" aria-checked={checked} onClick={() => onCheckedChange(!checked)} />,
  OptionSelect: ({ options, value, onValueChange, ...props }: Record<string, unknown> & { options: { value: string; label: string }[]; value: string; onValueChange: (value: string) => void }) => <select {...props} value={value} onChange={event => onValueChange(event.target.value)}>{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>,
}));
vi.mock("../../components/SettingsRows", () => ({ SettingsGroup: ({ title, children }: { title?: ReactNode; children: ReactNode }) => <section>{title}{children}</section>, SettingsRow: ({ label, description, control }: { label: ReactNode; description: ReactNode; control: ReactNode }) => <div>{label}{description}{control}</div> }));

import {type AssistanceUpdate, DEFAULT_FOLLOW_UP_SETTINGS} from "@mycellios/contracts";
import { MicoBehaviorSettings } from "./MicoBehaviorSettings";
import { ProactivitySettings } from "./ProactivitySettings";

let root: Root, el: HTMLDivElement;
const bots = [{ id: "one", name: "Mico One", color: "green" }, { id: "two", name: "Mico Two", color: "purple" }] as Bot[];
const initial = (): MicoSettingsState => ({ ownerId: "owner", spaceId: "space", revision: 1, defaults: { localScripts: false, agentNewChat: false, showPlan: false, autoContinue: true, automaticBackup: false, paidBackup: false, gitCoauthor: true }, bots: [{ id: "one", preferences: {} }, { id: "two", preferences: { showPlan: true } }] });
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); el = document.createElement("div"); document.body.append(el); root = createRoot(el); delete window.mycelliosDesktop; });
afterEach(async () => { await act(async () => root.unmount()); el.remove(); });
const busy = vi.fn();
async function render() { await act(async () => root.render(<MicoBehaviorSettings bots={bots} onBusyChange={busy} />)); }
async function open(text: string) { await act(async () => [...el.querySelectorAll("button")].find(button => button.parentElement?.textContent?.includes(text) && button.textContent?.startsWith("Enabled for"))!.click()); }
it("focuses the override page, explains an empty filter and returns to the same row", async () => {
  const state = initial();
  const group = Array.from({ length: 6 }, (_, i) => ({ ...bots[0]!, id: String(i), name: `Mico ${i}` }));
  state.bots = group.map(({ id }) => ({ id, preferences: {} }));
  mocked.client = { preferences: { micos: async () => state } } as unknown as RpcClient;
  await act(async () => root.render(<MicoBehaviorSettings bots={group} onBusyChange={busy} />));
  await open("Show a plan");
  const back = el.querySelector<HTMLButtonElement>("[data-mico-back]")!;
  expect(document.activeElement).toBe(back);
  const input = el.querySelector<HTMLInputElement>('input[aria-label="Search Micos"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "unknown");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(el.querySelector('[role="status"]')?.textContent).toBe("No Micos match your search.");
  await act(async () => back.click());
  expect(document.activeElement).toBe(el.querySelector('[data-mico-setting="showPlan"]'));
});
it("lets the owner turn off continuation and keep it on for one Mico", async () => {
  let state = initial();
  const updateMicos = vi.fn(async input => {
    state = { ...state, revision: state.revision + 1, defaults: { ...state.defaults, ...input.patch } };
    return state;
  });
  mocked.client = { preferences: { micos: async () => state, updateMicos } } as unknown as RpcClient;
  await render();
  await open("Continue unfinished tasks");
  expect(document.activeElement?.textContent).toBe("Back to Micos");
  const toggle = el.querySelector<HTMLButtonElement>('[role=switch][aria-label="Continue unfinished tasks"]')!;
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await act(async () => toggle.click());
  expect(updateMicos).toHaveBeenLastCalledWith({ kind: "defaults", revision: 1, patch: { autoContinue: false } });
  const select = el.querySelector<HTMLSelectElement>('[aria-label="Continue unfinished tasks · Mico One"]')!;
  expect(select.selectedOptions[0]?.textContent).toBe("Default (Disabled)");
  await act(async () => { select.value = "on"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(updateMicos).toHaveBeenLastCalledWith({ kind: "bot", revision: 2, botId: "one", key: "autoContinue", value: true });
  await act(async () => [...el.querySelectorAll("button")].find(button => button.textContent === "Back to Micos")!.click());
  expect(document.activeElement?.getAttribute("aria-label")).toContain("Continue unfinished tasks");
});
it("saves defaults and inheritance with the loaded revision; bulk changes target one preference", async () => {
  let state = initial();
  const updateMicos = vi.fn(async (input) => { state = { ...state, revision: state.revision + 1, defaults: { ...state.defaults, ...input.patch } }; return state; });
  mocked.client = { preferences: { micos: vi.fn(async () => state), updateMicos } } as unknown as RpcClient;
  await render(); await open("Show a plan");
  await act(async () => el.querySelector<HTMLButtonElement>('[aria-label="Show a plan before long tasks"]')!.click());
  expect(updateMicos).toHaveBeenLastCalledWith({ kind: "defaults", revision: 1, patch: { showPlan: true } });
  const select = el.querySelector<HTMLSelectElement>('[aria-label="Show a plan before long tasks · Mico One"]')!;
  await act(async () => { select.value = "off"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(updateMicos).toHaveBeenLastCalledWith({ kind: "bot", revision: 2, botId: "one", key: "showPlan", value: false });
  const all = el.querySelector<HTMLSelectElement>('[aria-label="Apply to all"]')!;
  await act(async () => { all.value = "inherit"; all.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(updateMicos).toHaveBeenLastCalledWith({ kind: "all", revision: 3, key: "showPlan", value: null });
});
it("allows paid backups once for the account, off by default, with a per-Mico override", async () => {
  let state = initial();
  const updateMicos = vi.fn(async (input) => { state = { ...state, revision: state.revision + 1, defaults: { ...state.defaults, ...input.patch } }; return state; });
  mocked.client = { preferences: { micos: vi.fn(async () => state), updateMicos } } as unknown as RpcClient;
  await render(); await open("Allow paid backups");
  const toggle = el.querySelector<HTMLButtonElement>('[aria-label="Allow paid backups"]')!;
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  await act(async () => toggle.click());
  expect(updateMicos).toHaveBeenLastCalledWith({ kind: "defaults", revision: 1, patch: { paidBackup: true } });
  const first = el.querySelector<HTMLSelectElement>('[aria-label="Allow paid backups · Mico One"]')!;
  await act(async () => { first.value = "off"; first.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(updateMicos).toHaveBeenLastCalledWith({ kind: "bot", revision: 2, botId: "one", key: "paidBackup", value: false });
});
it("enables automatic backup once for the account and lets each Mico inherit or override it", async () => {
  let state = initial();
  const updateMicos = vi.fn(async (input) => {
    state = { ...state, revision: state.revision + 1 };
    if (input.kind === "defaults") state = { ...state, defaults: { ...state.defaults, ...input.patch } };
    else state = { ...state, bots: state.bots.map(bot => ({ ...bot, preferences: input.value === null ? {} : { ...bot.preferences, [input.key]: input.value } })) };
    return state;
  });
  mocked.client = { preferences: { micos: vi.fn(async () => state), updateMicos } } as unknown as RpcClient;
  await render();
  await open("Switch models automatically");
  await act(async () => el.querySelector<HTMLButtonElement>('[aria-label="Switch models automatically"]')!.click());
  expect(updateMicos).toHaveBeenLastCalledWith({ kind: "defaults", revision: 1, patch: { automaticBackup: true } });
  const first = el.querySelector<HTMLSelectElement>('[aria-label="Switch models automatically · Mico One"]')!;
  expect(first.value).toBe("inherit");
  await act(async () => { first.value = "off"; first.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(updateMicos).toHaveBeenLastCalledWith({ kind: "bot", revision: 2, botId: "one", key: "automaticBackup", value: false });
  const all = el.querySelector<HTMLSelectElement>('[aria-label="Apply to all"]')!;
  await act(async () => { all.value = "inherit"; all.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(updateMicos).toHaveBeenLastCalledWith({ kind: "all", revision: 3, key: "automaticBackup", value: null });
});

it("displays save conflicts and reloads actual values", async () => {
  const updateMicos = vi.fn().mockRejectedValue(new Error("conflict")); const micos = vi.fn(async () => initial());
  mocked.client = { preferences: { micos, updateMicos } } as unknown as RpcClient;
  await render(); await act(async () => el.querySelector<HTMLButtonElement>('[aria-label="Mention Mycellios in commits"]')!.click());
  expect(el.querySelector('[role="alert"]')?.textContent).toContain("Could not save"); expect(micos).toHaveBeenCalledTimes(2);
  expect(el.querySelector('[aria-label="Mention Mycellios in commits"]')?.getAttribute("aria-checked")).toBe("true");
});
it("cannot show prior account/Space settings or accept late responses after a scope change", async () => {
  let resolve!: (state: MicoSettingsState) => void;
  mocked.client = { preferences: { micos: () => new Promise<MicoSettingsState>(r => { resolve = r; }) } } as unknown as RpcClient;
  await render();
  mocked.client = { preferences: { micos: async () => ({ ...initial(), defaults: { ...initial().defaults, autoContinue: false }, bots: [] }) } } as unknown as RpcClient;
  await render(); await act(async () => resolve({ ...initial(), defaults: { ...initial().defaults, showPlan: true } }));
  expect(el.textContent).not.toContain("Default: Enabled");
});
it("web can save account policy but native computer controls remain unavailable", async () => {
  mocked.client = { preferences: { micos: async () => initial() } } as unknown as RpcClient;
  await render(); await open("Local scripts");
  expect(el.textContent).toContain("Open Mycellios Desktop");
  expect(el.querySelector<HTMLButtonElement>('[aria-label="Allow local scripts on this computer"]')!.disabled).toBe(true);
  expect(el.querySelector<HTMLSelectElement>('[aria-label="Requests per hour"]')!.disabled).toBe(true);
});

it("saves the response style with revision protection and displays the returned value", async () => {
  let state=initial();const updateMicos=vi.fn(async(input)=>{state={...state,revision:2,defaults:{...state.defaults,...input.patch}};return state;});
  mocked.client={preferences:{micos:vi.fn(async()=>state),updateMicos}} as unknown as RpcClient;
  await render();const select=el.querySelector<HTMLSelectElement>('[aria-label="Response style"]')!;
  expect(select.value).toBe("natural");
  await act(async()=>{select.value="classic";select.dispatchEvent(new Event("change",{bubbles:true}));});
  expect(updateMicos).toHaveBeenCalledWith({kind:"defaults",revision:1,patch:{responseStyle:"classic"}});
  expect(select.value).toBe("classic");
});

it("approves and revokes the local model spend limit from Desktop settings", async () => {
  let state = initial();
  const updateMicos = vi.fn(async (input) => {
    state = { ...state, revision: state.revision + 1, defaults: { ...state.defaults, ...input.patch } };
    return state;
  });
  mocked.client = { preferences: { micos: vi.fn(async () => state), updateMicos } } as unknown as RpcClient;
  await render();
  expect(el.querySelector('[aria-label="AI Credits per Mico turn"]')).toBeNull();
  window.mycelliosDesktop = {} as NonNullable<Window["mycelliosDesktop"]>;
  await render();
  const limit = el.querySelector<HTMLSelectElement>('[aria-label="AI Credits per Mico turn"]')!;
  expect(limit.value).toBe("0");
  await act(async () => { limit.value = "10000"; limit.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(updateMicos).toHaveBeenLastCalledWith({ kind: "defaults", revision: 1, patch: { desktopToolCreditLimitMicros: 10000 } });
  await act(async () => { limit.value = "0"; limit.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(updateMicos).toHaveBeenLastCalledWith({ kind: "defaults", revision: 2, patch: { desktopToolCreditLimitMicros: 0 } });
});

it("shows Ask first for an unset skill-learning mode and saves a chosen one with revision protection", async () => {
  let state=initial();const updateMicos=vi.fn(async(input)=>{state={...state,revision:2,defaults:{...state.defaults,...input.patch}};return state;});
  mocked.client={preferences:{micos:vi.fn(async()=>state),updateMicos}} as unknown as RpcClient;
  await render();const select=el.querySelector<HTMLSelectElement>('[aria-label="Learn skills"]')!;
  expect(select.value).toBe("ask");
  await act(async()=>{select.value="automatic";select.dispatchEvent(new Event("change",{bubbles:true}));});
  expect(updateMicos).toHaveBeenCalledWith({kind:"defaults",revision:1,patch:{skillLearning:"automatic"}});
  expect(select.value).toBe("automatic");
});

async function type(area: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, value);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const button = (text: string) => [...el.querySelectorAll("button")].find(item => item.textContent === text)!;
const instructionsArea = () => el.querySelector<HTMLTextAreaElement>('textarea[aria-label="Instructions for all Micos"]')!;
it("keeps an unsaved account instruction draft across subviews and reports it until saved", async () => {
  let state = initial();
  const updateMicos = vi.fn(async (input) => { state = { ...state, revision: state.revision + 1, defaults: { ...state.defaults, ...input.patch } }; return state; });
  mocked.client = { preferences: { micos: vi.fn(async () => state), updateMicos } } as unknown as RpcClient;
  const dirty = vi.fn();
  await act(async () => root.render(<MicoBehaviorSettings bots={bots} onBusyChange={busy} onDirtyChange={dirty} />));
  expect(instructionsArea().value).toBe(""); expect(button("Save").disabled).toBe(true);
  await type(instructionsArea(), "Reply in English.");
  expect(dirty).toHaveBeenLastCalledWith(true);
  await open("Show a plan"); await act(async () => button("Back to Micos").click());
  expect(instructionsArea().value).toBe("Reply in English.");
  await act(async () => button("Save").click());
  expect(updateMicos).toHaveBeenLastCalledWith({ kind: "defaults", revision: 1, patch: { accountInstructions: "Reply in English." } });
  expect(instructionsArea().value).toBe("Reply in English."); expect(dirty).toHaveBeenLastCalledWith(false);
  await type(instructionsArea(), "Changed"); await act(async () => button("Discard").click());
  expect(instructionsArea().value).toBe("Reply in English."); expect(dirty).toHaveBeenLastCalledWith(false);
});
it("keeps the account instruction draft when saving fails", async () => {
  const updateMicos = vi.fn().mockRejectedValue(new Error("conflict"));
  mocked.client = { preferences: { micos: vi.fn(async () => initial()), updateMicos } } as unknown as RpcClient;
  await render();
  await type(instructionsArea(), "Always plan first."); await act(async () => button("Save").click());
  expect(el.querySelector('[role="alert"]')?.textContent).toContain("Could not save");
  expect(instructionsArea().value).toBe("Always plan first.");
  expect(button("Save").disabled).toBe(false);
});

it("starts a plan right away unless the owner picks a wait, and can go back to right away", async () => {
  let state = { ...initial(), defaults: { ...initial().defaults, showPlan: true } };
  const updateMicos = vi.fn(async (input) => {
    const { planAutoStartSeconds, ...patch } = input.patch;
    state = { ...state, revision: state.revision + 1, defaults: { ...state.defaults, ...patch,
      ...(planAutoStartSeconds ? { planAutoStartSeconds } : { planAutoStartSeconds: undefined }) } };
    return state;
  });
  mocked.client = { preferences: { micos: vi.fn(async () => state), updateMicos } } as unknown as RpcClient;
  await render(); await open("Show a plan");
  const wait = () => el.querySelector<HTMLSelectElement>('[aria-label="Start the plan by itself"]')!;
  expect(wait().value).toBe("0");
  expect([...wait().options].map(option => option.textContent)[0]).toBe("Right away");
  await act(async () => { wait().value = "30"; wait().dispatchEvent(new Event("change", { bubbles: true })); });
  expect(updateMicos).toHaveBeenLastCalledWith({ kind: "defaults", revision: 1, patch: { planAutoStartSeconds: 30 } });
  expect(wait().value).toBe("30");
  await act(async () => { wait().value = "0"; wait().dispatchEvent(new Event("change", { bubbles: true })); });
  expect(updateMicos).toHaveBeenLastCalledWith({ kind: "defaults", revision: 2, patch: { planAutoStartSeconds: 0 } });
  expect(wait().value).toBe("0");
});

it("links Mico behavior to the dedicated proactivity section",async()=>{
 const onProactivity=vi.fn();
 mocked.client={preferences:{micos:async()=>initial()}} as unknown as RpcClient;
 await act(async()=>root.render(<MicoBehaviorSettings bots={bots} onBusyChange={busy} onProactivity={onProactivity}/>));
 await act(async()=>[...el.querySelectorAll("button")].find(b=>b.textContent?.includes("Proactivity"))!.click());
 expect(onProactivity).toHaveBeenCalledOnce();
 expect(el.querySelector('[aria-label="Deadlines"]')).toBeNull();
});
it("defaults to three follow-up topics and saves a global pause with the current revision",async()=>{
 const state={revision:1,settings:DEFAULT_FOLLOW_UP_SETTINGS,zone:"UTC",available:true,bots:[],mailboxes:[],controls:{contact:false},offers:[],history:[]};
 const updateAssistance=vi.fn(async({change}:AssistanceUpdate)=>({...state,revision:2,settings:change.kind==="topics"?change.settings:state.settings}));
 mocked.client={preferences:{assistance:async()=>state,updateAssistance}} as unknown as RpcClient;
 await act(async()=>root.render(<ProactivitySettings/>));
 const toggle=(name:string)=>el.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;
 expect(toggle("Ideas to revisit").getAttribute("aria-checked")).toBe("false");
 expect(toggle("Deadlines").getAttribute("aria-checked")).toBe("true");
 await act(async()=>toggle("Follow up across all Micos").click());
 expect(updateAssistance).toHaveBeenCalledWith({revision:1,change:{kind:"topics",settings:{...DEFAULT_FOLLOW_UP_SETTINGS,enabled:false}}});
 expect(el.textContent).toContain("Proactivity is paused");
 await act(async()=>[...el.querySelectorAll("button")].find(b=>b.textContent==="Alerts")!.click());
 expect(el.querySelector<HTMLSelectElement>('[aria-label="Time zone"]')!.disabled).toBe(true);
});
it("keeps edits in the open form and only sends the offer ID for a snooze",async()=>{
 const state={revision:4,noticeId:"n1",githubId:"git",watches:[{id:"org/repo#7",next:0,until:Date.now()+86400000,stopped:false}],canCheck:true,settings:DEFAULT_FOLLOW_UP_SETTINGS,zone:"UTC",available:true,primaryId:"one",bots:[{id:"one",name:"Mico",model:"Model"}],mailboxes:[],controls:{contact:false,limit:null,reserve:0},offers:[{id:"offer",draft:"Hello",title:"Meeting",sources:[{id:"m",quote:"Private quote",at:"2026-12-23T08:00Z"}]}],history:[]};
 state.watches.push(...[1,2,3,4,5].map(n=>({id:`org/repo#${n}`,next:0,until:Date.now()+86400000,stopped:n===5})));
 const followUpNotice=vi.fn(async()=>null);
 const updateAssistance=vi.fn(async()=>state);
 mocked.client={preferences:{assistance:async()=>state,updateAssistance,followUpNotice}} as unknown as RpcClient;
 await act(async()=>root.render(<ProactivitySettings/>));
 const click=async(text:string)=>act(async()=>[...el.querySelectorAll("button")].find(b=>b.textContent===text)!.click());
 await click("Alerts");
 const zone = el.querySelector<HTMLSelectElement>('[aria-label="Time zone"]')!;
 expect(zone.disabled).toBe(false);
 await act(async()=>{zone.value="Asia/Tokyo";zone.dispatchEvent(new Event("change",{bubbles:true}))});
 expect(updateAssistance).toHaveBeenCalledWith({revision:4,change:{kind:"topics",settings:DEFAULT_FOLLOW_UP_SETTINGS,zone:"Asia/Tokyo"}});
 updateAssistance.mockClear();
 await click("Sources");
 expect(el.textContent).toContain("Private AI drafts");
 expect(followUpNotice).not.toHaveBeenCalled();
 await click("Follow-ups");
 expect(followUpNotice).toHaveBeenCalledWith({action:"read",id:"n1"});
 const field=el.querySelector("textarea")!;
 await act(async()=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field,"Local edit");field.dispatchEvent(new Event("input",{bubbles:true}))});
 expect(updateAssistance).not.toHaveBeenCalled();
 await click("Topics");
 await click("Follow-ups");
 expect(el.querySelector("textarea")?.value).toBe("Local edit");
 const writeText=vi.fn(async()=>{});
 Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText}});
 try{await click("Copy draft");expect(writeText).toHaveBeenCalledWith("Local edit")}finally{Reflect.deleteProperty(navigator,"clipboard")}
 await click("Later · 2 hours");
 expect(updateAssistance).toHaveBeenCalledWith({revision:4,change:{kind:"rate",action:"later",id:"offer"}});
 expect(el.textContent).toContain("5/5");
 expect([...el.querySelectorAll("button")].find(b=>b.textContent==="Watch again for seven days")?.disabled).toBe(true);
 await click("Stop watching");
 expect(updateAssistance).toHaveBeenLastCalledWith({revision:4,change:{kind:"watch",id:"org/repo#7",enabled:false}});
 await click("Check now");
 expect(updateAssistance).toHaveBeenLastCalledWith({ revision:4, change:{kind:"check"} });
});

it("opens the linked follow-ups tab and leaves the deep link on tab change", async () => {
  const state = { revision: 1, settings: DEFAULT_FOLLOW_UP_SETTINGS, zone: "UTC", available: true,
    bots: [], mailboxes: [], controls: { contact: false }, offers: [], history: [] };
  mocked.client = { preferences: { assistance: async () => state } } as unknown as RpcClient;
  const leave = vi.fn();
  await act(async () => root.render(<ProactivitySettings openList onLeaveList={leave} />));
  const tabs = [...el.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  expect(tabs).toHaveLength(4);
  expect(tabs.find(tab => tab.getAttribute("aria-selected") === "true")?.textContent).toBe("Follow-ups");
  expect(el.querySelector('[role="tabpanel"]:not([hidden])')?.textContent).toContain("Private follow-ups");
  expect(leave).not.toHaveBeenCalled();
  await act(async () => tabs.find(tab => tab.textContent === "Topics")!.click());
  expect(leave).toHaveBeenCalledOnce();
  expect(el.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Topics");
});

it("puts conversation, instructions and defaults before backup models", async () => {
  mocked.client = { preferences: { micos: async () => initial() } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toMatch(/Conversation.*Instructions for all Micos.*Defaults.*Backup models/s);
});

it("opens the relevant Proactivity tab from search without marking follow-ups as read", async () => {
  const followUpNotice = vi.fn();
  const state = { revision: 1, settings: DEFAULT_FOLLOW_UP_SETTINGS, zone: "UTC", available: true,
    noticeId: "notice", bots: [], mailboxes: [], controls: { contact: false }, offers: [], history: [] };
  mocked.client = { preferences: { assistance: async () => state, followUpNotice } } as unknown as RpcClient;
  await act(async () => root.render(<ProactivitySettings searchTarget="gmail" />));
  expect(el.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Sources");
  await act(async () => root.render(<ProactivitySettings searchTarget="avisos" />));
  expect(el.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("Alerts");
  expect(followUpNotice).not.toHaveBeenCalled();
});
