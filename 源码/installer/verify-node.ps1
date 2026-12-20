param(
 [Parameter(Mandatory=$true)][string]$NodeBinary
)
$ErrorActionPreference='Stop'
$meta=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'node-runtime.json') -Raw | ConvertFrom-Json
if($meta.source -notmatch '^https://nodejs\.org/dist/v26\.[0-9]+\.[0-9]+/win-x64/node\.exe$' -or
   $meta.sha256 -notmatch '^[a-f0-9]{64}$' -or [version]$meta.version -lt [version]'26.15.1'){
 throw 'Invalid release runtime metadata'
}
if((Get-FileHash -LiteralPath $NodeBinary).Hash -ine $meta.sha256){throw 'Portable Node SHA-256 mismatch'}
if((Get-Item -LiteralPath $NodeBinary).VersionInfo.ProductVersion -ne $meta.version){throw 'Portable Node PE version mismatch'}
$handle=[IO.File]::OpenRead($NodeBinary)
try {
 $reader=[IO.BinaryReader]::new($handle)
 $handle.Position=0x3c;$pe=$reader.ReadUInt32()
 $handle.Position=$pe
 if($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne 0x8664){throw 'Expected a Windows x64 PE'}
}finally{$handle.Dispose()}
$sign=Get-AuthenticodeSignature -LiteralPath $NodeBinary
if($sign.Status -ne 'Valid' -or $sign.SignerCertificate.Subject -notmatch 'OpenJS Foundation|Node\.js Foundation'){
 throw 'Portable Node publisher signature is not verified'
}
'Verified Node '+$meta.version+' (Windows x64)'
