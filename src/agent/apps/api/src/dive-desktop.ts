import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { DiveAction, DiveControl } from "@mycellios/adapters";

const run = promisify(execFile);
const labels = {
  browser: process.platform === "darwin" ? "Abrir Google Chrome" : "Abrir Microsoft Edge", calculator: "Abrir la calculadora", files: "Abrir el explorador de archivos",
  editor: "Abrir el editor de texto", scroll_up: "Desplazar hacia arriba", scroll_down: "Desplazar hacia abajo",
  move: "Mover el puntero", click: "Hacer un clic", search: "Buscar en Google",
};

// Native prompts belong to the signed-in desktop, never to the shared page.
// Only data goes through stdin. No model-supplied programs, paths, keys or script source.
export const macPrompt = String.raw`
ObjC.import("AppKit");
ObjC.import("ApplicationServices");
ObjC.import("CoreGraphics");
function run() {
  const req = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(
    $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile, $.NSUTF8StringEncoding)));
  const app = Application.currentApplication();
  app.includeStandardAdditions = true;
  const size = $.CGDisplayBounds($.CGMainDisplayID()).size;
  const point = $.CGPointMake(Math.round((size.width-1)*req.x/1000),Math.round((size.height-1)*req.y/1000));
  function mouse(type) { $.CGEventPost(0,$.CGEventCreateMouseEvent(null,type,point,0)); }
  if (req.pointer && (Number($.NSScreen.screens.count) !== 1 || !$.AXIsProcessTrusted())) return "failed";
  const click = req.action === "click";
  // Resolve a named, invokable control twice. Never synthesize a raw click.
  function attribute(element, key) {
    const value = Ref();
    return $.AXUIElementCopyAttributeValue(element, $(key), value) === 0 ? value[0] : null;
  }
  function target() {
    const hit = Ref();
    if ($.AXUIElementCopyElementAtPosition($.AXUIElementCreateSystemWide(),point.x,point.y,hit) !== 0) return null;
    const element = hit[0];
    const role = ObjC.unwrap(attribute(element,"AXRole"));
    if (role !== "AXButton" && role !== "AXLink") return null;
    const window = attribute(element,"AXWindow");
    const title = attribute(element,"AXTitle") || attribute(element,"AXDescription");
    if (!window || !title || !ObjC.unwrap(attribute(element,"AXEnabled"))) return null;
    return {element,window,role,name:ObjC.unwrap(title)};
  }
  const before = click ? target() : null;
  if (click && (!before || typeof before.name !== "string" || !before.name.trim() ||
      before.name.length > 100 || /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(before.name))) return "failed";
  if (click) req.label += "\nElemento: «" + before.name + "»";
  const result = app.displayDialog(req.label, {withTitle:"Mycellios Dive · Una acción", buttons:["Cancelar","Permitir"],
    defaultButton:"Cancelar", cancelButton:"Cancelar", givingUpAfter:22});
  if (result.gaveUp || result.buttonReturned !== "Permitir") return "denied";
  if (req.pointer) {
    delay(0.25);
    if (Number($.NSScreen.screens.count) !== 1) return "failed";
    if (req.action === "move") mouse(5);
    else if (click) {
      const after = target();
      if (!after || !$.CFEqual(before.element,after.element) || !$.CFEqual(before.window,after.window) ||
          before.role !== after.role || before.name !== after.name) return "failed";
      if ($.AXUIElementPerformAction(before.element,$("AXPress")) !== 0) return "failed";
    }
    else $.CGEventPost(0,$.CGEventCreateScrollWheelEvent(null,1,1,req.action==="scroll_up" ? 5 : -5));
  }
  return "approved";
}
`;

export const windowsPrompt = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8
$r = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -AssemblyName System.Windows.Forms
if ($r.pointer) {
  Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class DiveMouse {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] public static extern void mouse_event(int flags,int x,int y,int amount,int extra);
}
'@
  [void][DiveMouse]::SetProcessDPIAware()
  if ([Windows.Forms.Screen]::AllScreens.Count -ne 1) { return 'failed' }
  $bounds = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  function Point-Dive { if(![DiveMouse]::SetCursorPos(($bounds.Width-1)*$r.x/1000,($bounds.Height-1)*$r.y/1000)){throw 'cursor'} }
  if ($r.action -eq 'click') {
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
    $point = [Windows.Point]::new([math]::Round(($bounds.Width-1)*$r.x/1000),[math]::Round(($bounds.Height-1)*$r.y/1000))
    function Get-DiveTarget {
      $element = [Windows.Automation.AutomationElement]::FromPoint($point)
      $info = $element.Current
      if (!$info.IsEnabled -or $info.IsOffscreen -or $info.IsPassword -or
          $info.ControlType.ProgrammaticName -notin @('ControlType.Button','ControlType.Hyperlink') -or
          [string]::IsNullOrWhiteSpace($info.Name) -or $info.Name.Length -gt 100 -or
          $info.Name -match '[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]') { throw 'Invalid target' }
      return @{ Element=$element; Name=$info.Name; Bounds=$info.BoundingRectangle; Pid=$info.ProcessId;
        Kind=$info.ControlType.ProgrammaticName; Id=($element.GetRuntimeId() -join ',') }
    }
    $before = Get-DiveTarget
    $r.label += [Environment]::NewLine + 'Elemento: ' + $before.Name
  }
}
$answer = [Windows.Forms.MessageBox]::Show($r.label,'Mycellios Dive', 'YesNo','Question','Button2','DefaultDesktopOnly')
if ($answer -ne 'Yes') { return 'denied' }
if ($r.pointer) {
  Start-Sleep -Milliseconds 250
  if ([Windows.Forms.Screen]::AllScreens.Count -ne 1) { return 'failed' }
  switch ($r.action) {
    move { Point-Dive }
    click {
      $after = Get-DiveTarget
      if (!$before.Id -or $before.Id -cne $after.Id -or $before.Pid -ne $after.Pid -or
          $before.Kind -cne $after.Kind -or $before.Bounds -ne $after.Bounds -or $before.Name -cne $after.Name -or
          ![Windows.Automation.Automation]::Compare($before.Element,$after.Element)) { return 'failed' }
      $before.Element.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    }
    scroll_up { [DiveMouse]::mouse_event(2048,0,0,480,0) }
    scroll_down { [DiveMouse]::mouse_event(2048,0,0,-480,0) }
  }
}
'approved'
`;

export function describeAction(request: DiveAction) {
  const { action } = request;
  const target = "x" in request ? " (" + request.x/10 + "% horizontal, " + request.y/10 + "% vertical)" : "";
  const label = labels[action] + target + ("query" in request ? " «" + request.query + "»" : "") +
    (action === "click" ? "\nRevisa el elemento. Cancela si la pantalla ha cambiado." : "");
  return { action, label, pointer: !!target || action.startsWith("scroll_"),
    x: "x" in request ? request.x : 0, y: "y" in request ? request.y : 0 };
}

export const controlDesktop: DiveControl = async (request, signal) => {
  if (signal.aborted || !["darwin","win32"].includes(process.platform)) return "denied";
  const mac = process.platform === "darwin";
  const details = describeAction(request);
  try {
    const prompt = mac
      ? run("/usr/bin/osascript", ["-l","JavaScript","-e",macPrompt], { signal, timeout: 25_000 })
      : run("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        ["-NoProfile","-NonInteractive","-EncodedCommand",Buffer.from(windowsPrompt,"utf16le").toString("base64")],
        { signal, timeout: 25_000, windowsHide: true });
    prompt.child.stdin?.on("error", () => {}).end(JSON.stringify(details));
    const answer = (await prompt).stdout.trim();
    if (answer === "failed") return "failed";
    if (signal.aborted || answer !== "approved") return "denied";
    if (details.pointer) return "sent";
    const url = "query" in request ? "https://www.google.com/search?q=" + encodeURIComponent(request.query) : undefined;
    const options = { signal, timeout: 6000, windowsHide: true };
    if (mac) {
      const ids = { browser:"com.google.Chrome", calculator:"com.apple.calculator", editor:"com.apple.TextEdit", files:"com.apple.finder" };
      const id = ids[request.action as keyof typeof ids];
      if (!id && !url) return "denied";
      await run("/usr/bin/open", url ? [url] : ["-b", id], options);
    } else {
      const program = request.action === "calculator" ? "System32\\calc.exe" :
        request.action === "editor" ? "System32\\notepad.exe" : "explorer.exe";
      const path = request.action === "browser"
        ? "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
        : "C:\\Windows\\" + program;
      const child = execFile(path, url ? [url] : []);
      await new Promise<void>((resolve, reject) => {
        child.once("error", reject);
        child.once("spawn", () => resolve());
      });
    }
    return "sent";
  } catch (error) {
    return signal.aborted || /-128|User canceled/.test(String(error)) ? "denied" : "failed";
  }
};
