import { spawn } from "node:child_process";

// The native panel only receives fixed state codes. It cannot see the screen,
// microphone, user requests, model text or input events.
export const macIndicator = String.raw`
ObjC.import("AppKit");
ObjC.import("QuartzCore");
function run() {
  $.NSApplication.sharedApplication;
  const screen = $.NSScreen.mainScreen.visibleFrame;
  const panel = $.NSPanel.alloc.initWithContentRectStyleMaskBackingDefer(
    $.NSMakeRect(Math.round(screen.origin.x+screen.size.width/2-85),screen.origin.y+20,170,44),
    $.NSWindowStyleMaskNonactivatingPanel,$.NSBackingStoreBuffered,false);
  panel.releasedWhenClosed=false;
  panel.opaque=false;
  panel.backgroundColor=$.NSColor.clearColor;
  panel.hasShadow=false;
  panel.ignoresMouseEvents=true;
  panel.hidesOnDeactivate=false;
  panel.level=$.NSStatusWindowLevel;
  panel.collectionBehavior=$.NSWindowCollectionBehaviorCanJoinAllSpaces | $.NSWindowCollectionBehaviorFullScreenAuxiliary;
  const view=$.NSView.alloc.initWithFrame($.NSMakeRect(0,0,170,44));
  panel.contentView=view;
  function color(r,g,b,a){return $.NSColor.colorWithSRGBRedGreenBlueAlpha(r,g,b,a)}
  function circle(x,y,d){
    const v=$.NSView.alloc.initWithFrame($.NSMakeRect(x,y,d,d));
    v.wantsLayer=true;v.layer.cornerRadius=d/2;view.addSubview(v);return v;
  }
  const bg=circle(2,3,38); bg.setFrame($.NSMakeRect(2,3,166,38));
  bg.layer.backgroundColor=color(0.065,0.08,0.09,0.96).CGColor;
  const halo=circle(11,10,24), dot=circle(18,17,10);
  const label=$.NSTextField.labelWithString("Lens");
  label.setFrame($.NSMakeRect(43,12,123,20));
  label.font=$.NSFont.systemFontOfSizeWeight(13,0.28);
  label.textColor=$.NSColor.whiteColor;
  view.addSubview(label);
  const states=["Escuchando","Te oigo","Pensando…","Actuando","Comprobando","Hablando","Sin respuesta","Acción bloqueada","Repite la orden","Modo texto","Sin micrófono","Límite alcanzado"];
  const reduced=$.NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
  const input=$.NSFileHandle.fileHandleWithStandardInput;
  let last=-1;
  panel.orderFrontRegardless;
  try {
    while(true){
      const data=input.availableData;
      if(!data.length)return;
      const s=ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data,$.NSUTF8StringEncoding));
      const n=s.charCodeAt(s.length-1)-65;
      if(!states[n])return;
      const warn=n===6||n===7||n===8||n>=10;
      $.CATransaction.begin;
      $.CATransaction.setDisableActions(true);
      if(last!==n){
        last=n;
        const tint=warn?color(1,0.69,0.25,1):n>=2&&n<=4?color(0.61,0.73,1,1):color(0.21,0.95,0.69,1);
        dot.layer.backgroundColor=tint.CGColor;
        halo.layer.backgroundColor=tint.CGColor;
        label.stringValue=states[n];
      }
      halo.layer.opacity=reduced||warn||n===4?0.2:0.21+0.13*Math.sin(Date.now()/(n===0?330:125));
      panel.displayIfNeeded;
      $.CATransaction.commit;
      $.CATransaction.flush;
      if(n===11){ $.NSThread.sleepForTimeInterval(5); return; }
    }
  } finally {panel.orderOut(null)}
}
`;

export function lensActivity() {
  let state = 0, since = Date.now(), audioUntil = 0, mic = 0;
  let keyboard = false;
  function set(next:number) {
    state=next;
    since=Date.now();
  }
  return {
    receive(data:string|ArrayBuffer) {
      if (typeof data !== "string") { mic=Date.now(); keyboard=false; }
      else if (data==="mode:text" || data.startsWith("text:")) keyboard=true;
      else if (data==="mode:voice") { keyboard=false; mic=Date.now(); }
    },
    send(data:string|ArrayBuffer) {
      if (typeof data!=="string") {
        audioUntil=Math.max(Date.now(),audioUntil)+data.byteLength/48;
        return;
      }
      if (data==="task:stopped") {audioUntil=0;set(0);}
      if (data==="ready") {mic=Date.now();set(0);}
      if (data==="task:ready" || data==="action:sent") set(0);
      if (data==="task:reading" || data==="task:thinking") set(2);
      if (data==="task:listening") { audioUntil=0; set(1); }
      if (data.startsWith("frame:") && !keyboard && state!==4) set(2);
      if (data==="action:pending") set(3);
      if (data==="action:checking") set(4);
      if (data==="action:failed" || data==="action:denied") set(7);
      if (data==="action:retry" || data==="task:error") set(8);
    },
    value() {
      if (state>=7 && Date.now()-since<5000) return state;
      if (Date.now()<audioUntil) return 5;
      if (state===1) return Date.now()-mic>2500 ? 10 : 1;
      if (state>=2 && state<=4) return Date.now()-since>9000 ? 6 : state;
      return keyboard ? 9 : Date.now()-mic>2500 ? 10 : 0;
    },
  };
}

export function startLensIndicator() {
  if (process.platform!=="darwin") return;
  const activity=lensActivity();
  const panel=spawn("/usr/bin/osascript",["-l","JavaScript","-e",macIndicator],{stdio:["pipe","ignore","ignore"]});
  const timer=setInterval(()=>{
    if (!panel.stdin.destroyed && !panel.stdin.writableNeedDrain)
      panel.stdin.write(String.fromCharCode(65+activity.value()));
  },120);
  const stop=()=>{clearInterval(timer);panel.stdin.end();};
  panel.on("error",stop).on("exit",stop);
  panel.stdin.on("error",stop);
  function limit() {
    clearInterval(timer);
    if (!panel.stdin.destroyed) panel.stdin.end("L");
  }
  return {...activity,stop,limit};
}
