import { macNamedControl } from "./lens-named-control.js";
import { macKeys } from "./dive-keys.js";
import { macObserve, parseTargets } from "./dive-observe.js";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { describeAction, macPrompt, windowsPrompt } from "./dive-desktop.js";

// JXA returns opaque CF references for AX attributes, even for strings and booleans.
const castRefToObject = (ref: {value: unknown}) => ref.value;

it.each(["stable","secure","switch","modifier","mouse","terminal"])("Mac shortcut checks native focus before dispatch (%s)",mode=>{
  const post=vi.fn(), field={}, app={};
  const front={processIdentifier:23,bundleIdentifier:mode==="terminal"?"com.apple.Terminal":mode==="brave"?"com.brave.Browser":"com.google.Chrome"};
  let reads=0;
  const api=Object.assign((s:string)=>s,{
    NSString:{alloc:{initWithDataEncoding:()=>JSON.stringify({scope:"browser",code:123,flags:0})}},
    NSFileHandle:{fileHandleWithStandardInput:{}}, NSWorkspace:{sharedWorkspace:{frontmostApplication:front}},
    NSEvent:{modifierFlags:mode==="modifier"?0x100000:0,pressedMouseButtons:mode==="mouse"?1:0},
    AXIsProcessTrusted:()=>true,AXUIElementCreateApplication:()=>app,CFEqual:Object.is,
    AXUIElementCopyAttributeValue:(element:object,key:string,out:unknown[])=>{
      if(key==="AXSubrole"){
        expect(element).toBe(field);
        out[0]={value:mode==="secure"?"AXSecureTextField":"AXWebArea"};
      } else {
        expect(element).toBe(app);
        out[0]={value:++reads===2 && mode==="switch"?{}:field};
      }
      return 0;
    },
    CGEventCreateKeyboardEvent:(_:unknown,code:number,down:boolean)=>({code,down}),
    CGEventSetFlags:(e:object,flags:number)=>Object.assign(e,{flags}),CGEventPostToPid:post,
  });
  const result=runInNewContext(macKeys+"\nrun()",{
    $:api,ObjC:{import:vi.fn(),castRefToObject,unwrap:(x:unknown)=>x},Ref:()=>[],
  });
  if(mode==="stable"){
    expect(result).toBe("sent");
    expect(post.mock.calls).toEqual([[23,{code:123,down:true,flags:0}],[23,{code:123,down:false,flags:0}]]);
  } else expect(post).not.toHaveBeenCalled();
});

// Run the shipped JXA program with a fake Accessibility tree, no OS events.
function mac(change: string, action: "move" | "point" | "click" | "open_image" = "click") {
  const initial = { AXRole:"AXButton", AXTitle:change==="sensitive" ? "Enviar" : "Buscar", AXEnabled:true, AXWindow:{} };
  const web={AXRole:"AXWebArea"};
  if (action==="open_image" && change!=="button") Object.assign(initial,{AXRole:"AXImage",AXParent:web});
  const element = change === "replaced" ? {...initial} : initial;
  const press = vi.fn(() => 0), post = vi.fn();
  let second = false;
  const prompt = vi.fn();
  const positions: number[][] = [];
  const close = vi.fn(), flush = vi.fn();
  const panel = {
    setFrameOrigin: (value: {x:number,y:number}) => {
      positions.push([value.x,value.y]);
      second = true;
      if (change === "renamed") element.AXTitle = "Eliminar";
      if (change === "window") element.AXWindow = {};
      if (change === "disabled") element.AXEnabled = false;
      if (change === "during") initial.AXTitle = "Inicio";
    },
    orderOut: vi.fn(), get close() { close(); return true; },
  };
  const api = Object.assign((s:string) => s, {
    NSString:{alloc:{initWithDataEncoding:()=>JSON.stringify(describeAction({action,x:500,y:300,expectedName:change==="differentTarget"?"home":undefined}))}},
    NSFileHandle:{fileHandleWithStandardInput:{}}, NSScreen:{screens:{count:change==="multi"?"2":"1"}},
    CGDisplayBounds:()=>({size:{width:1440,height:900}}), CGMainDisplayID:()=>1,
    CGPointMake:(x:number,y:number)=>({x,y}), AXIsProcessTrusted:()=>change!=="permissions",
    NSEvent: { pressedMouseButtons: 0, get mouseLocation() { return {x: change==="takeover" && second ? 55 : 32, y:32}; } },
    CGEventSourceKeyState: () => change==="escape" && second,
    NSMakePoint: (x:number, y:number) => ({x,y}), NSMakeRect: vi.fn(), NSMakeSize: vi.fn(),
    NSApplication:{sharedApplication:{}}, CATransaction:{get flush(){flush();return true;}},
    NSPanel: {alloc:{initWithContentRectStyleMaskBackingDefer:()=>panel}},
    NSImageView: {alloc:{initWithFrame:()=>({})}}, NSImage:{alloc:{initWithSize:()=>({})}},
    NSWorkspace: {sharedWorkspace:{accessibilityDisplayShouldReduceMotion:change==="reduced",
      frontmostApplication:{processIdentifier:1,bundleIdentifier:change==="other"?"com.apple.finder":"com.google.Chrome"}}},
    AXUIElementCreateApplication:()=>({
      AXFocusedWindow:Object.assign(initial.AXWindow,{AXChildren:{
        count:1,objectAtIndex:()=>({AXRole:"AXTabGroup",AXChildren:{count:1}}),
      }}),
    }),

    NSColor: {colorWithSRGBRedGreenBlueAlpha:()=>({}),whiteColor:{},blackColor:{}},
    NSBezierPath: {bezierPath:{moveToPoint:vi.fn(),lineToPoint:vi.fn()},bezierPathWithOvalInRect:()=>({})},
    CGEventCreateMouseEvent: (_: unknown,type:number) => type,
    AXUIElementCreateSystemWide:()=>({}),
    AXUIElementCopyElementAtPosition:(_:unknown,x:number,y:number,out:unknown[])=>{
      const current=second ? element : initial;
      out[0]=action==="open_image"?{value:current}:current;
      return change==="gone" && second ? 1 : 0;
    },
    AXUIElementCopyAttributeValue:(e:Record<string,unknown>,k:string,out:unknown[])=>{
      out[0]={value:e[k]}; return 0;
    },
    AXUIElementPerformAction:press, CFEqual:Object.is, CGEventPost:post,
  });
  const result = runInNewContext(macPrompt+"\nrun()", {
    $:api, ObjC:{import:()=>{},castRefToObject,unwrap:(x:unknown)=>x}, Ref:()=>[], delay:()=>{},
    Application:{currentApplication:()=>({displayDialog:prompt})},
  });
  return {result,press,post,prompt,initial,positions,close,flush};
}

it.each(["replaced","renamed","window","disabled","gone","during","takeover","escape","sensitive","multi","permissions"])(
  "rejects unsafe or interrupted clicks when %s", change => {
    const {result,press,post}=mac(change);
    expect(result).not.toBe("approved");
    expect(press).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });
it.each(["button","other","permissions","multi","replaced","window","gone","takeover","escape"])("never presses an image link or a substitute control (%s)",change=>{
  const {result,press,post}=mac(change,"open_image");
  expect(result).not.toBe("approved");
  expect(press).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});
it("invokes a navigation button automatically once without a coordinate click", () => {
  const {result,press,prompt,post,initial}=mac("stable");
  expect(result).toBe("approved");
  expect(prompt).not.toHaveBeenCalled();
  expect(windowsPrompt).not.toContain("MessageBox");
  expect(press).toHaveBeenCalledExactlyOnceWith(initial,"AXPress");
  expect(post).not.toHaveBeenCalled();
  expect(windowsPrompt).toContain("Automation]::Compare");
  expect(windowsPrompt).not.toContain("mouse_event(6,");
});


it("slides the Lens pointer, pulses at the target and removes it before pressing", () => {
  const {positions, close, press, flush} = mac("stable");
  expect(flush).toHaveBeenCalledTimes(positions.length);
  expect(positions).toHaveLength(31);
  expect(positions[0]).toEqual([0,0]);
  expect(positions[9]).toEqual([344,299]);
  expect(positions.slice(18)).toEqual(Array(13).fill([688,598]));
  expect(close).toHaveBeenCalledBefore(press);
  expect(mac("sensitive").positions).toHaveLength(0);
  expect(mac("reduced").positions).toEqual([[688,598]]);
});

it("moves the system pointer once and never generates a mouse click", () => {
  const {post, press, close} = mac("stable", "move");
  expect(post).toHaveBeenCalledExactlyOnceWith(0, 5);
  expect(close).toHaveBeenCalledBefore(post);
  expect(press).not.toHaveBeenCalled();
});

it("only marks the current location for scroll and skips markers for app launches", () => {
  const frames = describeAction({action:"scroll_up"}).cursor!.frames;
  expect(frames.every(f => f.progress === 1)).toBe(true);
  expect(frames.at(-1)!.radius).toBeGreaterThan(frames[0]!.radius);
  expect(describeAction({action:"browser"}).cursor).toBeUndefined();
  expect(windowsPrompt.indexOf("$result = Show-LensCursor\n")).toBeLessThan(windowsPrompt.indexOf("$after = Get-DiveTarget"));
  expect(Buffer.from(windowsPrompt,"utf16le").toString("base64").length).toBeLessThan(32000);
});

it("compresses the pointer on click and eases the ring out without moving its tip", () => {
  const click = describeAction({action:"click",x:500,y:500}).cursor!.frames;
  expect(click[24]!.scale).toBeCloseTo(0.78);
  expect(click[30]!.scale).toBeCloseTo(1);
  expect(click[30]!.weight).toBeLessThan(click[18]!.weight);
  expect(click.slice(18).every(frame => frame.progress === 1)).toBe(true);
  expect(describeAction({action:"move",x:500,y:500}).cursor!.frames.every(f=> !f.radius)).toBe(true);
});

it.each(["Enviar", "Pay", "Delete", "Confirmar", "Permitir", "Aceptar", "Settings and pay"])(
  "excludes ambiguous and sensitive controls like %s from automatic clicks", name => {
    const {navigation} = describeAction({action:"click",x:500,y:500});
    expect(navigation).not.toContain(name.toLowerCase());
  });

it("rejects an observed target whose label changed before the click", () => {
  const f = mac("differentTarget");
  expect(f.result).toBe("denied");
  expect(f.press).not.toHaveBeenCalled();
  expect(f.positions).toHaveLength(0);
});

it("keeps only known, on-screen navigation targets and drops arbitrary text", () => {
  expect(parseTargets(JSON.stringify([
    {name:"buscar",x:200,y:300,title:"private"},
    {name:"send",x:10,y:20}, {name:"home",x:1001,y:20}, {name:"menu",x:null,y:5}
  ]))).toEqual([{name:"buscar",x:200,y:300}]);
});

it("reads a fresh Mac navigation target without invoking it", () => {
  const button = { AXRole:"AXButton",AXTitle:"Buscar",AXEnabled:true,AXPosition:{x:90,y:180},AXSize:{width:20,height:40} };
  const window = {AXRole:"AXWindow",AXChildren:{count:1,objectAtIndex:()=>button}};
  const api = Object.assign((s:string)=>s, {
    NSString:{alloc:{initWithDataEncoding:()=>JSON.stringify(["buscar"])}},
    NSFileHandle:{fileHandleWithStandardInput:{}}, NSScreen:{screens:{count:1}},
    NSWorkspace:{sharedWorkspace:{frontmostApplication:{processIdentifier:1}}},
    AXIsProcessTrusted:()=>true,CGDisplayBounds:()=>({size:{width:1001,height:1001}}),
    CGMainDisplayID:()=>1, CGPointMake:vi.fn(),CGSizeMake:vi.fn(),
    AXUIElementCreateApplication:()=>({AXFocusedWindow:window}),
    AXUIElementCreateSystemWide:()=>({}), CFEqual:Object.is,
    AXUIElementCopyAttributeValue:(element:Record<string,unknown>,key:string,out:unknown[])=>{
      out[0]={value:element[key]};return 0;
    },
    NSMutableData:{dataWithLength:(size:number)=>{
      expect(size).toBe(16);
      const bytes={};
      return {bytes,mutableBytes:bytes};
    }},
    NSValue:{valueWithBytesObjCType:(bytes:object,type:string)=>
      type==="{CGPoint=dd}"?{pointValue:bytes}:{sizeValue:bytes}},
    AXValueGetValue:(value:object,_type:number,out:object)=>{Object.assign(out,value);return true;},
    AXUIElementCopyElementAtPosition:(_:unknown,x:number,y:number,out:unknown[])=>{
      out[0]={value:button};return x===100 && y===200 ? 0 : 1;
    },
  });
  const result = runInNewContext(macObserve+"\nrun()", {
    $:api,ObjC:{import:vi.fn(),castRefToObject,unwrap:(x:unknown)=>x},Ref:()=>[],
  });
  expect(parseTargets(result)).toEqual([{name:"buscar",x:100,y:200}]);
});

it("points without issuing mouse or press events", () => {
  const {result,post,press,positions} = mac("stable","point");
  expect(result).toBe("approved");
  expect(positions.length).toBeGreaterThan(1);
  expect(post).not.toHaveBeenCalled();
  expect(press).not.toHaveBeenCalled();
});

it.each([
  ["copy","Hola","Hola"],
  ["select","Hola","Hola"],
  ["select","Hola Hola",null],
  ["copy","otro",null],
  ["append","Hola","Hola planeta"],
  ["replace","Hola mundo","Hola planeta"],
  ["replace","mundo mundo",null],
  ["focus","Hola",null],
  ["secure","",null],
  ["otherApp","",null],
  ["search",""," planeta"],
  ["search","ocupado",null],
] as const)("checks the native field before editing (%s, %s)", (mode,old,expected) => {
  const search = mode === "search";
  const field = {AXRole:search?"AXTextField":"AXTextArea", AXEnabled:true, AXValue:old,
    AXSubrole:search?"AXSearchField":mode==="secure"?"AXSecureTextField":null};
  const request = describeAction(mode==="copy" || mode==="select" ? {action:mode,text:"Hola"} : {action:"type", text:mode==="replace"?"planeta":" planeta",
    replace:mode==="replace"?"mundo":undefined});
  const copied = vi.fn(()=>true);
  const write = vi.fn((_field:unknown,key:string,value:string) => { if (key==="AXValue") field.AXValue=value; return 0; });
  let focused = false;
  const api = Object.assign((v:string)=>v, {
    NSString:{alloc:{initWithDataEncoding:()=>JSON.stringify(request)}},
    NSFileHandle:{fileHandleWithStandardInput:{}}, NSScreen:{screens:{count:1}},
    CGDisplayBounds:()=>({size:{width:1440,height:900}}), CGMainDisplayID:()=>1,
    CGPointMake:vi.fn(), AXIsProcessTrusted:()=>true, CGEventSourceKeyState:()=>false,
    NSEvent:{mouseLocation:{x:10,y:20},pressedMouseButtons:0},
    NSWorkspace:{sharedWorkspace:{frontmostApplication:{bundleIdentifier:
      search?"com.apple.Safari":mode==="otherApp"?"com.apple.Terminal":"com.apple.TextEdit"}}},
    AXUIElementCreateSystemWide:()=>({get AXFocusedUIElement(){
      if (focused && mode==="focus") return {...field};
      focused=true;
      return field;
    }}),
    AXUIElementCopyAttributeValue:(el:Record<string,unknown>,key:string,out:unknown[])=>{
      out[0]={value:el[key]}; return 0;
    },
    AXUIElementSetAttributeValue:write, CFEqual:Object.is,
    CFRangeMake:vi.fn(), AXValueCreate:()=>42, NSPasteboard:{generalPasteboard:{setStringForType:copied}},
  });
  const result = runInNewContext(macPrompt+"\nrun()", {
    $:api, ObjC:{import:()=>{},castRefToObject,unwrap:(x:unknown)=>x}, Ref:()=>[],
  });
  expect(result==="approved").toBe(expected!==null);
  expect(copied).toHaveBeenCalledTimes(mode==="copy" && expected!==null?1:0);
  expect(write).toHaveBeenCalledTimes(expected===null || mode==="copy"?0:1);
  if (mode==="select" && expected!==null) expect(write).toHaveBeenCalledWith(field,"AXSelectedTextRange",42);
  expect(field.AXValue).toBe(expected??old);
});

it("keeps pointer timing bounded and independent of model arguments", () => {
  const req = {action:"point",x:100,y:200,note:"Aquí"} as const;
  expect(["slow","normal","fast","invalid"].map(speed=>describeAction(req,speed).interval)).toEqual([30,16,9,16]);
  expect(describeAction(req).cursor?.frames.at(-1)?.radius).toBeGreaterThan(0);
});

import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileDrop } from "./dive-files.js";

it.each(["move","conflict","different","changed","parent","script","nested","cancel"])(
  "handles a selected document drop without overwriting: %s", async mode=>{
    const home=await realpath(await mkdtemp(join(tmpdir(),"lens-test-")));
    const root=join(home,"Downloads");
    const name=mode==="script"?"sample.exe":"sample.txt";
    const source=join(root,name);
    const dest=join(root,"Archive",name);
    const ctrl=new AbortController();
    try {
      await mkdir(join(root,"Archive"),{recursive:true});
      await writeFile(source,"document");
      if(mode==="conflict") await writeFile(dest,"keep");
      if(mode==="cancel") ctrl.abort();
      let reads=0;
      const selection=async()=>mode==="changed" && reads++ ? "" : mode==="nested"?dest:source;
      const result=await fileDrop(mode==="different"?"other.txt":name, mode==="parent"?"..":"Archive",ctrl.signal,selection,home);
      if(mode==="move"){
        expect(result).toBe("sent");
        expect(await readFile(dest,"utf8")).toBe("document");
        await expect(readFile(source)).rejects.toMatchObject({code:"ENOENT"});
      } else {
        expect(result).not.toBe("sent");
        expect(await readFile(source,"utf8")).toBe("document");
        if(mode==="conflict") expect(await readFile(dest,"utf8")).toBe("keep");
      }
    } finally { await rm(home,{recursive:true,force:true}); }
  });


function namedMac(mode:string, fill=false) {
  const label=mode==="payment"?"Pagar ahora":mode==="send"?"Enviar mensaje":fill?"Destino":"Mostrar rutas";
  const req=fill?{action:"fill",label,text:"Granada"}:{action:"activate",label};
  const list=(...items:unknown[])=>({count:items.length,objectAtIndex:(n:number)=>items[n]});
  const win={AXSubrole:"AXStandardWindow",AXRole:"AXWindow",AXChildren:list()};
  const field={AXRole:fill?"AXTextField":"AXButton",AXTitle:label,AXSubrole:mode==="password"?"AXSecureTextField":"",
    AXWindow:win,AXEnabled:true,AXValue:mode==="existing"?"otra cosa":"",AXPosition:true,AXSize:true};
  if (mode==="linked" || mode==="sensitiveLinked") {
    if(mode==="linked")field.AXTitle="";
    Object.assign(field,{AXTitleUIElement:{AXRole:"AXStaticText",AXValue:mode==="linked"?label:"Contraseña"}});
  }
  const second={...field,AXPosition:2};
  let left=20;
  if(mode==="absent") field.AXTitle="Otro";
  const web={AXRole:mode==="toolbar"?"AXToolbar":"AXWebArea",AXChildren:mode==="duplicate"?list(field,second):list(field)};
  win.AXChildren=list(web);
  const app={AXFocusedWindow:win,AXFocusedUIElement:field};
  const front={processIdentifier:5,bundleIdentifier:mode==="terminal"?"com.apple.Terminal":"com.google.Chrome"};
  const press=vi.fn(()=>0),write=vi.fn((e:Record<string,unknown>,k:string,v:unknown)=>{e[k]=v;return 0;});
  let after=false;
  const api=Object.assign((x:string)=>x,{
    NSWorkspace:{sharedWorkspace:{frontmostApplication:front}},AXUIElementCreateApplication:()=>app,
    CFEqual:Object.is,AXUIElementCreateSystemWide:()=>({}),NSMutableData:{dataWithLength:()=>({})},
    AXValueGetValue:(p:unknown,k:number)=>{if(k===1)left=p===2?80:20;return true;},NSValue:{valueWithBytesObjCType:()=>({pointValue:{x:left,y:10},sizeValue:{width:40,height:20}})},
    AXUIElementCopyElementAtPosition:(_:unknown,x:number,y:number,out:unknown[])=>{
      out[0]={value:x===100?second:after && mode==="replaced"?{...field}:field};return 0;
    },
    CGPointMake:(x:number,y:number)=>({x,y}),CGDisplayBounds:()=>({size:{width:900,height:800}}),
    CGMainDisplayID:()=>1,NSScreen:{screens:{count:1}},AXUIElementPerformAction:press,AXUIElementSetAttributeValue:write,
  });
  const mouse=vi.fn();
  const result=runInNewContext("(function(){let point,origin;"+macNamedControl+"})()",{
    req,mouse,delay:()=>{},$:api,Ref:()=>[],ObjC:{castRefToObject,unwrap:(x:unknown)=>x},size:{width:900,height:800},
    interrupted:()=>false,attribute:(o:Record<string,unknown>,k:string)=>o[k]??null,
    showCursor:()=>{after=true;if(mode==="rename")field.AXTitle="Eliminar";if(mode==="switch")front.processIdentifier++;return true;},
  });
  return {result,press,write,field,mouse};
}

it.each(["payment","send","password","existing","toolbar","terminal","duplicate","replaced","rename","switch"])(
  "rejects unsafe or ambiguous named Mac controls (%s)",mode=>{
    const f=namedMac(mode,mode==="password"||mode==="existing");
    expect(f.result).not.toBe("approved");
    expect(f.press).not.toHaveBeenCalled();
    expect(f.write).not.toHaveBeenCalled();
    expect(f.mouse).not.toHaveBeenCalled();
  });
it("uses linked labels locally and distinguishes blocked fields from missing ones",()=>{
  expect(namedMac("linked",true).result).toBe("approved");
  expect(namedMac("brave").result).toBe("approved");
  for(const mode of ["sensitiveLinked","existing","password"]) {
    expect(namedMac(mode,true).result).toBe("denied");
  }
  expect(namedMac("toolbar").result).toBe("denied");
  expect(namedMac("absent").result).toBe("missing");
});
it("activates a newly named visible button and fills a blank field without submitting",()=>{
  const button=namedMac("ok"), input=namedMac("ok",true);
  expect(button.result).toBe("approved");
  expect(button.mouse.mock.calls).toEqual([[1],[2]]);
  expect(input.mouse.mock.calls).toEqual([[1],[2]]);
  expect(input.result).toBe("approved");
  expect(input.field.AXValue).toBe("Granada");
  expect(input.press).not.toHaveBeenCalled();
});
