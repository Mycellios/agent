import { macNamedControl } from "./lens-named-control.js";
import { runShortcut } from "./dive-keys.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { DiveAction, DiveControl } from "@mycellios/adapters";

const run = promisify(execFile);
// Limit automatic activation to navigation controls. The model cannot supply
// its own labels or extend this list via text in a screenshot.
export const navigation = [
  "back", "atrás", "volver", "forward", "adelante", "home", "inicio", "reload", "recargar",
  "refresh", "actualizar página", "new tab", "nueva pestaña", "search", "buscar",
  "settings", "ajustes", "configuración", "preferences", "preferencias", "help", "ayuda",
  "menu", "menú", "zoom in", "zoom out", "acercar", "alejar", "previous", "anterior",
  "bookmarks", "marcadores", "favorites", "favoritos", "history", "historial", "downloads", "descargas",
  "view", "ver", "more options", "más opciones", "sidebar", "barra lateral", "show sidebar", "mostrar barra lateral",
  "documents", "documentos", "images", "imágenes", "videos", "vídeos", "news", "noticias", "maps", "mapas",
  "calendar", "calendario", "inbox", "recibidos", "drafts", "borradores", "appearance", "apariencia",
  "next page", "página siguiente", "previous page", "página anterior",
];

// Send only fixed geometry and easing samples, never executable model input.
// Both overlays use a top-left hotspot and finish before native hit testing.
export function lensCursor(scroll: boolean, click: boolean) {
  const travel = scroll ? 0 : 18;
  return {
    arrow: [[0,0],[5,23],[10,17],[15,25],[19,23],[14,15],[23,14]],
    frames: Array.from({ length: travel + 13 }, (_, i) => {
      const t = travel ? Math.min(1, i / travel) : 1;
      const pulse = Math.max(0, i - travel) / 12;
      return {
        progress: t * t * t * (10 - 15 * t + 6 * t * t),
        radius: i < travel || (!click && !scroll) ? 0 : 4 + 21 * pulse * (2 - pulse),
        scale: click ? 1 - 0.22 * Math.sin(Math.PI * pulse) : 1,
        weight: 3 - 2 * pulse,
      };
    }),
  };
}

// Only the opted-in local preview may start these native overlays.
// Only data goes through stdin. No model-supplied programs, paths, keys or script source.
export const macPrompt = String.raw`
ObjC.import("AppKit");
ObjC.import("ApplicationServices");
ObjC.import("CoreGraphics");
function run() {
  const req = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(
    $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile, $.NSUTF8StringEncoding)));
  let origin = $.NSEvent.mouseLocation;
  function interrupted() {
    const now = $.NSEvent.mouseLocation;
    return Math.abs(now.x-origin.x)>3 || Math.abs(now.y-origin.y)>3 ||
      $.CGEventSourceKeyState(1,53) || Number($.NSEvent.pressedMouseButtons) !== 0;
  }
  const size = $.CGDisplayBounds($.CGMainDisplayID()).size;
  let point = $.CGPointMake(Math.round((size.width-1)*req.x/1000),Math.round((size.height-1)*req.y/1000));
  function mouse(type) { $.CGEventPost(0,$.CGEventCreateMouseEvent(null,type,point,0)); }
  if (req.pointer && (Number($.NSScreen.screens.count) !== 1 || !$.AXIsProcessTrusted())) return "failed";
  function showCursor() {
    // osascript has no AppKit event loop to present the animation between delays.
    ObjC.import("QuartzCore");
    $.NSApplication.sharedApplication;
    const start = origin;
    const scroll = req.action.indexOf("scroll_") === 0;
    const end = scroll ? start : $.NSMakePoint(point.x, size.height - point.y);
    const flipX = end.x > size.width - 30 ? -1 : 1;
    const flipY = end.y < 30 ? 1 : -1;
    const panel = $.NSPanel.alloc.initWithContentRectStyleMaskBackingDefer(
      $.NSMakeRect(0,0,64,64), $.NSWindowStyleMaskNonactivatingPanel, $.NSBackingStoreBuffered, false);
    panel.releasedWhenClosed = false;
    try {
      panel.opaque = false;
      panel.backgroundColor = $.NSColor.clearColor;
      panel.hasShadow = false;
      panel.ignoresMouseEvents = true;
      panel.level = $.NSStatusWindowLevel;
      panel.collectionBehavior = $.NSWindowCollectionBehaviorCanJoinAllSpaces | $.NSWindowCollectionBehaviorFullScreenAuxiliary;
      const view = $.NSImageView.alloc.initWithFrame($.NSMakeRect(0,0,64,64));
      panel.contentView = view;
      const mint = $.NSColor.colorWithSRGBRedGreenBlueAlpha(0.18,0.86,0.64,1);
      function draw(f) {
        const radius = f.radius;
        const arrow = $.NSBezierPath.bezierPath;
        req.cursor.arrow.forEach(function(p,i) {
          const v = $.NSMakePoint(32 + flipX*p[0]*f.scale,32 + flipY*p[1]*f.scale);
          if (!i) arrow.moveToPoint(v); else arrow.lineToPoint(v);
        });
        arrow.closePath;
        arrow.lineJoinStyle = 1;
        const image = $.NSImage.alloc.initWithSize($.NSMakeSize(64,64));
        image.lockFocus;
        try {
          if (radius) {
            const ring = $.NSBezierPath.bezierPathWithOvalInRect($.NSMakeRect(32-radius,32-radius,2*radius,2*radius));
            mint.setStroke;
            ring.lineWidth = f.weight;
            ring.stroke;
          }
          $.NSColor.whiteColor.setStroke;
          arrow.lineWidth = 5;
          arrow.stroke;
          $.NSColor.blackColor.setStroke;
          arrow.lineWidth = 3;
          arrow.stroke;
          mint.setFill;
          arrow.fill;
        } finally { image.unlockFocus; }
        view.image = image;
      }
      const frames = req.cursor.frames;
      const reduced = $.NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion;
      for (let i = reduced ? frames.length-1 : 0; i < frames.length; i++) {
        const f = frames[i];
        if (interrupted()) return false;
        if (!i || reduced || f.radius) draw(f);
        panel.setFrameOrigin($.NSMakePoint(start.x+(end.x-start.x)*f.progress-32,start.y+(end.y-start.y)*f.progress-32));
        if (!i || reduced) panel.orderFrontRegardless;
        panel.display; $.CATransaction.flush;
        delay(reduced ? 0.15 : req.interval/1000);
        if (req.action === "point" && i === frames.length-1) {
          if (req.note) {
            const label = $.NSTextField.labelWithString($("Lens · " + req.note));
            label.drawsBackground = true;
            label.backgroundColor = $.NSColor.blackColor;
            label.textColor = $.NSColor.whiteColor;
            label.sizeToFit;
            const w = Math.max(64,Number(label.frame.size.width)+10);
            const container = $.NSView.alloc.initWithFrame($.NSMakeRect(0,0,w,96));
            panel.contentView = container;
            container.addSubview(view);
            panel.setFrameDisplay($.NSMakeRect(Math.max(0,Math.min(end.x-32,size.width-w)),end.y > 75 ? end.y-64 : end.y-32,w,96),false);
            view.setFrame($.NSMakeRect(Math.min(end.x-32,size.width-w)<0 ? end.x-32 : Math.max(0,end.x-32-(size.width-w)),end.y>75 ? 32 : 0,64,64));
            label.setFrame($.NSMakeRect(0,end.y>75 ? 0 : 66,w,24));
            container.addSubview(label);
            panel.display; $.CATransaction.flush;
          }
          if (req.pin) {
            $.NSFileHandle.fileHandleWithStandardOutput.writeData($("pinned").dataUsingEncoding($.NSUTF8StringEncoding));
            while (!$.CGEventSourceKeyState(1,53)) delay(0.1);
            return true;
          }
          for (let hold=0; hold<(req.note ? 70 : 30); hold++) { if (interrupted()) return false; delay(0.05); }
        }
      }
      return !interrupted();
    } finally { panel.orderOut(null); panel.close; }
  }
  const click = req.action === "click";
  // Resolve a named, invokable control twice. Never synthesize a raw click.
  function attribute(element, key) {
    const value = Ref();
    return $.AXUIElementCopyAttributeValue(element, $(key), value) === 0 ? ObjC.castRefToObject(value[0]) : null;
  }
${macNamedControl}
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
  if (req.action === "drag_window") {
    const front = $.NSWorkspace.sharedWorkspace.frontmostApplication;
    if (!front || ["com.apple.TextEdit","com.apple.Safari","com.google.Chrome","com.apple.finder","com.microsoft.edgemac"].indexOf(ObjC.unwrap(front.bundleIdentifier)) < 0) return "denied";
    const app = $.AXUIElementCreateApplication(front.processIdentifier);
    const win = attribute(app,"AXFocusedWindow");
    if (!win || ObjC.unwrap(attribute(win,"AXSubrole")) !== "AXStandardWindow") return "denied";
    const bounds = Ref($.CGSizeMake(0,0));
    if (!$.AXValueGetValue(attribute(win,"AXSize"),2,bounds)) return "failed";
    const dest = Ref($.CGPointMake(Math.max(0,Math.min(point.x,size.width-bounds[0].width)),
      Math.max(26,Math.min(point.y,size.height-bounds[0].height))));
    if (!showCursor() || interrupted() || front.processIdentifier !== $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier ||
        !$.CFEqual(win,attribute(app,"AXFocusedWindow"))) return "interrupted";
    return $.AXUIElementSetAttributeValue(win,$("AXPosition"),$.AXValueCreate(1,dest)) === 0 ? "approved" : "failed";
  }
  if (req.action === "type" || req.action === "select" || req.action === "copy") {
    const sys = $.AXUIElementCreateSystemWide();
    const field = attribute(sys,"AXFocusedUIElement");
    const app = $.NSWorkspace.sharedWorkspace.frontmostApplication;
    if (!field || !app || !ObjC.unwrap(attribute(field,"AXEnabled"))) return "denied";
    const id = ObjC.unwrap(app.bundleIdentifier);
    const role = ObjC.unwrap(attribute(field,"AXRole"));
    const subrole = attribute(field,"AXSubrole");
    const sub = subrole ? ObjC.unwrap(subrole) : "";
    const editor = id === "com.apple.TextEdit" && role === "AXTextArea";
    const search = ["com.apple.Safari","com.google.Chrome","com.microsoft.edgemac","com.apple.finder"].indexOf(id)>=0 &&
      role === "AXTextField" && sub === "AXSearchField";
    if ((!editor && !search) || sub === "AXSecureTextField") return "denied";
    const old = ObjC.unwrap(attribute(field,"AXValue"));
    if (typeof old !== "string" || old.length > 32000 || (search && (old || req.replace))) return "denied";
    if (req.action !== "type") {
      const start = old.indexOf(req.text);
      if (!editor || start < 0 || start !== old.lastIndexOf(req.text)) return "denied";
      if (interrupted() || !$.CFEqual(field,attribute(sys,"AXFocusedUIElement")) ||
          ObjC.unwrap(attribute(field,"AXValue")) !== old) return "interrupted";
      if (req.action === "copy") {
        const board = $.NSPasteboard.generalPasteboard;
        board.clearContents;
        return board.setStringForType($(req.text),$.NSPasteboardTypeString) ? "approved" : "failed";
      }
      const range = Ref($.CFRangeMake(start,req.text.length));
      return $.AXUIElementSetAttributeValue(field,$("AXSelectedTextRange"),$.AXValueCreate(4,range)) === 0 ? "approved" : "failed";
    }
    let next = old + req.text;
    if (req.replace) {
      const index = old.indexOf(req.replace);
      if (index < 0 || index !== old.lastIndexOf(req.replace)) return "denied";
      next = old.slice(0,index) + req.text + old.slice(index+req.replace.length);
    }
    const current = attribute(sys,"AXFocusedUIElement");
    if (!current || !$.CFEqual(field,current) || interrupted() || ObjC.unwrap(attribute(field,"AXValue")) !== old) return "interrupted";
    if ($.AXUIElementSetAttributeValue(field,$("AXValue"),$(next)) !== 0) return "failed";
    return ObjC.unwrap(attribute(field,"AXValue")) === next ? "approved" : "failed";
  }
  function openImage() {
    const workspace = $.NSWorkspace.sharedWorkspace;
    const front = workspace.frontmostApplication;
    if (!front || ObjC.unwrap(front.bundleIdentifier) !== "com.google.Chrome") return "denied";
    const app = $.AXUIElementCreateApplication(front.processIdentifier);
    const win = attribute(app,"AXFocusedWindow");
    const value = (e,k) => { const v = attribute(e,k); return v ? ObjC.unwrap(v) : null; };
    function focused() {
      const current = workspace.frontmostApplication;
      const w = attribute(app,"AXFocusedWindow");
      return current && current.processIdentifier === front.processIdentifier && w && $.CFEqual(win,w);
    }
    function hit(x,y) {
      const out = Ref();
      return $.AXUIElementCopyElementAtPosition($.AXUIElementCreateSystemWide(),x,y,out) === 0 ?
        ObjC.castRefToObject(out[0]) : null;
    }
    function imageAtPoint() {
      const image = hit(point.x,point.y);
      if (!image || value(image,"AXRole") !== "AXImage") return null;
      const w = attribute(image,"AXWindow");
      if (!w || !$.CFEqual(w,win)) return null;
      let parent = image;
      for (let i=0; i<24 && parent; i++) {
        if (value(parent,"AXRole")==="AXWebArea") return image;
        parent = attribute(parent,"AXParent");
      }
      return null;
    }
    const image = win && imageAtPoint();
    if (!image) return "denied";
    // Stay outside page content when locating the browser's own tab strip.
    const queue = [win];
    let group;
    for (let i=0;i<queue.length && i<240;i++) {
      const el=queue[i], role=value(el,"AXRole");
      if (role==="AXWebArea") continue;
      if (role==="AXTabGroup") { group=el; break; }
      const children=attribute(el,"AXChildren");
      if (children) for(let j=0;j<children.count && queue.length<240;j++) queue.push(children.objectAtIndex(j));
    }
    const tabs = group && attribute(group,"AXChildren");
    if (!tabs || !Number(tabs.count) || tabs.count>200) return "failed";
    if (!showCursor() || interrupted() || !focused()) return "interrupted";
    const again=imageAtPoint();
    if (!again || !$.CFEqual(image,again)) return "failed";
    // Chrome places its native context menu at the image centre, which
    // need not coincide with the model's point inside the image.
    function pair(key,type,encoding) {
      const v=attribute(image,key), data=$.NSMutableData.dataWithLength(16);
      return v && $.AXValueGetValue(v,type,data.mutableBytes) ?
        $.NSValue.valueWithBytesObjCType(data.bytes,encoding) : null;
    }
    const pos=pair("AXPosition",1,"{CGPoint=dd}"), box=pair("AXSize",2,"{CGSize=dd}");
    if (!pos || !box) return "failed";
    const x=pos.pointValue.x+box.sizeValue.width/2, y=pos.pointValue.y+box.sizeValue.height/2;
    const center=hit(x,y);
    if (!center || !$.CFEqual(center,image) || interrupted() || !focused()) return "failed";
    if ($.AXUIElementPerformAction(image,$("AXShowMenu"))!==0) return "failed";
    // Page-authored ARIA menus can copy browser labels. Require native
    // Chrome ownership and reject any menu inside a web content subtree.
    function nativeMenu(parent) {
      const pid=Ref();
      if ($.AXUIElementGetPid(parent,pid)!==0 || Number(pid[0])!==Number(front.processIdentifier)) return false;
      for(let i=0;i<24 && parent;i++) {
        const role=value(parent,"AXRole");
        if (role==="AXWebArea") return false;
        if (role==="AXApplication") {
          // Chrome exposes a separate AX application reference for its menu.
          const owner=Ref();
          return $.AXUIElementGetPid(parent,owner)===0 && Number(owner[0])===Number(front.processIdentifier);
        }
        parent=attribute(parent,"AXParent");
      }
      return false;
    }
    let menu;
    for (let i=0;i<10 && !menu;i++) {
      delay(.05);
      for (const dx of [20,-20]) for (const dy of [24,-24,60,-60]) {
        if (menu) break;
        const item=hit(x+dx,y+dy);
        if (!item || value(item,"AXRole")!=="AXMenuItem") continue;
        const parent=attribute(item,"AXParent");
        if (parent && value(parent,"AXRole")==="AXMenu" && nativeMenu(parent)) menu=parent;
      }
    }
    if (!menu) return "failed";
    let sent=false;
    try {
      const items=attribute(menu,"AXChildren");
      if (!items) return "failed";
      for(let i=0;i<items.count;i++) {
        const item=items.objectAtIndex(i);
        if (value(item,"AXRole")!=="AXMenuItem" || !value(item,"AXEnabled")) continue;
        if (!["Abrir imagen en una pestaña nueva","Abrir imagen en otra pestaña","Open Image in New Tab","Open image in new tab"].includes(value(item,"AXTitle"))) continue;
        if (!focused() || interrupted()) return "interrupted";
        sent=$.AXUIElementPerformAction(item,$("AXPress"))===0;
        break;
      }
    } finally { if (!sent) $.AXUIElementPerformAction(menu,$("AXCancel")); }
    if (!sent) return "failed";
    for(let i=0;i<15;i++) {
      delay(.06);
      if (!focused() || interrupted()) return "interrupted";
      const now=attribute(group,"AXChildren");
      if (!now || now.count===tabs.count) continue;
      if (Number(now.count)!==Number(tabs.count)+1) return "failed";
      let index=0, added;
      for (let j=0;j<now.count;j++) {
        const tab=now.objectAtIndex(j);
        if (index<tabs.count && $.CFEqual(tab,tabs.objectAtIndex(index))) index++;
        else if (added) return "failed";
        else added=tab;
      }
      if (!added || value(added,"AXRole")!=="AXRadioButton") return "failed";
      if (interrupted() || !focused()) return "interrupted";
      if (!value(added,"AXSelected") && $.AXUIElementPerformAction(added,$("AXPress"))!==0) return "failed";
      delay(.1);
      return value(added,"AXSelected") ? "approved" : "failed";
    }
    return "failed";
  }
  if (req.action === "open_image") return openImage();
  const before = click ? target() : null;
  if (click && (!before || typeof before.name !== "string" || !before.name.trim() ||
      before.name.length > 100 || /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(before.name))) return "failed";
  if (click && req.expectedName && before.name.trim().toLowerCase() !== req.expectedName) return "denied";
  if (click && req.navigation.indexOf(before.name.trim().toLowerCase()) < 0) return "denied";
  if (req.pointer) {
    if (!showCursor()) return "interrupted";
    const current = $.CGDisplayBounds($.CGMainDisplayID()).size;
    if (Number($.NSScreen.screens.count) !== 1 || current.width !== size.width || current.height !== size.height) return "failed";
    if (req.action === "point") return "approved";
    if (req.action === "move") mouse(5);
    else if (click) {
      const after = target();
      if (!after || !$.CFEqual(before.element,after.element) || !$.CFEqual(before.window,after.window) ||
          before.role !== after.role || before.name !== after.name) return "failed";
      if (interrupted()) return "interrupted";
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
  Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Windows.Forms;
using System.Runtime.InteropServices;
public sealed class LensPointer : Form {
  public Point[] Arrow;
  public float Radius, Weight, Factor;
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override CreateParams CreateParams {
    get {
      var p = base.CreateParams;
      p.ExStyle |= 0x08000000 | 0x80 | 0x20 | 0x80000; // no activation, tool, transparent, layered
      return p;
    }
  }
  public LensPointer() {
    AutoScaleMode = AutoScaleMode.None;
    FormBorderStyle = FormBorderStyle.None;
    ShowInTaskbar = false;
    TopMost = true;
    StartPosition = FormStartPosition.Manual;
    ClientSize = new Size(64,64);
    BackColor = TransparencyKey = Color.Magenta;
    DoubleBuffered = true;
  }
  protected override void OnPaint(PaintEventArgs e) {
    var g = e.Graphics;
    var mint = Color.FromArgb(46,219,163);
    using (var ring = new Pen(mint,Weight))
    using (var edge = new Pen(Color.White,5))
    using (var ink = new Pen(Color.Black,3))
    using (var fill = new SolidBrush(mint)) {
      if (Radius > 0) g.DrawEllipse(ring,32-Radius,32-Radius,2*Radius,2*Radius);
      edge.LineJoin = ink.LineJoin = System.Drawing.Drawing2D.LineJoin.Round;
      g.TranslateTransform(32,32);
      g.ScaleTransform(Factor,Factor);
      g.TranslateTransform(-32,-32);
      g.DrawPolygon(edge,Arrow);
      g.DrawPolygon(ink,Arrow);
      g.FillPolygon(fill,Arrow);
    }
  }
}
public static class DiveMouse {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
  public static bool Interrupted(Point start) {
    var p = Cursor.Position;
    return Math.Abs(p.X-start.X)>3 || Math.Abs(p.Y-start.Y)>3 ||
      GetAsyncKeyState(27)<0 || Control.MouseButtons != MouseButtons.None;
  }
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
  [DllImport("user32.dll")] public static extern void mouse_event(int flags,int x,int y,int amount,int extra);
}
'@
  [void][DiveMouse]::SetProcessDPIAware()
  if ([Windows.Forms.Screen]::AllScreens.Count -ne 1) { return 'failed' }
  $bounds = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  function Point-Dive { if(![DiveMouse]::SetCursorPos(($bounds.Width-1)*$r.x/1000,($bounds.Height-1)*$r.y/1000)){throw 'cursor'} }
  $start = [Windows.Forms.Cursor]::Position
  if ($r.action -in @('select','copy','type')) {
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
    $field = [Windows.Automation.AutomationElement]::FocusedElement
    if (!$field) { return 'denied' }
    $info = $field.Current
    if ($info.IsPassword -or !$info.IsEnabled -or $info.IsOffscreen -or !$info.HasKeyboardFocus) { return 'denied' }
    $app = (Get-Process -Id $info.ProcessId).ProcessName
    $kind = $info.ControlType.ProgrammaticName
    $editor = $app -eq 'notepad' -and $kind -in @('ControlType.Edit','ControlType.Document')
    $search = $app -in @('msedge','chrome','firefox','explorer') -and $kind -eq 'ControlType.Edit' -and
      $info.Name -in @('Search','Buscar','Search box','Cuadro de búsqueda','Buscar en Google','Google Search')
    if (!$editor -and !$search) { return 'denied' }
    if ($r.action -ne 'type') {
      if (!$editor) { return 'denied' }
      $doc = $field.GetCurrentPattern([Windows.Automation.TextPattern]::Pattern).DocumentRange
      $value = $doc.GetText(32001)
      $pos = $value.IndexOf($r.text,[StringComparison]::Ordinal)
      if ($value.Length -gt 32000 -or $pos -lt 0 -or $pos -ne $value.LastIndexOf($r.text,[StringComparison]::Ordinal)) { return 'denied' }
      $range = $doc.FindText($r.text,$false,$false)
      if (!$range -or [DiveMouse]::Interrupted($start) -or
        ![Windows.Automation.Automation]::Compare($field,[Windows.Automation.AutomationElement]::FocusedElement) -or
        $range.GetText(-1) -cne $r.text) { return 'interrupted' }
      if ($r.action -eq 'copy') { [Windows.Forms.Clipboard]::SetText($r.text) } else { $range.Select() }
      return 'approved'
    }
    if ($editor) { $r.text = $r.text.Replace([string][char]10,[Environment]::NewLine) }
    $pattern = $field.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern)
    if ($pattern.Current.IsReadOnly) { return 'denied' }
    $old = $pattern.Current.Value
    if ($null -eq $old -or $old.Length -gt 32000 -or ($search -and ($old -or $r.replace))) { return 'denied' }
    $next = $old + $r.text
    if ($r.replace) {
      $index = $old.IndexOf($r.replace,[StringComparison]::Ordinal)
      if ($index -lt 0 -or $index -ne $old.LastIndexOf($r.replace,[StringComparison]::Ordinal)) { return 'denied' }
      $next = $old.Remove($index,$r.replace.Length).Insert($index,$r.text)
    }
    if ([DiveMouse]::Interrupted($start) -or !$field.Current.HasKeyboardFocus -or
        ![Windows.Automation.Automation]::Compare($field,[Windows.Automation.AutomationElement]::FocusedElement) -or
        $pattern.Current.Value -cne $old) { return 'interrupted' }
    $pattern.SetValue($next)
    if ($pattern.Current.Value -cne $next) { return 'failed' }
    return 'approved'
  }
  function Show-LensCursor {
    $x = [math]::Round(($bounds.Width-1)*$r.x/1000)
    $y = [math]::Round(($bounds.Height-1)*$r.y/1000)
    if ($r.action -like 'scroll_*') { $x = $start.X; $y = $start.Y }
    $sx = if ($x -gt $bounds.Width-30) { -1 } else { 1 }
    $sy = if ($y -gt $bounds.Height-30) { -1 } else { 1 }
    $overlay = [LensPointer]::new()
    try {
      $overlay.Arrow = [Drawing.Point[]]@($r.cursor.arrow | ForEach-Object {
        [Drawing.Point]::new((32+$sx*$_[0]),(32+$sy*$_[1]))
      })
      $motion = [Windows.Forms.SystemInformation]::IsMenuAnimationEnabled
      $frames = $r.cursor.frames
      if (!$motion) { $frames = @($frames[-1]) }
      foreach ($f in $frames) {
        $overlay.Location = [Drawing.Point]::new(($start.X+($x-$start.X)*$f.progress-32),($start.Y+($y-$start.Y)*$f.progress-32))
        if ([DiveMouse]::Interrupted($start)) { return 'interrupted' }
        $overlay.Radius = $f.radius
        $overlay.Weight = $f.weight
        $overlay.Factor = $f.scale
        if (!$overlay.Visible) { $overlay.Show() }
        $overlay.Refresh()
        if ($motion) { [Threading.Thread]::Sleep($r.interval) } else { [Threading.Thread]::Sleep(150) }
      }
      if ($r.action -eq 'point') {
        $ticks = 30
        if ($r.note) {
          $ticks = 70
          $label = [Windows.Forms.Label]::new()
          $label.Text = 'Lens - '+$r.note
          $label.BackColor = [Drawing.Color]::Black
          $label.ForeColor = [Drawing.Color]::White
          $label.AutoSize = $true
          $label.Padding = [Windows.Forms.Padding]::new(5)
          $label.Top = 64
          $overlay.Controls.Add($label)
          $overlay.ClientSize = [Drawing.Size]::new([math]::Max(64,$label.Width),94)
          $overlay.Refresh()
        }
        if ($r.pin) {
          [Console]::Out.Write('pinned')
          [Console]::Out.Flush()
          while ([DiveMouse]::GetAsyncKeyState(27) -ge 0) {
            [Windows.Forms.Application]::DoEvents()
            [Threading.Thread]::Sleep(100)
          }
          return
        }
        for ($hold=0; $hold -lt $ticks; $hold++) {
          if ([DiveMouse]::Interrupted($start)) { return 'interrupted' }
          [Threading.Thread]::Sleep(50)
        }
      }
    } finally { $overlay.Dispose() }
  }
  if ($r.action -eq 'drag_window') {
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
    $focus = [Windows.Automation.AutomationElement]::FocusedElement
    $proc = Get-Process -Id $focus.Current.ProcessId
    if ($proc.ProcessName -notin @('notepad','chrome','msedge','firefox','explorer') -or !$proc.MainWindowHandle) { return 'denied' }
    $win = [Windows.Automation.AutomationElement]::FromHandle($proc.MainWindowHandle)
    $rect = $win.Current.BoundingRectangle
    $move = $win.GetCurrentPattern([Windows.Automation.TransformPattern]::Pattern)
    if (!$move.Current.CanMove -or [DiveMouse]::GetForegroundWindow() -ne $proc.MainWindowHandle) { return 'denied' }
    if ((Show-LensCursor) -or [DiveMouse]::Interrupted($start) -or
        [DiveMouse]::GetForegroundWindow() -ne $proc.MainWindowHandle) { return 'interrupted' }
    $move.Move([math]::Max(0.0,[math]::Min($bounds.Width-$rect.Width,$bounds.Width*$r.x/1000.0)),
      [math]::Max(0.0,[math]::Min($bounds.Height-$rect.Height,$bounds.Height*$r.y/1000.0)))
    return 'approved'
  }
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
    if ($r.expectedName -and $before.Name.Trim().ToLowerInvariant() -cne $r.expectedName) { return 'denied' }
    if ($before.Name.Trim().ToLowerInvariant() -cnotin $r.navigation) { return 'denied' }
  }
  if ([Windows.Forms.Screen]::AllScreens.Count -ne 1) { return 'failed' }
  $result = Show-LensCursor
  if ($result -eq 'interrupted' -or [DiveMouse]::Interrupted($start)) { return 'interrupted' }
  if ([Windows.Forms.Screen]::AllScreens.Count -ne 1 -or [Windows.Forms.Screen]::PrimaryScreen.Bounds -ne $bounds) { return 'failed' }
  switch ($r.action) {
    point { return 'approved' }
    move { Point-Dive }
    click {
      $after = Get-DiveTarget
      if (!$before.Id -or $before.Id -cne $after.Id -or $before.Pid -ne $after.Pid -or
          $before.Kind -cne $after.Kind -or $before.Bounds -ne $after.Bounds -or $before.Name -cne $after.Name -or
          ![Windows.Automation.Automation]::Compare($before.Element,$after.Element)) { return 'failed' }
      $pattern = $before.Element.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern)
      if ([DiveMouse]::Interrupted($start)) { return 'interrupted' }
      $pattern.Invoke()
    }
    scroll_up { [DiveMouse]::mouse_event(2048,0,0,480,0) }
    scroll_down { [DiveMouse]::mouse_event(2048,0,0,-480,0) }
  }
}
'approved'
`;

export function describeAction(request: DiveAction, speed = "normal") {
  const { action } = request;
  const scroll = action.startsWith("scroll_");
  const named = "label" in request;
  const pointer = named || "x" in request || scroll || "text" in request;
  return { action, ...(named ? {label:request.label} : {}), pin: "pin" in request && request.pin === true, interval:speed==="fast"?9:speed==="slow"?30:16, note:"note" in request ? request.note : undefined, ...("text" in request ? {text:request.text, replace:"replace" in request ? request.replace : undefined} : {}), pointer, navigation, expectedName: request.expectedName, cursor: pointer && (named || !("text" in request)) ? lensCursor(scroll, named || action === "click" || action === "open_image" || action === "point") : undefined,
    x: "x" in request ? request.x : 0, y: "y" in request ? request.y : 0 };
}

export const controlDesktop = async (request: DiveAction, signal: AbortSignal, speed = "normal", mark?: (clear: (() => void) | undefined) => void): ReturnType<DiveControl> => {
  if (signal.aborted || !["darwin","win32"].includes(process.platform)) return "denied";
  const mac = process.platform === "darwin";
  if (!mac && ("label" in request || request.action === "open_image")) return "denied";
  const details = describeAction(request, speed);
  try {
    if (request.action === "clear_note") return "sent";
    if (request.action === "shortcut") return await runShortcut(request.command,signal);
    if (details.pointer) {
      const timeout = details.pin && mark ? 600_000 : 8000;
      const prompt = mac
        ? run("/usr/bin/osascript", ["-l","JavaScript","-e",macPrompt], { signal, timeout })
        : run("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
          ["-NoProfile","-NonInteractive","-EncodedCommand",Buffer.from(windowsPrompt,"utf16le").toString("base64")],
          { signal, timeout, windowsHide: true });
      prompt.child.stdin?.on("error", () => {}).end(JSON.stringify(details));
      if (details.pin && mark) {
        const child = prompt.child;
        const clear = () => { if (child.exitCode === null) child.kill(); };
        return new Promise<"sent"|"failed">((resolve) => {
          const startup = setTimeout(clear,8000);
          let status = "";
          child.stdout?.on("data", chunk => {
            status += String(chunk);
            if (status.trim() !== "pinned" || signal.aborted) return;
            clearTimeout(startup);
            mark(clear);
            resolve("sent");
          });
          const done = () => { clearTimeout(startup); mark(undefined); resolve("failed"); };
          void prompt.then(done,done);
        });
      }
      const answer = (await prompt).stdout.trim();
      if (answer === "missing" && mac && "label" in request) return "missing";
      if (answer === "failed" || answer === "interrupted") return answer;
      if (signal.aborted || answer !== "approved") return "denied";
      return "sent";
    }
    const url = "query" in request ? "https://www.google.com/search?q=" + encodeURIComponent(request.query) : undefined;
    const options = { signal, timeout: 6000, windowsHide: true };
    if (mac) {
      const ids = { browser:"com.google.Chrome", calculator:"com.apple.calculator", editor:"com.apple.TextEdit", files:"com.apple.finder" };
      const id = ids[request.action as keyof typeof ids];
      if (!id && !url) return "denied";
      // The preview itself runs in Chrome. Activating its bundle alone can
      // bring the Lens window back instead of opening a browser tab.
      const target = request.action === "browser" ? "about:blank" : url;
      await run("/usr/bin/open", target ? ["-b", ids.browser, target] : ["-b", id], options);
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
