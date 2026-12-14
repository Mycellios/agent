param([Parameter(Mandatory)][string]$FixtureRoot)
$ErrorActionPreference='Stop'
# The file tree and digests are real. Only Windows' certificate response is a
# fixture. The child process is isolated and cannot publish its temporary files.
$env:OS='Windows_NT'
# A Windows PowerShell child of pwsh may not have the Get-FileHash function.
function Get-FileHash { throw 'Get-FileHash is unavailable in this release shell' }
$publisher='Fixture publisher'
$cert=[pscustomobject]@{Subject='CN=Fixture';Issuer='CA';SubjectName=@{RawData=[byte[]]@(1,2,3)};Thumbprint=('a'*40)}
$cert|Add-Member -MemberType ScriptMethod -Name GetNameInfo -Value {return 'Fixture publisher'}
function Get-AuthenticodeSignature([string]$LiteralPath){
 $status=if($LiteralPath -eq $untrusted){'NotSigned'}else{'Valid'}
 return [pscustomobject]@{Status=$status;SignatureType='Authenticode';SignerCertificate=$cert;TimeStamperCertificate=@{Subject='TSA'}}
}
$unpacked=Join-Path $FixtureRoot 'win-unpacked'
$installed=Join-Path $FixtureRoot 'installed'
$receipt=Join-Path $FixtureRoot 'windows-signature.json'
$verify=Join-Path $PSScriptRoot '../verify-windows-signature.ps1'
$settings=@{Directory=$FixtureRoot;Version='1.2.3';Publisher=$publisher}
function Add-Fixture([string]$Path){
 $null=New-Item -ItemType Directory -Force -Path (Split-Path $Path -Parent)
 [IO.File]::WriteAllText($Path,('fixture '+[IO.Path]::GetFileName($Path)))
}
function Expect-Rejection {
 $rejected=$false
 try{ & $verify @settings -Installation $installed } catch {$rejected=$true}
 if(!$rejected -or (Test-Path -LiteralPath $receipt)){throw "Unqualified inventory was accepted $untrusted"}
}
$files=@('Mycellios Desktop.exe','resources/app-control/agent-desktop-win32-x64.exe',
 'resources/app.asar.unpacked/dist/voice-node.exe','resources/elevate.exe','resources/local-server/node_modules/native/helper.exe')
Add-Fixture (Join-Path $FixtureRoot 'Mycellios-Desktop-1.2.3-windows-x64-pilot.exe')
foreach($file in $files){Add-Fixture (Join-Path $unpacked $file);Add-Fixture (Join-Path $installed $file)}
& $verify @settings
if(Test-Path -LiteralPath $receipt){throw 'Unpacked checks alone cannot publish'}
Expect-Rejection
$uninstaller=Join-Path $installed 'Uninstall Mycellios Desktop.exe'
Add-Fixture $uninstaller
$untrusted=$uninstaller
Expect-Rejection
$untrusted=Join-Path $installed $files[-1]
Expect-Rejection
$untrusted=''
$control=Join-Path $installed $files[1]
[IO.File]::AppendAllText($control,'different')
Expect-Rejection
Add-Fixture $control
& $verify @settings -Installation $installed
