import { execFile } from "node:child_process";

// Only the local, opted-in control session owns this emergency stop.
// No keyboard event stream or input contents are returned to the app.
export const windowsStop = String.raw`
$ErrorActionPreference='Stop'
Add-Type -ReferencedAssemblies System.Windows.Forms -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class LensStop {
 [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint key);
 [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr h, int id);
 [DllImport("user32.dll")] static extern int GetMessage(IntPtr m, IntPtr h, uint min, uint max);
 public static bool Wait() {
   if (!RegisterHotKey(IntPtr.Zero, 1, 0x4003, 0x4c)) return false;
   try {
     IntPtr msg = Marshal.AllocHGlobal(64);
     try { return GetMessage(msg, IntPtr.Zero, 0x312, 0x312) > 0; } finally { Marshal.FreeHGlobal(msg); }
   } finally { UnregisterHotKey(IntPtr.Zero,1); }
 }
}
'@
if ([LensStop]::Wait()) { 'stop' }
`;
export const macStop = String.raw`
ObjC.import("AppKit");
ObjC.import("CoreGraphics");
function run() {
  for (let i=0; i<6000; i++) {
    if ((Number($.NSEvent.modifierFlags) & 0x1e0000) === 0xc0000 &&
        $.CGEventSourceKeyState(1,37)) return "stop";
    delay(0.1);
  }
  return "";
}
`;

export function watchLensStop(stop: () => void) {
  const mac = process.platform === "darwin";
  const controller = new AbortController();
  const child = execFile(mac ? "/usr/bin/osascript" : "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    mac ? ["-l","JavaScript","-e",macStop] :
      ["-NoProfile","-NonInteractive","-EncodedCommand",Buffer.from(windowsStop,"utf16le").toString("base64")],
    {windowsHide:true,timeout:600_000,signal:controller.signal,maxBuffer:4096},
    (err,out) => { if (!err && !controller.signal.aborted && out.trim()==="stop") stop(); });
  child.stdin?.end();
  return () => controller.abort();
}
