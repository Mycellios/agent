import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { DiveObserve, DiveTarget } from "@mycellios/adapters";
import { navigation } from "./dive-desktop.js";

const run = promisify(execFile);

// Inspect only the foreground window. Filter in the child before serialization:
// no arbitrary page text, titles, input values, or screenshots in tool output.
export const macObserve = String.raw`
ObjC.import("AppKit");
ObjC.import("ApplicationServices");
function run() {
  const names = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(
    $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile, $.NSUTF8StringEncoding)));
  if (Number($.NSScreen.screens.count) !== 1 || !$.AXIsProcessTrusted()) return "[]";
  const size = $.CGDisplayBounds($.CGMainDisplayID()).size;
  function attr(element,key) {
    const value = Ref();
    return $.AXUIElementCopyAttributeValue(element,$(key),value) === 0 ? ObjC.castRefToObject(value[0]) : null;
  }
  const app = $.AXUIElementCreateApplication($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier);
  const queue = [attr(app,"AXFocusedWindow")], controls = [];
  for (let i=0; i<queue.length && i<350 && controls.length<20; i++) {
    const el = queue[i];
    if (!el) continue;
    const role = ObjC.unwrap(attr(el,"AXRole"));
    if (role === "AXButton" || role === "AXLink") {
      const label = ObjC.unwrap(attr(el,"AXTitle") || attr(el,"AXDescription"));
      if (typeof label !== "string" || !ObjC.unwrap(attr(el,"AXEnabled"))) continue;
      const name = label.trim().toLowerCase();
      if (names.indexOf(name)<0) continue;
      const pos = attr(el,"AXPosition"), box = attr(el,"AXSize");
      // AXValueGetValue writes two 64-bit CGFloat values through a void pointer.
      const origin = $.NSMutableData.dataWithLength(16), extent = $.NSMutableData.dataWithLength(16);
      if (!pos || !box || !$.AXValueGetValue(pos,1,origin.mutableBytes) || !$.AXValueGetValue(box,2,extent.mutableBytes)) continue;
      const p = $.NSValue.valueWithBytesObjCType(origin.bytes,"{CGPoint=dd}").pointValue;
      const b = $.NSValue.valueWithBytesObjCType(extent.bytes,"{CGSize=dd}").sizeValue;
      const x = p.x+b.width/2, y = p.y+b.height/2;
      if (![x,y].every(Number.isFinite)) continue;
      const hit = Ref();
      if ($.AXUIElementCopyElementAtPosition($.AXUIElementCreateSystemWide(),x,y,hit) !== 0 || !$.CFEqual(ObjC.castRefToObject(hit[0]),el)) continue;
      controls.push({name,x:Math.round(x*1000/(size.width-1)),y:Math.round(y*1000/(size.height-1))});
    } else {
      const children = attr(el,"AXChildren");
      if (children) for(let j=0;j<Number(children.count) && queue.length<350;j++) queue.push(children.objectAtIndex(j));
    }
  }
  return JSON.stringify(controls);
}
`;

export const windowsObserve = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.Encoding]::UTF8
$names = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase,System.Windows.Forms
Add-Type -Name LensWindow -Namespace Local -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
'@
[void][Local.LensWindow]::SetProcessDPIAware()
if ([Windows.Forms.Screen]::AllScreens.Count -ne 1) { return '[]' }
$bounds = [Windows.Forms.Screen]::PrimaryScreen.Bounds
$root = [Windows.Automation.AutomationElement]::FromHandle([Local.LensWindow]::GetForegroundWindow())
$prop = [Windows.Automation.AutomationElement]::ControlTypeProperty
$filter = [Windows.Automation.OrCondition]::new(
  [Windows.Automation.PropertyCondition]::new($prop,[Windows.Automation.ControlType]::Button),
  [Windows.Automation.PropertyCondition]::new($prop,[Windows.Automation.ControlType]::Hyperlink))
$items = $root.FindAll([Windows.Automation.TreeScope]::Descendants,$filter)
$controls = @()
for ($i=0; $i -lt [math]::Min($items.Count,350) -and $controls.Count -lt 20; $i++) {
  $item = $items[$i]
  $info = $item.Current
  if (!$info.IsEnabled -or $info.IsOffscreen -or $info.IsPassword -or !$info.Name) { continue }
  $name = $info.Name.Trim().ToLowerInvariant()
  if ($name -cnotin $names) { continue }
  $rect = $info.BoundingRectangle
  if ($rect.IsEmpty) { continue }
  $point = [Windows.Point]::new(($rect.X+$rect.Width/2),($rect.Y+$rect.Height/2))
  if (![Windows.Automation.Automation]::Compare($item,[Windows.Automation.AutomationElement]::FromPoint($point))) { continue }
  $controls += @{name=$name;x=[math]::Round($point.X*1000/($bounds.Width-1));y=[math]::Round($point.Y*1000/($bounds.Height-1))}
}
ConvertTo-Json -Compress -InputObject $controls
`;

export function parseTargets(raw: string): DiveTarget[] {
  const items = JSON.parse(raw.replace(/^\uFEFF/, ""));
  if (!Array.isArray(items)) return [];
  const valid = (n: number) => Number.isInteger(n) && n >= 0 && n <= 1000;
  return items.filter(item => item && navigation.includes(item.name) && valid(item.x) && valid(item.y))
    .slice(0, 20).map(({ name, x, y }) => ({ name, x, y }));
}

export const observeDesktop: DiveObserve = async signal => {
  if (signal.aborted || !["darwin","win32"].includes(process.platform)) return [];
  const options = { signal, timeout: 3000, windowsHide: true, maxBuffer: 16384 };
  try {
    const child = process.platform === "darwin"
      ? run("/usr/bin/osascript", ["-l","JavaScript","-e",macObserve], options)
      : run("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        ["-NoProfile","-NonInteractive","-EncodedCommand",Buffer.from(windowsObserve,"utf16le").toString("base64")], options);
    child.child.stdin?.on("error", () => {}).end(JSON.stringify(navigation));
    return parseTargets((await child).stdout);
  } catch { return []; }
};
