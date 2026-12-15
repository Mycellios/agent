import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

// Realtime VAD accepts audio and images. Use the installed speech engine to
// feed typed instructions into the same session, without playing them aloud.
export const windowsSpeech = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
$voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
$bytes = New-Object IO.MemoryStream
try {
  $spanish = $voice.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.TwoLetterISOLanguageName -eq "es" } | Select-Object -First 1
  if ($spanish) { $voice.SelectVoice($spanish.VoiceInfo.Name) }
  $format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000,[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,[System.Speech.AudioFormat.AudioChannel]::Mono)
  $voice.SetOutputToAudioStream($bytes,$format)
  $voice.Rate = 2
  $voice.Speak([Console]::In.ReadToEnd())
  $voice.SetOutputToNull()
  [Console]::OpenStandardOutput().Write($bytes.ToArray(),0,$bytes.Length)
} finally { $voice.Dispose(); $bytes.Dispose() }
`;

export function wavePcm(wav: Buffer) {
  if (wav.toString("ascii",0,4)!=="RIFF" || wav.toString("ascii",8,12)!=="WAVE") throw Error("wave");
  let valid = false;
  for (let i=12; i+8<=wav.length;) {
    const tag = wav.toString("ascii",i,i+4);
    const length = wav.readUInt32LE(i+4);
    i += 8;
    if (i+length>wav.length) break;
    if (tag==="fmt " && length>=16) valid = wav.readUInt16LE(i)===1 && wav.readUInt16LE(i+2)===1 &&
      wav.readUInt32LE(i+4)===16000 && wav.readUInt16LE(i+14)===16;
    if (valid && tag==="data") return wav.subarray(i,i+length);
    i += length + (length%2);
  }
  throw Error("format");
}

export async function renderInstruction(text: string, signal: AbortSignal) {
  const options = { signal, timeout: 8000, maxBuffer: 960000, encoding: "buffer" as const, windowsHide: true };
  if (process.platform === "win32") {
    const child = run("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
      ["-NoProfile","-NonInteractive","-EncodedCommand",Buffer.from(windowsSpeech,"utf16le").toString("base64")],options);
    child.child.stdin?.on("error",()=>{}).end(text);
    return (await child).stdout;
  }
  if (process.platform !== "darwin") throw Error("platform");
  const dir = await mkdtemp(join(tmpdir(),"lens-"));
  try {
    const file = join(dir,"instruction.wav");
    const child = run("/usr/bin/say",["-r","210","-o",file,"--file-format=WAVE","--data-format=LEI16@16000"],options);
    child.child.stdin?.on("error",()=>{}).end(text);
    await child;
    return wavePcm(await readFile(file));
  } finally { await rm(dir,{force:true,recursive:true}); }
}
