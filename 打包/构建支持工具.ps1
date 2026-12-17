$ErrorActionPreference = 'Stop'
$b=$PSScriptRoot
Push-Location "$b"
& "$env:windir/Microsoft.NET/Framework64/v4.0.30319/csc.exe" /nologo /target:winexe /platform:x64 /optimize+ /utf8output /codepage:65001 /reference:System.Security.dll /reference:System.Windows.Forms.dll /win32icon:..\源码\desktop\src-tauri\icons\lingua.ico /out:LinguaSupport.exe Support.cs
Pop-Location
if($LASTEXITCODE){throw 'support compilation failed'}
(Get-FileHash "$b/LinguaSupport.exe").Hash
