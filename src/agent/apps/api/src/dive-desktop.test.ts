import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { describeAction, macPrompt, windowsPrompt } from "./dive-desktop.js";

// Run the shipped JXA program with a fake Accessibility tree, no OS events.
function mac(change: string, action: "move" | "click" = "click") {
  const initial = { AXRole:"AXButton", AXTitle:change==="sensitive" ? "Enviar" : "Buscar", AXEnabled:true, AXWindow:{} };
  const element = change === "replaced" ? {...initial} : initial;
  const press = vi.fn(() => 0), post = vi.fn();
  let second = false;
  const prompt = vi.fn();
  const positions: number[][] = [];
  const close = vi.fn();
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
    NSString:{alloc:{initWithDataEncoding:()=>JSON.stringify(describeAction({action,x:500,y:300}))}},
    NSFileHandle:{fileHandleWithStandardInput:{}}, NSScreen:{screens:{count:change==="multi"?"2":"1"}},
    CGDisplayBounds:()=>({size:{width:1440,height:900}}), CGMainDisplayID:()=>1,
    CGPointMake:(x:number,y:number)=>({x,y}), AXIsProcessTrusted:()=>change!=="permissions",
    NSEvent: { pressedMouseButtons: 0, get mouseLocation() { return {x: change==="takeover" && second ? 55 : 32, y:32}; } },
    CGEventSourceKeyState: () => change==="escape" && second,
    NSMakePoint: (x:number, y:number) => ({x,y}), NSMakeRect: vi.fn(), NSMakeSize: vi.fn(),
    NSPanel: {alloc:{initWithContentRectStyleMaskBackingDefer:()=>panel}},
    NSImageView: {alloc:{initWithFrame:()=>({})}}, NSImage:{alloc:{initWithSize:()=>({})}},
    NSWorkspace: {sharedWorkspace:{accessibilityDisplayShouldReduceMotion:change==="reduced"}},
    NSColor: {colorWithSRGBRedGreenBlueAlpha:()=>({}),whiteColor:{},blackColor:{}},
    NSBezierPath: {bezierPath:{moveToPoint:vi.fn(),lineToPoint:vi.fn()},bezierPathWithOvalInRect:()=>({})},
    CGEventCreateMouseEvent: (_: unknown,type:number) => type,
    AXUIElementCreateSystemWide:()=>({}),
    AXUIElementCopyElementAtPosition:(_:unknown,x:number,y:number,out:unknown[])=>{
      out[0]=second ? element : initial;
      return change==="gone" && second ? 1 : 0;
    },
    AXUIElementCopyAttributeValue:(e:Record<string,unknown>,k:string,out:unknown[])=>{
      out[0]=e[k]; return 0;
    },
    AXUIElementPerformAction:press, CFEqual:Object.is, CGEventPost:post,
  });
  const result = runInNewContext(macPrompt+"\nrun()", {
    $:api, ObjC:{import:()=>{},unwrap:(x:unknown)=>x}, Ref:()=>[], delay:()=>{},
    Application:{currentApplication:()=>({displayDialog:prompt})},
  });
  return {result,press,post,prompt,initial,positions,close};
}

it.each(["replaced","renamed","window","disabled","gone","during","takeover","escape","sensitive","multi","permissions"])(
  "rejects unsafe or interrupted clicks when %s", change => {
    const {result,press,post}=mac(change);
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
  const {positions, close, press} = mac("stable");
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
