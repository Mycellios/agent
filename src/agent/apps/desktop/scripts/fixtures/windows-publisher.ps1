param([Parameter(Mandatory)][string]$Worker)
$ErrorActionPreference='Stop'
$tokens=$null;$issues=$null
[Management.Automation.Language.Parser]::ParseFile($Worker,[ref]$tokens,[ref]$issues)|Out-Null
if($issues.Count){throw ($issues.Message -join ', ')}
. (Join-Path $PSScriptRoot '../../src/windows-publisher.ps1')
# No certificate store writes. Model the operating system result for each decision.
function Get-AuthenticodeSignature([string]$LiteralPath){
 if($LiteralPath -cne $Worker){throw 'Unexpected file under verification'}
 return $script:signature
}
function Test-Publisher([bool]$Accept,[string]$Subject='AQID'){
 $accepted=$false
 try{
  $result=Get-VerifiedWindowsPublisher -File $Worker -Publisher 'Fixture Publisher' -ExpectedSubject $Subject
  $accepted=$result.subject -eq 'AQID'
 }catch{if($Accept){throw}}
 if($accepted -ne $Accept){throw 'Incorrect publisher decision'}
}
$cert=[pscustomobject]@{Subject='CN=Fixture Publisher';Issuer='CA';SubjectName=@{RawData=[byte[]]@(1,2,3)};Thumbprint=('c'*40);Name='Fixture Publisher'}
$cert|Add-Member -MemberType ScriptMethod -Name GetNameInfo -Value {return $this.Name}
$signature=[pscustomobject]@{Status='Valid';SignatureType='Authenticode';SignerCertificate=$cert;TimeStamperCertificate=@{Subject='TSA'}}
Test-Publisher $true
Test-Publisher $false 'different'
foreach($status in @('NotSigned','NotTrusted','HashMismatch','UnknownError')){
 $signature.Status=$status;Test-Publisher $false
}
$signature.Status='Valid';$signature.SignatureType='Catalog';Test-Publisher $false
$signature.SignatureType='Authenticode';$cert.Name='Other';Test-Publisher $false
$cert.Name='Fixture Publisher';$cert.Issuer=$cert.Subject;Test-Publisher $false
$cert.Issuer='CA';$signature.TimeStamperCertificate=$null;Test-Publisher $false
Write-Output 'Publisher checks passed'
