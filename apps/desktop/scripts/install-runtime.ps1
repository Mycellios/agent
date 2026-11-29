param(
  [Parameter(Mandatory=$true)][string]$Msi,
  [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$ExpectedSha256,
  [Parameter(Mandatory=$true)][string]$Enrollment,
  # Repair: this PC keeps a runtime identity but lost the installed program. Reinstall the
  # verified MSI and resume that same identity with a fresh pairing; never create another.
  [switch]$Resume,
  # The pinned MSI carries signed component updates. A retained program without them is
  # lifted in this same elevated run, so setup never needs a second prompt for the upgrade.
  [switch]$UpgradeLegacy
)
$ErrorActionPreference='Stop'
$principal=New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if(-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  # The only elevation prompt of a setup or repair: everything below runs inside it.
  function Q([string]$Value) { "'"+$Value.Replace("'","''")+"'" }
  $command='& '+(Q $PSCommandPath)+' -Msi '+(Q $Msi)+' -ExpectedSha256 '+(Q $ExpectedSha256)+' -Enrollment '+(Q $Enrollment)
  if($Resume){$command+=' -Resume'}
  if($UpgradeLegacy){$command+=' -UpgradeLegacy'}
  $encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
  try {
    $child=Start-Process -FilePath powershell.exe -Verb RunAs -WindowStyle Hidden -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-EncodedCommand',$encoded) -Wait -PassThru
    exit $child.ExitCode
  } catch { exit 1223 }
}
# Desktop reads this content-free code beside its pairing file when setup fails.
function Report([string]$Code) { try { Set-Content -LiteralPath ($Enrollment+'.result') -Value $Code -Encoding ascii } catch {} }
# Desktop shows the current stage from this content-free file beside its pairing file. Each
# write is a new file renamed into place, so an existing file or link there is replaced.
$progress=$Enrollment+'.progress'
function Stage([string]$Name) {
  try {
    $temporary=$progress+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
    [IO.File]::WriteAllText($temporary,'{"schema":"mycellios-desktop-setup-progress/1","stage":"'+$Name+'"}')
    Move-Item -LiteralPath $temporary -Destination $progress -Force
  } catch { Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue }
}
# Publishes the public node ID while elevated, so a setup that stops after creating the
# identity never needs a second prompt just to read it.
function Describe { $null=& (Join-Path $PSScriptRoot 'describe-runtime.ps1'); return $LASTEXITCODE }
$mutex=New-Object Threading.Mutex($false,'Global\MycelliosDesktopRuntimeInstall')
$acquired=$false
try {
  $acquired=$mutex.WaitOne(0)
  if(-not $acquired){exit 23}
  $config=Join-Path $env:ProgramData 'Mycellios\Configuration\node.json'
  # A fresh install never replaces an identity; a repair requires the existing one.
  if($Resume){ if(-not (Test-Path -LiteralPath $config)){exit 29} }
  elseif(Test-Path -LiteralPath $config){exit 22}
  Stage 'verifying'
  $msiItem=Get-Item -LiteralPath $Msi
  $grantItem=Get-Item -LiteralPath $Enrollment
  if(($msiItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or ($grantItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $grantItem.Length -gt 4096){exit 24}
  if((Get-FileHash -LiteralPath $Msi -Algorithm SHA256).Hash.ToLowerInvariant() -ne $ExpectedSha256){exit 25}
  $root=Join-Path $env:ProgramFiles 'Mycellios'
  $node=Join-Path $root 'bin\node.exe'
  $install=Join-Path $root 'app\node\install-main.js'
  $trust=Join-Path $root 'app\component-update-trust.json'
  # Reuse an existing unpaired runtime too: Desktop must not downgrade it. A program
  # without the service host or job broker (packages built before they shipped) cannot
  # register its service; the verified MSI upgrades it in place (same-version upgrades
  # are allowed and its product code follows the source revision). A program without
  # signed component updates is lifted the same way when the pinned MSI carries them.
  $parts=@($node,$install,(Join-Path $root 'bin\MycelliosNode.exe'),(Join-Path $root 'bin\mycellios-job-broker.exe'))
  $missing=@($parts | Where-Object { -not (Test-Path -LiteralPath $_) }).Count -gt 0
  $legacy=$UpgradeLegacy -and -not (Test-Path -LiteralPath $trust)
  if($missing -or $legacy){
    Stage 'installing-runtime'
    # A retained service must not hold the program files while the MSI replaces them.
    $existing=Get-Service -Name MycelliosNode -ErrorAction SilentlyContinue
    if($existing -and $existing.Status -ne 'Stopped'){
      Stop-Service -Name MycelliosNode -Force -ErrorAction Stop
      $existing.WaitForStatus('Stopped',[TimeSpan]::FromSeconds(120))
    }
    $installed=Start-Process -FilePath msiexec.exe -WindowStyle Hidden -ArgumentList @('/i',('"'+$Msi+'"'),'/qn','/norestart') -Wait -PassThru
    if($installed.ExitCode -ne 0 -and $installed.ExitCode -ne 3010){
      # A failed MSI rolls itself back; a service stopped for it keeps running as before.
      if($existing){Start-Service -Name MycelliosNode -ErrorAction SilentlyContinue}
      Report "msi_exit_$($installed.ExitCode)"; exit $installed.ExitCode
    }
  }
  # Re-check after the MSI: no existing identity, configuration or service may be replaced.
  if(-not $Resume -and (Test-Path -LiteralPath $config)){exit 22}
  if(@($parts | Where-Object { -not (Test-Path -LiteralPath $_) }).Count -gt 0){Report 'runtime_incomplete_after_msi'; exit 26}
  if($UpgradeLegacy -and -not (Test-Path -LiteralPath $trust)){Report 'runtime_updates_missing_after_msi'; exit 33}
  # The installer checks that the retained configuration, worker and identity match this
  # installation and fails without changing them otherwise. An identity that already
  # redeemed its pairing restarts with that identity; only an unredeemed one (or an
  # interrupted bootstrap) takes the fresh pairing.
  $data=Join-Path $env:ProgramData 'Mycellios'
  $unredeemed=(Test-Path -LiteralPath (Join-Path $data 'Configuration\enrollment.json')) -or (Test-Path -LiteralPath (Join-Path $data 'State\bootstrap-progress.json'))
  # Windows PowerShell turns redirected native stderr into errors; under Stop the first
  # warning line would abort the script, so capture it with Continue and check the exit code.
  $ErrorActionPreference='Continue'
  if($Resume -and -not $unredeemed){ $output=& $node $install --install-root $root --resume-installed --progress $progress 2>&1 }
  elseif($Resume){ $output=& $node $install --install-root $root --resume-installed --enrollment $Enrollment --progress $progress 2>&1 }
  else { $output=& $node $install --install-root $root --enrollment $Enrollment --progress $progress 2>&1 }
  $exitCode=$LASTEXITCODE
  $ErrorActionPreference='Stop'
  if($exitCode -ne 0){
    # Only the installer's fixed error code (never paths or content) is handed back to Desktop.
    # Plain text of each line; PowerShell wraps redirected stderr lines in its own error records.
    $lines=@($output | ForEach-Object { "$_" })
    $reason=([regex]::Match(($lines -join "`n"),'node_install_[a-z0-9_]+(:[A-Za-z0-9_]+)?')).Value
    if(-not $reason){
      # Otherwise Node's exception line and what follows it, without paths.
      $at=[array]::FindIndex([string[]]$lines,[Predicate[string]]{ param($l) $l -cmatch '^\s*\w*(Error|Exception)\b' })
      $detail=if($at -ge 0){ ($lines[$at..([Math]::Min($at+6,$lines.Count-1))] -join ' ') }else{ '' }
      $detail=($detail -replace '[A-Za-z]:\\[^\s''"]*','<path>' -replace 'file:///\S*','<path>' -replace '[^\w .,:''()<>-]',' ' -replace '\s+',' ').Trim()
      $reason="install_main_exit_$($exitCode): "+$detail.Substring(0,[Math]::Min(200,$detail.Length))
    }
    Report $reason
    # An identity created before the failure (for example a GPU step that must retry) stays
    # readable without another prompt; its result is not part of this failure.
    if(Test-Path -LiteralPath $config){ $null=Describe }
    exit $exitCode
  }
  if(-not (Test-Path -LiteralPath $config)){exit 27}
  Stage 'finishing'
  $service=Get-Service -Name MycelliosNode -ErrorAction Stop
  if($service.Status -ne 'Running'){Report 'service_not_running'; $null=Describe; exit 28}
  $described=Describe
  if($described -ne 0){exit $described}
  exit 0
} catch { Report "script_error:line_$($_.InvocationInfo.ScriptLineNumber)"; exit 1 }
finally { if($acquired){$mutex.ReleaseMutex()}; $mutex.Dispose() }
