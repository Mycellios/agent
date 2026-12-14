param([Parameter(Mandatory=$true)][string]$ConfigFile,[switch]$Launch)
$ErrorActionPreference='Stop'
if($Launch){
 # The launcher only supervises the worker. Compile Windows interop once,
 # in the worker that uses it for attachment checks and path identity.
 $job=[IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($ConfigFile))
 $cancel=Join-Path $job 'cancel.json'
 $commit=Join-Path $job 'commit.json'
 $launcherResult=Join-Path $job 'result.json'
 try {
  if((Test-Path -LiteralPath $cancel) -or (Test-Path -LiteralPath $launcherResult)){exit 1}
  $argsForWorker=@('-NoLogo','-NoProfile','-NonInteractive','-File',('"' + $PSCommandPath + '"'),'-ConfigFile',('"' + $ConfigFile + '"'))
  $worker=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $argsForWorker -WindowStyle Hidden -WorkingDirectory $env:TEMP -RedirectStandardOutput (Join-Path $job 'helper.log') -RedirectStandardError (Join-Path $job 'helper-error.log') -PassThru
  # Windows PowerShell can lose the native process handle returned by
  # Start-Process. Retain it before waiting so exit/acknowledgement is real.
  $null=$worker.Handle
  while(!$worker.WaitForExit(200)){
   if((Test-Path -LiteralPath $cancel) -and !(Test-Path -LiteralPath $commit)){
    # This is the exact child of this launcher, before the app authorized shutdown.
    try {$worker.Kill()} catch {if(!$worker.HasExited){throw}}
    $worker.WaitForExit()
    exit 1
   }
  }
  $worker.Refresh()
  if(!(Test-Path -LiteralPath $launcherResult)){throw "The update worker exited without a result ($($worker.ExitCode))"}
  exit $worker.ExitCode
 } catch {
  # A shell launch doesn't return a process handle to Desktop. Publish the
  # failure here so the owner can retry without waiting for the preflight timeout.
  if(!(Test-Path -LiteralPath $launcherResult)){
   $temporary=$launcherResult+'.launcher.tmp'
   @{installed=$false;reopened=$false;phase='launcher';error=$_.Exception.Message}|ConvertTo-Json|Set-Content -LiteralPath $temporary -Encoding UTF8
   [IO.File]::Move($temporary,$launcherResult)
  }
  exit 1
 }
}
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
[ComImport,Guid("73db1241-1e85-4581-8e4f-a81e1d0f8c57"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMycelliosAttachment {
 void SetClientTitle([MarshalAs(UnmanagedType.LPWStr)]string value);
 void SetClientGuid(ref Guid value);
 void SetLocalPath([MarshalAs(UnmanagedType.LPWStr)]string value);
 void SetFileName([MarshalAs(UnmanagedType.LPWStr)]string value);
 void SetSource([MarshalAs(UnmanagedType.LPWStr)]string value);
 void SetReferrer([MarshalAs(UnmanagedType.LPWStr)]string value);
 [PreserveSig]int CheckPolicy();
 [PreserveSig]int Prompt(IntPtr window,int kind,out int action);
 [PreserveSig]int Save();
 [PreserveSig]int Execute(IntPtr window,[MarshalAs(UnmanagedType.LPWStr)]string verb,out IntPtr process);
 [PreserveSig]int SaveWithUI(IntPtr window);
}
public static class MycelliosAttachment {
 private static bool ConfirmPolicy(IMycelliosAttachment attachment,IntPtr owner,bool confirmed,Action<string> progress) {
  int policy=attachment.CheckPolicy();
  if(policy==0)return confirmed;
  if(policy!=1){Marshal.ThrowExceptionForHR(policy);throw new InvalidOperationException("Windows blocked the installer");}
  if(confirmed)return true;
  if(owner==IntPtr.Zero)throw new InvalidOperationException("Open Mycellios to review the Windows file check before restarting");
  progress("waiting-for-windows-approval");
  int action;int prompt=attachment.Prompt(owner,2,out action);
  if(prompt!=0){Marshal.ThrowExceptionForHR(prompt);throw new OperationCanceledException("Windows file check was not approved");}
  if(action!=2)throw new OperationCanceledException("Windows file check was cancelled");
  return true;
 }
 public static void Approve(string file,string source,IntPtr owner,Action<string> progress) {
  var attachment=(IMycelliosAttachment)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("4125dd96-e03a-4103-8f70-e0597d803b9c")));
  try {
   var client=new Guid("1e433c96-ef84-4b21-b6c9-4a8615e0d472");
   attachment.SetClientGuid(ref client);attachment.SetClientTitle("Mycellios");
   attachment.SetLocalPath(file);attachment.SetFileName(System.IO.Path.GetFileName(file));
   if(!String.IsNullOrEmpty(source))attachment.SetSource(source);
   // Show the owner prompt before running a potentially slow attachment scan.
   bool confirmed=ConfirmPolicy(attachment,owner,false,progress);
   progress("scanning-installer");
   int saved=owner==IntPtr.Zero ? attachment.Save() : attachment.SaveWithUI(owner);
   if(saved!=0){Marshal.ThrowExceptionForHR(saved);throw new InvalidOperationException("Windows did not validate the installer");}
   ConfirmPolicy(attachment,owner,confirmed,progress);
  }finally{Marshal.FinalReleaseComObject(attachment);}
 }
}
public static class MycelliosUpdatePath {
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window,int command);
 [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
 [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window,out uint pid);
 public static IntPtr OwnedWindow(long handle,uint pid) {
  var window=new IntPtr(handle);
  uint owner;
  if(!IsWindowVisible(window) || GetWindowThreadProcessId(window,out owner)==0 || owner!=pid)
   throw new InvalidOperationException("The Mycellios update window is no longer available");
  return window;
 }
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
 private static extern uint GetLongPathName(string path, StringBuilder result, uint capacity);
 public static string Canonical(string path) {
  path=Path.GetFullPath(path);
  var result=new StringBuilder(32768);
  uint count=GetLongPathName(path,result,(uint)result.Capacity);
  if(count>0 && count<result.Capacity)return result.ToString();
  // During recovery a leaf may not exist yet. Expand its existing ancestors.
  var parent=Path.GetDirectoryName(path);
  return String.IsNullOrEmpty(parent) || parent==path ? path : Path.Combine(Canonical(parent),Path.GetFileName(path));
 }
}
'@
# Never inherit the installation directory as the working directory: Windows
# cannot rename a directory that is a process's current directory, and the
# installer's fast-install step renames it.
Set-Location -LiteralPath $env:TEMP
$job=[IO.Path]::GetDirectoryName([MycelliosUpdatePath]::Canonical($ConfigFile))
$result=Join-Path $job 'result.json'
$phase='preflight'
$installerLock=$null
$updateLock=$null
$old=$null
$canReopen=$false
$verifiedVersion=$null
$window=$null
function Progress([string]$value){
 $script:phase=$value
 $receipt=@{phase=$value;atUtc=(Get-Date).ToUniversalTime().ToString('o');pid=$PID}
 $file=Join-Path $job 'progress.json'
 $json=$receipt|ConvertTo-Json
 $encoding=[Text.UTF8Encoding]::new($true)
 for($attempt=0;$true;$attempt++){
  try {[IO.File]::WriteAllText($file,$json,$encoding);break}
  catch {
   # Desktop polls this receipt while the helper advances to the next phase.
   $cause=$_.Exception.GetBaseException()
   $code=$cause.HResult -band 0xffff
   if($attempt -ge 20 -or $cause -isnot [IO.IOException] -or $code -notin @(32,33)){throw}
   Start-Sleep -Milliseconds 100
  }
 }
 $receipt|ConvertTo-Json -Compress|Add-Content -LiteralPath (Join-Path $job 'progress-history.jsonl') -Encoding UTF8
}
function Write-Result($receipt){
 $temporary=$result+'.tmp'
 $receipt|ConvertTo-Json|Set-Content -LiteralPath $temporary -Encoding UTF8
 [IO.File]::Move($temporary,$result)
}
function Require-NotCancelled {
 if(Test-Path -LiteralPath (Join-Path $job 'cancel.json')){throw 'The native update was cancelled before installation'}
}
function Pump-Window {if($window){[Windows.Forms.Application]::DoEvents()}}
# The app has quit by now. Show progress at once instead of leaving the owner
# with nothing on screen while the installation runs.
function Show-Status([string]$text){
 if(!$script:window){
  Add-Type -AssemblyName System.Windows.Forms
  $window=New-Object Windows.Forms.Form
  $window.Text='Actualizando Mycellios'
  $window.Width=440;$window.Height=140
  $window.StartPosition=[Windows.Forms.FormStartPosition]::CenterScreen
  $window.ControlBox=$false
  $label=New-Object Windows.Forms.Label
  $label.Dock=[Windows.Forms.DockStyle]::Fill
  $label.Padding=New-Object Windows.Forms.Padding(20)
  $window.Controls.Add($label)
  $script:window=$window;$script:label=$label
  $label.Text=$text
  $window.Show();$window.Activate();[Windows.Forms.Application]::DoEvents()
  # The hidden worker's STARTUPINFO can suppress the first ShowWindow call.
  [MycelliosUpdatePath]::ShowWindow($window.Handle,5)|Out-Null
 }
 $script:label.Text=$text
 [Windows.Forms.Application]::DoEvents()
}
function Get-Sha256([IO.Stream]$stream) {
 $algorithm=[Security.Cryptography.SHA256]::Create()
 try {return ([BitConverter]::ToString($algorithm.ComputeHash($stream))).Replace('-','').ToLowerInvariant()}
 finally {$algorithm.Dispose()}
}
$pinnedPublisher=$null
$installedSubject=$null
function Installer-Valid {
 $file=Get-Item -LiteralPath $installer
 if(($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file.Length -ne $config.bytes){throw 'Installer size or location changed'}
 $installerLock.Position=0
 $digest=Get-Sha256 $installerLock
 $installerLock.Position=0
 if($digest -ne $config.sha256){throw 'Installer checksum changed'}
 if($pinnedPublisher){
  $null=Get-VerifiedWindowsPublisher -File $installer -Publisher $pinnedPublisher -ExpectedSubject $installedSubject
 }
}
function Installed-Process {
 return ,@(Get-CimInstance Win32_Process -Filter "name='Mycellios Desktop.exe'"|Where-Object {$_.ExecutablePath -and ([MycelliosUpdatePath]::Canonical($_.ExecutablePath)).Equals($executable,[StringComparison]::OrdinalIgnoreCase)})
}
function Reopen([switch]$Confirm) {
 if($config.reopen -eq $false){return}
 if($config.reopenUrl){$url=[Uri]$config.reopenUrl;if($url.Scheme -notin @('http','https') -or $url.UserInfo){throw 'Invalid saved app location'};$env:RAKAZO_WEB_URL=$url.AbsoluteUri}
 if($pinnedPublisher){
  $null=Get-VerifiedWindowsPublisher -File $executable -Publisher $pinnedPublisher -ExpectedSubject $installedSubject
 }
 if(!$Confirm){Start-Process -FilePath $executable -WindowStyle Normal | Out-Null;return}
 $app=Start-Process -FilePath $executable -ArgumentList ('--manual-update-job='+[IO.Path]::GetFileName($job)) -WindowStyle Normal -PassThru
 $null=$app.Handle
 $launch=Join-Path $job 'launch.json'
 $deadline=(Get-Date).AddMinutes(2)
 do {
  if(Test-Path -LiteralPath $launch){
   $receipt=Get-Content -LiteralPath $launch -Raw -Encoding UTF8|ConvertFrom-Json
   if($receipt.version -eq $config.version -and $receipt.pid -eq $app.Id -and !$app.HasExited){return}
  }
  if($app.HasExited){throw 'The installed app exited before confirming startup'}
  if($window){[Windows.Forms.Application]::DoEvents()}
  Start-Sleep -Milliseconds 250
 } while((Get-Date) -lt $deadline)
 throw 'The installed app did not confirm startup'
}
try {
 $config=Get-Content -LiteralPath $ConfigFile -Raw -Encoding UTF8|ConvertFrom-Json
 $profile=[MycelliosUpdatePath]::Canonical($config.profile)
 $executable=[MycelliosUpdatePath]::Canonical($config.executable)
 $installation=[IO.Path]::GetDirectoryName($executable)
 $installer=[MycelliosUpdatePath]::Canonical($config.installer)
 if($config.schema -ne 'mycellios-manual-update/1' -or $config.version -notmatch '^\d{1,6}\.\d{1,6}\.\d{1,6}$' -or $config.sha256 -notmatch '^[a-f0-9]{64}$'){throw 'Invalid native update request'}
 if([IO.Path]::GetFileName($executable) -ne 'Mycellios Desktop.exe' -or $profile.Length -lt 10 -or !$job.StartsWith((Join-Path $profile 'updates')+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Invalid update scope'}
 if(!$installer.StartsWith((Join-Path $profile 'updates')+'\',[StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($installer) -ne ('Mycellios-Desktop-'+$config.version+'-windows-x64-pilot.exe')){throw 'Invalid installer scope'}
 # A second app instance must not start a competing install while a worker is
 # waiting for Windows, backing up or replacing this profile's installation.
 $updateLock=[IO.File]::Open((Join-Path (Split-Path $job -Parent) 'active-install.lock'),[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
 $installerLock=[IO.File]::Open($installer,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
 if($pinnedPublisher){
  $installedSubject=(Get-VerifiedWindowsPublisher -File $executable -Publisher $pinnedPublisher).subject
 }
 Installer-Valid
 $old=Get-Process -Id $config.oldPid -ErrorAction SilentlyContinue
 $owner=[IntPtr]::Zero
 if($old){
  if(!([MycelliosUpdatePath]::Canonical($old.Path)).Equals($executable,[StringComparison]::OrdinalIgnoreCase)){throw 'The previous process identity changed'}
  # Keep the exact process handle across the restart. A PID lookup can race a
  # process exit and return an object whose StartTime is already unavailable.
  $null=$old.Handle
  if($config.ownerWindow){$owner=[MycelliosUpdatePath]::OwnedWindow([long]$config.ownerWindow,[uint32]$config.oldPid)}
 }
 # Apply Windows attachment policy and any required owner confirmation BEFORE
 # acknowledging shutdown. A rejected, cancelled or unavailable check keeps
 # the app open. Never remove the Internet zone or auto-approve a prompt.
 Progress 'checking-installer'
 $source=$null
 $zone=Get-Content -LiteralPath ($installer+':Zone.Identifier') -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
 if($zone){
  $zoneNumber=[regex]::Match($zone,'(?m)^ZoneId=([0-4])\s*$')
  $origin=[regex]::Match($zone,'(?m)^HostUrl=([^\r\n]+)')
  if(!$origin.Success -or !$zoneNumber.Success){throw 'The installer download origin is missing; download it again'}
  $source=$origin.Groups[1].Value
  $sourceUri=[Uri]$source
  $localOrigin=$zoneNumber.Groups[1].Value -eq '0' -and $sourceUri.IsFile -and ([MycelliosUpdatePath]::Canonical($sourceUri.LocalPath)).Equals($installer,[StringComparison]::OrdinalIgnoreCase)
  if(($sourceUri.Scheme -ne 'https' -and !$localOrigin) -or $sourceUri.UserInfo){throw 'Invalid installer download origin'}
 }else{throw 'The installer download origin is missing; download it again'}
 # Windows trust services are allowed to update ADS evidence or quarantine a
 # file. Release only its verification handle, then re-open and hash again.
 Require-NotCancelled
 $installerLock.Dispose();$installerLock=$null
 [MycelliosAttachment]::Approve($installer,$source,$owner,[Action[string]]{param($phaseName) Progress $phaseName})
 Require-NotCancelled
 $installerLock=[IO.File]::Open($installer,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
 Installer-Valid
 if($old){
  Progress 'waiting-for-app'
  $deadline=(Get-Date).AddMinutes(5)
  while(!$old.WaitForExit(250)){
   Require-NotCancelled
   if((Get-Date) -gt $deadline){throw 'The previous app has not finished saving; update was not applied'}
  }
 }
 $childrenDeadline=(Get-Date).AddSeconds(30)
 while((Installed-Process).Count){if((Get-Date) -gt $childrenDeadline){throw 'Another instance is using this installation'};Start-Sleep -Milliseconds 250}
 Require-NotCancelled
 $commit=Get-Content -LiteralPath (Join-Path $job 'commit.json') -Raw -Encoding UTF8|ConvertFrom-Json
 if($commit.approved -ne $true){throw 'The native install request was not committed'}
 $canReopen=$true
 # Quit, install and reopen, with no copies or profile scans in
 # between. The NSIS fast-install journal keeps the previous installation (a
 # same-volume rename) and restores it if setup fails or is cancelled; the
 # installer never writes the profile.
 Progress 'checking-storage'
 Show-Status ('Instalando la actualizaci'+[char]0xF3+'n. Mycellios se abrir'+[char]0xE1+' al terminar.')
 if((Get-PSDrive -Name ([IO.Path]::GetPathRoot($installation).Substring(0,1))).Free -lt 6GB){throw 'Not enough free space for a recoverable update'}
 # The verified post-scan handle is still open with FileShare.Read and prevents
 # writers or replacement. Avoid rereading the whole installer after Desktop quits.
 if((Installed-Process).Count){throw 'The previous application reopened before installation'}
 Progress 'starting-installer'
 # Wait for NSIS itself. Start-Process -Wait waits for its whole process tree,
 # which can keep the helper in "installing" after the installer has exited.
 # File checks were approved before shutdown. Keep a responsive progress window
 # while the already-verified per-user installer runs and the app reopens.
 Progress 'preparing-installer-ui'
  $start=New-Object Diagnostics.ProcessStartInfo
  $start.FileName=$installer;$start.Arguments='/S';$start.WorkingDirectory=$env:TEMP
  # Attachment Services already enforced policy, scanning and any owner prompt;
  # the same bytes were rehashed under a read lock. Do not repeat the shell's
  # hidden file-check UI after the app has quit. No unchecked fallback exists.
  $start.UseShellExecute=$false;$start.WindowStyle=[Diagnostics.ProcessWindowStyle]::Normal
  $setup=[Diagnostics.Process]::Start($start)
 $null=$setup.Handle
 Progress 'installing'
 $installDeadline=(Get-Date).AddMinutes(10)
 while(!$setup.WaitForExit(250)){
  [Windows.Forms.Application]::DoEvents()
  if((Get-Date) -gt $installDeadline){
   # An installer still running may own files. Leave it and its recovery data alone.
   $canReopen=$false
   Progress 'installer-timeout'
   throw 'The installer is still running after ten minutes'
  }
 }
 $setup.Refresh()
 if($setup.ExitCode -ne 0){throw 'The installer did not finish successfully'}
 if((Installed-Process).Count){throw 'Unexpected app startup during installation; saved state must be inspected'}
 $version=([Version](Get-Item -LiteralPath $executable).VersionInfo.ProductVersion).ToString(3)
 if($version -ne $config.version){throw 'Installed version does not match the verified release'}
 $verifiedVersion=$version
 Progress 'reopening'
 Reopen -Confirm
 Write-Result @{installed=$true;version=$version;reopened=($config.reopen -ne $false)}
 exit 0
} catch {
 $failedPhase=$phase
 # A failed or cancelled setup has already restored the previous installation
 # through its own journal, so the previous app can reopen.
 if(!$verifiedVersion -and $canReopen -and (Test-Path -LiteralPath $executable) -and !(Installed-Process).Count){try{Reopen}catch{}}
 Write-Result @{installed=($null -ne $verifiedVersion);version=$verifiedVersion;reopened=$false;phase=$failedPhase;error=$_.Exception.Message}
 exit 1
} finally {if($window){$window.Close();$window.Dispose()};if($old){$old.Dispose()};if($installerLock){$installerLock.Dispose()};if($updateLock){$updateLock.Dispose()}}
