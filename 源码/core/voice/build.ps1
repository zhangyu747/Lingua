param([string]$Tools=$env:LINGUA_BUILD_TOOLS)
$ErrorActionPreference='Stop'
if(!$Tools){throw 'Set LINGUA_BUILD_TOOLS first'}
$msvc=Join-Path $Tools 'VSBuildTools/VC/Tools/MSVC/14.44.35207'
$sdk=Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Windows Kits/10'
$ver='10.0.26100.0'
$env:PATH="$msvc/bin/Hostx64/x64;$sdk/bin/$ver/x64;$env:PATH"
$env:LIB="$msvc/lib/x64;$sdk/Lib/$ver/ucrt/x64;$sdk/Lib/$ver/um/x64"
$env:INCLUDE="$msvc/include;$sdk/Include/$ver/ucrt;$sdk/Include/$ver/um;$sdk/Include/$ver/shared;$sdk/Include/$ver/winrt"
Push-Location $PSScriptRoot
try {
  & cl.exe /nologo /std:c++17 /utf-8 /EHsc /W4 /MT /O2 windows.cpp /Fe:lingua-audio.exe /link ole32.lib uuid.lib user32.lib
  if($LASTEXITCODE){throw 'Audio helper build failed'}
} finally {Pop-Location}

