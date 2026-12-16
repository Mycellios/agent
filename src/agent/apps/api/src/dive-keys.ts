import { createInterface } from "node:readline";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import type { DiveControl } from "@mycellios/adapters";

// Fixed host shortcuts only. No key strings, modifier lists or process IDs
// supplied by the caller. Never forward arbitrary keystrokes to a web page.
const bindings = {
  arrow_left:["{LEFT}",123], arrow_right:["{RIGHT}",124], arrow_down:["{DOWN}",125], arrow_up:["{UP}",126],
  find: ["^f",3], new_tab:["^t",17], next_tab:["^{TAB}",48], previous_tab:["^+{TAB}",48],
  zoom_in:["^{+}",24], zoom_out:["^-",27], reset_zoom:["^0",29],
  select_all:["^a",0], bold:["^b",11], italic:["^i",34], underline:["^u",32],
} as const;

const windowsKeyHost = String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase,System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class LensKeys {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
function Send-LensShortcut($r) {
$field = [Windows.Automation.AutomationElement]::FocusedElement
if (!$field -or $field.Current.IsPassword -or !$field.Current.IsEnabled) { return }
$proc = Get-Process -Id $field.Current.ProcessId
$browser = $proc.ProcessName -in @('chrome','msedge','firefox')
$edit = $proc.ProcessName -in @('notepad','WINWORD','WordPad')
if (!$browser -and !$edit) { return }
if ($r.scope -eq 'editor' -and !$edit) { return }
if ($r.scope -eq 'browser' -and !$browser) { return }
if ($r.format -and $proc.ProcessName -eq 'notepad') { return }
if ([Windows.Forms.Control]::ModifierKeys -ne 0 -or [Windows.Forms.Control]::MouseButtons -ne 0) { return }
if (!$proc.MainWindowHandle -or [LensKeys]::GetForegroundWindow() -ne $proc.MainWindowHandle) { return }
if (![Windows.Automation.Automation]::Compare([Windows.Automation.AutomationElement]::FocusedElement,$field)) { return }
[Windows.Forms.SendKeys]::SendWait($r.keys)
'sent'
}
`;

export const windowsKeys = windowsKeyHost + '\nSend-LensShortcut ([Console]::In.ReadToEnd() | ConvertFrom-Json)';
const windowsArrows = windowsKeyHost + String.raw`
while ($null -ne ($key = [Console]::ReadLine())) {
  if ($key -cnotin @('{UP}','{DOWN}','{LEFT}','{RIGHT}')) { break }
  $result = Send-LensShortcut @{scope='browser';keys=$key}
  if ($result -ne 'sent') { $result = 'denied' }
  [Console]::Out.WriteLine($result)
}
`;

// Keep the Windows UI Automation assemblies warm for a short burst of arrows.
// Never queue input. A timeout or interruption invalidates the whole pipe.
function startArrows() {
  const child = spawn("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    ["-NoProfile","-NonInteractive","-EncodedCommand",Buffer.from(windowsArrows,"utf16le").toString("base64")],
    {windowsHide:true,stdio:["pipe","pipe","ignore"]});
  const lines = createInterface({input:child.stdout});
  let timer: NodeJS.Timeout;
  let pending: ((ok:boolean)=>void) | undefined;
  function stop() {
    if (arrows !== send) return;
    arrows = undefined;
    clearTimeout(timer);
    lines.close();
    child.kill();
    pending?.(false);
  }
  child.on("error",stop).on("exit",stop);
  child.stdin.on("error",stop);
  child.stdout.on("error",stop);
  lines.on("line",line=>{
    if (!pending || line !== "sent") return stop();
    clearTimeout(timer);
    timer = setTimeout(stop,6000);
    pending(true);
  });
  function send(key:string,signal:AbortSignal):ReturnType<DiveControl> {
    if (pending || signal.aborted) return Promise.resolve("denied");
    clearTimeout(timer);
    return new Promise(resolve=>{
      pending = ok=>{
        pending = undefined;
        signal.removeEventListener("abort",stop);
        resolve(ok && !signal.aborted ? "sent" : "denied");
      };
      signal.addEventListener("abort",stop,{once:true});
      timer = setTimeout(stop,5000);
      child.stdin.write(key+"\n");
    });
  }
  return send;
}
let arrows: ReturnType<typeof startArrows> | undefined;

export const macKeys = String.raw`
ObjC.import("AppKit");
ObjC.import("ApplicationServices");
ObjC.import("CoreGraphics");
function run() {
  const req = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(
    $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile,$.NSUTF8StringEncoding)));
  const front = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  if (!front || !$.AXIsProcessTrusted() || (Number($.NSEvent.modifierFlags)&0x1e0000)) return "denied";
  const id = ObjC.unwrap(front.bundleIdentifier);
  const browser = ["com.apple.Safari","com.google.Chrome","com.microsoft.edgemac","org.mozilla.firefox"].indexOf(id)>=0;
  const editor = ["com.apple.TextEdit","com.apple.iWork.Pages","com.microsoft.Word"].indexOf(id)>=0;
  if ((!browser && !editor) || (req.scope==="editor" && !editor) || (req.scope==="browser" && !browser)) return "denied";
  const app = $.AXUIElementCreateApplication(front.processIdentifier), field = Ref(), sub = Ref();
  if ($.AXUIElementCopyAttributeValue(app,$("AXFocusedUIElement"),field)!==0) return "denied";
  if ($.AXUIElementCopyAttributeValue(ObjC.castRefToObject(field[0]),$("AXSubrole"),sub)===0 &&
      ObjC.unwrap(ObjC.castRefToObject(sub[0]))==="AXSecureTextField") return "denied";
  const pid = front.processIdentifier;
  const current = Ref();
  if ($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier !== pid ||
      $.AXUIElementCopyAttributeValue(app,$("AXFocusedUIElement"),current)!==0 ||
      !$.CFEqual(ObjC.castRefToObject(field[0]),ObjC.castRefToObject(current[0])) || Number($.NSEvent.pressedMouseButtons) ||
      (Number($.NSEvent.modifierFlags)&0x1e0000)) return "interrupted";
  [true,false].forEach(function(down){
    const event = $.CGEventCreateKeyboardEvent(null,req.code,down);
    $.CGEventSetFlags(event,req.flags);
    $.CGEventPostToPid(pid,event);
  });
  return "sent";
}
`;

export async function runShortcut(command:string,signal:AbortSignal):ReturnType<DiveControl> {
  if (!Object.hasOwn(bindings,command) || signal.aborted || !["win32","darwin"].includes(process.platform)) return "denied";
  const [keys,code] = bindings[command as keyof typeof bindings];
  if (process.platform === "win32" && command.startsWith("arrow_")) return (arrows ??= startArrows())(keys,signal);
  const format = ["bold","italic","underline"].includes(command);
  const scope = format || command==="select_all" ? "editor" : command==="find" ? "both" : "browser";
  const flags = command.startsWith("arrow_") ? 0 : command==="next_tab" ? 0x40000 : command==="previous_tab" ? 0x60000 : 0x100000;
  const mac = process.platform==="darwin";
  const proc = promisify(execFile)(mac?"/usr/bin/osascript":"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    mac ? ["-l","JavaScript","-e",macKeys] :
      ["-NoProfile","-NonInteractive","-EncodedCommand",Buffer.from(windowsKeys,"utf16le").toString("base64")],
    {signal,windowsHide:true,timeout:5000});
  proc.child.stdin?.on("error",()=>{}).end(JSON.stringify({scope,keys,code,flags,format}));
  const result = (await proc).stdout.trim();
  if (result === "interrupted") return "interrupted";
  return result==="sent" && !signal.aborted ? "sent" : "denied";
}
