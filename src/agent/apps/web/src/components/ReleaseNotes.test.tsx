// @vitest-environment jsdom
import {i18n} from '@lingui/core';
import {I18nProvider} from '@lingui/react';
import {act,StrictMode,useState,type ReactNode} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
const mock=vi.hoisted(()=>({show:true,call:false,continuous:false,recording:'idle',ack:vi.fn()}));
// Uncompiled runs (the workspace-root runner) resolve the macro module itself; compiled
// runs import Trans from @lingui/react and use the real provider below.
vi.mock('@lingui/react/macro',()=>({useLingui:()=>({i18n:{locale:'en',_:(d:{message:string})=>d.message},t:(s:TemplateStringsArray,...v:unknown[])=>String.raw(s,...v)}),Trans:({children}:{children:ReactNode})=>children}));
vi.mock('../lib/client-build',()=>({CLIENT_BUILD:'20261117180000'}));
vi.mock('../lib/call-session',()=>({getSnapshot:()=>mock.call}));
vi.mock('../lib/continuous-voice-owner',()=>({hasContinuousVoice:()=>mock.continuous}));
vi.mock('../lib/dictation',()=>({dictation:{get state(){return {status:mock.recording};}}}));
vi.mock('./DesktopUpdates',()=>({useDesktopUpdateSettings:()=>null}));
// Historical upgrades must still work after these versions leave the bounded app bundle.
vi.mock('virtual:agent-changelog', () => import('../../../../CHANGELOG.md?raw'));
vi.mock('../lib/release-notes', async (original) => {
  const actual = await original<typeof import('../lib/release-notes')>();
  return {
    ...actual,
    releaseVersionForClient: () => '0.73.0',
    observeRelease: () => ({ version: '0.73.0', previousVersion: '0.71.0', releases: actual.selectReleases('0.73.0', '0.71.0'), show: mock.show }),
    acknowledgeRelease: mock.ack,
    browserStorage: () => null,
  };
});
import {ReleaseNotes} from './ReleaseNotes';
i18n.load('en',{});i18n.activate('en');
let host:HTMLDivElement;let root:ReturnType<typeof createRoot>;
beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);vi.useFakeTimers();mock.show=true;mock.call=false;mock.continuous=false;mock.recording='idle';mock.ack.mockClear();host=document.createElement('div');document.body.append(host);root=createRoot(host);});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.useRealTimers();vi.unstubAllGlobals();});
function Fixture({allowAutomatic}: {allowAutomatic: boolean}){const [open,setOpen]=useState(false);return <><button onClick={()=>setOpen(true)}>Reopen</button><ReleaseNotes open={open} onOpenChange={setOpen} allowAutomatic={allowAutomatic}/></>;}
async function mount(allowAutomatic = true){await act(async()=>root.render(<StrictMode><I18nProvider i18n={i18n}><Fixture allowAutomatic={allowAutomatic}/></I18nProvider></StrictMode>));}
it('shows real notes once after update, acknowledges and allows manual reopening',async()=>{
 await mount();expect(document.querySelectorAll('[role=dialog]')).toHaveLength(1);
 expect(document.body.textContent).toContain("What's new in Mycellios");
 const close=[...document.querySelectorAll('button')].find(b=>b.textContent==='Got it')!;
 await act(async()=>close.click());expect(mock.ack).toHaveBeenCalledOnce();expect(document.querySelector('[role=dialog]')).toBeNull();
 await act(async()=>vi.advanceTimersByTime(6000));expect(document.querySelector('[role=dialog]')).toBeNull();
 await act(async()=>host.querySelector('button')!.click());expect(document.querySelector('[role=dialog]')).not.toBeNull();
});
it('does not interrupt a first visit',async()=>{mock.show=false;await mount();expect(document.querySelector('[role=dialog]')).toBeNull();});
it('announces after the main workspace becomes ready despite a mounted hidden panel', async () => {
 const panel = document.createElement('div');
 panel.style.display = 'none';
 panel.innerHTML = '<div role="dialog">Hidden panel</div>';
 document.body.append(panel);
 try {
  await mount(false);
  expect(document.querySelector('[data-testid=release-notes-dialog]')).toBeNull();
  await mount();
  expect(document.querySelector('[data-testid=release-notes-dialog]')).not.toBeNull();
  expect(mock.ack).not.toHaveBeenCalled();
 } finally { panel.remove(); }
});
it('shows a deferred announcement immediately when the app returns to the foreground', async () => {
 let visibility = 'hidden';
 const getter = vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility as DocumentVisibilityState);
 try {
  await mount();
  expect(document.querySelector('[data-testid=release-notes-dialog]')).toBeNull();
  visibility = 'visible';
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  expect(document.querySelector('[data-testid=release-notes-dialog]')).not.toBeNull();
 } finally { getter.mockRestore(); }
});
it.each(['call','continuous voice session','recording','dialog'] as const)('waits while another %s is active',async(kind)=>{
 if(kind==='call')mock.call=true;if(kind==='continuous voice session')mock.continuous=true;if(kind==='recording')mock.recording='listening';
 const blocker=document.createElement('div');if(kind==='dialog'){blocker.setAttribute('role','dialog');document.body.append(blocker);}
 await mount();expect(document.querySelector('[data-testid=release-notes-dialog]')).toBeNull();
 mock.call=false;mock.continuous=false;mock.recording='idle';blocker.remove();
 await act(async()=>vi.advanceTimersByTime(1500));expect(document.querySelector('[data-testid=release-notes-dialog]')).not.toBeNull();
});
it('does not reopen a manually acknowledged notice when a delayed call ends',async()=>{
 mock.call=true;await mount();await act(async()=>host.querySelector('button')!.click());
 await act(async()=>[...document.querySelectorAll('button')].find(b=>b.textContent==='Got it')!.click());
 mock.call=false;await act(async()=>vi.advanceTimersByTime(3000));expect(document.querySelector('[role=dialog]')).toBeNull();
});
it('summarizes skipped versions like an update and links the full changelog',async()=>{
 await mount();const dialog=document.querySelector('[data-testid=release-notes-dialog]')!;
 expect(dialog.textContent).toContain('Updated from 0.71.0 to 0.73.0');
 expect([...dialog.querySelectorAll('[data-release-group]')].map(n=>n.getAttribute('data-release-group'))).toEqual(['changed','fixed']);
 const showFixes = [...dialog.querySelectorAll('button')].find(button => /^Show \d+ fixes$/.test(button.textContent ?? ''))!;
 await act(async () => showFixes.click());
 expect(dialog.textContent).toContain('Center the credits card in the sidebar.');
 expect(dialog.querySelector('a[href="https://www.mycellios.com/changelog"]')).not.toBeNull();
});
