import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { describeAction, macPrompt, windowsPrompt } from "./dive-desktop.js";

// Run the shipped JXA program with a fake Accessibility tree, no OS events.
function mac(change: string) {
  const initial = { AXRole:"AXButton", AXTitle:"Aceptar", AXEnabled:true, AXWindow:{} };
  const element = change === "replaced" ? {...initial} : initial;
  const press = vi.fn(() => 0), post = vi.fn();
  let confirmed = false;
  const prompt = vi.fn(() => {
    confirmed = true;
    if (change === "renamed") element.AXTitle = "Eliminar";
    if (change === "window") element.AXWindow = {};
    if (change === "disabled") element.AXEnabled = false;
    return {buttonReturned:change === "cancel" ? "Cancelar" : "Permitir"};
  });
  const api = Object.assign((s:string) => s, {
    NSString:{alloc:{initWithDataEncoding:()=>JSON.stringify(describeAction({action:"click",x:500,y:300}))}},
    NSFileHandle:{fileHandleWithStandardInput:{}}, NSScreen:{screens:{count:change==="multi"?"2":"1"}},
    CGDisplayBounds:()=>({size:{width:1440,height:900}}), CGMainDisplayID:()=>1,
    CGPointMake:(x:number,y:number)=>({x,y}), AXIsProcessTrusted:()=>change!=="permissions",
    AXUIElementCreateSystemWide:()=>({}),
    AXUIElementCopyElementAtPosition:(_:unknown,x:number,y:number,out:unknown[])=>{
      out[0]=confirmed ? element : initial;
      return change==="gone" && confirmed ? 1 : 0;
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
  return {result,press,post,prompt,initial};
}

it.each(["replaced","renamed","window","disabled","gone","cancel","multi","permissions"])(
  "rejects unsafe or unconfirmed clicks when %s", change => {
    const {result,press,post}=mac(change);
    expect(result).not.toBe("approved");
    expect(press).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });
it("invokes the confirmed button once without a coordinate click", () => {
  const {result,press,prompt,post,initial}=mac("stable");
  expect(result).toBe("approved");
  expect(prompt).toHaveBeenCalledWith(expect.stringContaining("Aceptar"),expect.anything());
  expect(press).toHaveBeenCalledExactlyOnceWith(initial,"AXPress");
  expect(post).not.toHaveBeenCalled();
  expect(windowsPrompt).toContain("Automation]::Compare");
  expect(windowsPrompt).not.toContain("mouse_event(6,");
});
