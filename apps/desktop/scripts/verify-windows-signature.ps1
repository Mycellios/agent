# Verifies publisher signatures of a signed Windows release (never runs for the
# unsigned preview). Windows trust, a timestamp and the exact publisher are
# required on the installer and the packaged application executable. The receipt
# binds every observation to the file's SHA-256. Executables shipped as extra
# resources are not re-signed by electron-builder and are not checked here.
param(
 [Parameter(Mandatory)][string]$Directory,
 [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
 [Parameter(Mandatory)][string]$Publisher,
 [switch]$InstallerOnly,
 [string]$Receipt
)
$ErrorActionPreference='Stop'
if($env:OS -ne 'Windows_NT'){throw 'Authenticode verification requires Windows'}
if([string]::IsNullOrWhiteSpace($Publisher)){throw 'Expected publisher is required'}
$root=(Resolve-Path -LiteralPath $Directory).Path.TrimEnd([char[]]'\/')
$files=@([pscustomobject]@{role='installer';path=(Join-Path $root "Mycellios-Desktop-$Version-windows-x64-pilot.exe")})
if(!$InstallerOnly){$files+=[pscustomobject]@{role='application';path=(Join-Path $root 'win-unpacked/Mycellios Desktop.exe')}}
$observed=@(foreach($file in $files){
 $item=Get-Item -LiteralPath $file.path
 if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Expected a regular packaged executable'}
 $signature=Get-AuthenticodeSignature -LiteralPath $item.FullName
 if([string]$signature.Status -ne 'Valid' -or !$signature.SignerCertificate -or !$signature.TimeStamperCertificate){throw "Untrusted or untimestamped executable: $($item.Name)"}
 if($signature.SignerCertificate.Subject -eq $signature.SignerCertificate.Issuer){throw 'Self-issued publisher certificates are not accepted'}
 $name=$signature.SignerCertificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName,$false)
 if($name -cne $Publisher){throw "Unexpected publisher on $($item.Name)"}
 [pscustomobject]@{role=$file.role;path=$item.FullName.Substring($root.Length).TrimStart([char[]]'\/');
   sha256=(Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash.ToLowerInvariant();
   status=[string]$signature.Status;publisher=$name;subject=$signature.SignerCertificate.Subject;
   thumbprint=$signature.SignerCertificate.Thumbprint;timestampSubject=$signature.TimeStamperCertificate.Subject}
})
$report=[ordered]@{schema='mycellios-windows-signature/1';mode='authenticode';publisher=$Publisher;files=$observed}
if(!$Receipt){$Receipt=Join-Path $root 'windows-signature.json'}
[IO.File]::WriteAllText($Receipt,($report|ConvertTo-Json -Depth 6),[Text.UTF8Encoding]::new($false))
Write-Output ('Verified {0} publisher-signed executables' -f $observed.Count)
