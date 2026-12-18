import { execFile } from "node:child_process";
import { link, lstat, realpath, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import type { DiveControl } from "@mycellios/adapters";

// Resolve only a single selection in the front file manager. Absolute paths
// stay in this process. Neither tool arguments nor receipts contain paths.
export const windowsSelection = String.raw`
$ErrorActionPreference='Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FileView {
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
$front = [FileView]::GetForegroundWindow()
foreach ($win in (New-Object -ComObject Shell.Application).Windows()) {
  if ($win.HWND -ne $front.ToInt64() -or [IO.Path]::GetFileName($win.FullName) -ine 'explorer.exe') { continue }
  $selection = $win.Document.SelectedItems()
  if ($selection.Count -ne 1) { return }
  $item = $selection.Item(0)
  if ($item.IsFileSystem -and !$item.IsFolder -and $front -eq [FileView]::GetForegroundWindow()) { $item.Path }
  return
}
`;
const macSelection = `
tell application "Finder"
  if not frontmost then return ""
  set itemsSelected to selection
  if (count itemsSelected) is not 1 then return ""
  return POSIX path of (item 1 of itemsSelected as alias)
end tell`;

async function selected(signal:AbortSignal) {
  const mac = process.platform==="darwin";
  const child = promisify(execFile)(mac?"/usr/bin/osascript":"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    mac?["-e",macSelection]:["-NoProfile","-NonInteractive","-EncodedCommand",Buffer.from(windowsSelection,"utf16le").toString("base64")],
    {signal,timeout:3500,windowsHide:true,maxBuffer:4096});
  child.child.stdin?.end();
  return (await child).stdout.replace(/\r?\n$/,"");
}

export async function fileDrop(file:string,folder:string,signal:AbortSignal,selection=selected,home=homedir()):ReturnType<DiveControl> {
  if ([file,folder].some(name=>/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))) return "denied";
  if (signal.aborted || !/^[\p{L}\p{N}][\p{L}\p{N} _().-]{0,99}\.(pdf|txt|md|csv|docx|xlsx|pptx|png|jpe?g|webp|mp4|mov|mp3|wav)$/iu.test(file) ||
      !/^[\p{L}\p{N}][\p{L}\p{N} _()-]{0,59}$/u.test(folder) || folder.endsWith(" ")) return "denied";
  try {
    const source = await selection(signal);
    if (!isAbsolute(source) || basename(source)!==file || source.startsWith("\\\\")) return "denied";
    const parent = dirname(source);
    const parts = relative(home,parent).split(sep);
    if (parts.length!==1 || !["Desktop","Documents","Downloads"].includes(parts[0]!)) return "denied";
    const dest = join(parent,folder);
    const target = join(dest,file);
    const info = await lstat(source,{bigint:true});
    const dir = await lstat(dest);
    if (!info.isFile() || info.nlink!==1n || !dir.isDirectory() || dir.isSymbolicLink() ||
        await realpath(dest)!==dest || await realpath(source)!==source) return "denied";
    if (await selection(signal)!==source || signal.aborted || await realpath(dest)!==dest) return "interrupted";
    if (signal.aborted) return "interrupted";
    // A same-volume link creates the destination exclusively, never overwriting.
    await link(source,target);
    for (const path of [source,target]) {
      const now=await lstat(path,{bigint:true});
      if (now.ino!==info.ino || now.dev!==info.dev || now.nlink!==2n) return "failed";
    }
    if (signal.aborted) return "interrupted";
    await unlink(source);
    return "sent";
  } catch (e) {
    return signal.aborted ? "interrupted" : (e as NodeJS.ErrnoException).code==="EEXIST" ? "denied" : "failed";
  }
}
