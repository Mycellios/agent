# Verify the package before running it. Only an actual installation can also
# prove the embedded NSIS uninstaller and produce the publication receipt.
param(
 [Parameter(Mandatory)][string]$Directory,
 [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
 [Parameter(Mandatory)][string]$Publisher,
 [string]$Installation
)
$ErrorActionPreference='Stop'
if($env:OS -ne 'Windows_NT'){throw 'Authenticode verification requires Windows'}
. (Join-Path $PSScriptRoot '../src/windows-publisher.ps1')
$root=(Resolve-Path -LiteralPath $Directory).Path
$unpacked=Join-Path $root 'win-unpacked'
$installer="Mycellios-Desktop-$Version-windows-x64-pilot.exe"
$uninstaller='Uninstall Mycellios Desktop.exe'
$app='Mycellios Desktop.exe'
$control='resources/app-control/agent-desktop-win32-x64.exe'
$voice='resources/app.asar.unpacked/dist/voice-node.exe'
# Windows PowerShell can lack Get-FileHash when launched by pwsh. Hash the
# already open stream so the receipt covers the file held during verification.
function Get-ExecutableSha256([IO.Stream]$Stream) {
 $algorithm=[Security.Cryptography.SHA256]::Create()
 try {return ([BitConverter]::ToString($algorithm.ComputeHash($Stream))).Replace('-','').ToLowerInvariant()}
 finally {$algorithm.Dispose()}
}
function Get-Executables([string]$Folder) {
 $base=(Resolve-Path -LiteralPath $Folder).Path.TrimEnd([char[]]'\/')
 $index=@{}
 foreach($file in (Get-ChildItem -LiteralPath $base -Recurse -Force -File -Filter '*.exe')){
  $relative=$file.FullName.Substring($base.Length+1).Replace('\','/')
  if($index.ContainsKey($relative) -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Ambiguous Windows executable'}
  $stream=[IO.File]::OpenRead($file.FullName)
  try {$index[$relative]=Get-ExecutableSha256 $stream}
  finally {$stream.Dispose()}
 }
 foreach($required in @($app,$control,$voice)){
  if(!$index.ContainsKey($required)){throw "Missing packaged executable: $required"}
 }
 return $index
}
$expected=Get-Executables $unpacked
$folder=$unpacked
if($Installation){
 $folder=$Installation
 $actual=Get-Executables $folder
 if(!$actual.ContainsKey($uninstaller) -or $expected.ContainsKey($uninstaller) -or $actual.Count -ne ($expected.Count+1)){throw 'Installed executable inventory differs'}
 foreach($name in $expected.Keys){if($actual[$name] -cne $expected[$name]){throw "Installed executable differs: $name"}}
 $expected=$actual
}
$subject=$null
$files=@(foreach($name in @($installer)+@($expected.Keys|Sort-Object)){
 $role='helper'
 if($name -eq $installer){$role='installer';$file=Join-Path $root $name}
 else{
  $file=Join-Path $folder $name
  if($name -eq $app){$role='application'}
  if($name -eq $uninstaller){$role='uninstaller'}
 }
 $lock=[IO.File]::Open($file,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
 try{
  $signer=Get-VerifiedWindowsPublisher -File $file -Publisher $Publisher -ExpectedSubject $subject
  $subject=$signer.subject
  $hash=Get-ExecutableSha256 $lock
  if($role -ne 'installer' -and $hash -cne $expected[$name]){throw 'Executable changed during qualification'}
  [pscustomobject]@{role=$role;path=$name;sha256=$hash;status='Valid';publisher=$signer.publisher;
    subject=$subject;thumbprint=$signer.thumbprint;timestampSubject=$signer.timestampSubject}
 }finally{$lock.Dispose()}
})
if($Installation){
 $report=[ordered]@{schema='mycellios-windows-signature/2';mode='authenticode';publisher=$Publisher;files=$files}
 $receipt=Join-Path $root 'windows-signature.json'
 [IO.File]::WriteAllText($receipt,($report|ConvertTo-Json -Depth 6),[Text.UTF8Encoding]::new($false))
}
Write-Output ('Verified {0} publisher-signed executables' -f $files.Count)
