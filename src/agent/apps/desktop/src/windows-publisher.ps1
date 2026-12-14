# One check for the release job, the running Desktop and its independent worker.
# Do not accept a catalog signature, a self-issued certificate, or a matching
# display name from a different subject. Azure rotates the leaf certificate.
function Get-VerifiedWindowsPublisher {
 param([Parameter(Mandatory)][string]$File,[Parameter(Mandatory)][string]$Publisher,[string]$ExpectedSubject)
 $item=Get-Item -LiteralPath $File -ErrorAction Stop
 if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Expected a regular executable'}
 $signature=Get-AuthenticodeSignature -LiteralPath $item.FullName -ErrorAction Stop
 $cert=$signature.SignerCertificate
 if([string]$signature.Status -cne 'Valid' -or [string]$signature.SignatureType -cne 'Authenticode' -or
    !$cert -or !$signature.TimeStamperCertificate -or $cert.Subject -eq $cert.Issuer){
  throw 'A trusted, timestamped publisher signature is required'
 }
 $name=$cert.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName,$false)
 $subject=[Convert]::ToBase64String($cert.SubjectName.RawData)
 if([string]::IsNullOrWhiteSpace($Publisher) -or ![string]::Equals($name,$Publisher,[StringComparison]::Ordinal) -or
    !$subject -or ($ExpectedSubject -and ![string]::Equals($subject,$ExpectedSubject,[StringComparison]::Ordinal))){
  throw 'The Windows publisher does not match this installation'
 }
 return [pscustomobject]@{publisher=$name;subject=$subject;thumbprint=$cert.Thumbprint;timestampSubject=$signature.TimeStamperCertificate.Subject}
}
