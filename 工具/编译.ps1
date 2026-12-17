param([switch]$Check, [switch]$Frontend)
$ErrorActionPreference = 'Stop'
$version = Split-Path $PSScriptRoot -Parent
$workspace = $version
$tools = $env:LINGUA_BUILD_TOOLS
if (!$tools) {throw 'Set LINGUA_BUILD_TOOLS first'}
$msvc = Join-Path $tools 'VSBuildTools/VC/Tools/MSVC/14.44.35207'
$rust = Join-Path $tools 'rustup/toolchains/1.100.1-x86_64-pc-windows-msvc/bin'
$sdk = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits/10'
$ver = '10.0.26100.0'
$env:TEMP = $env:TMP = Join-Path $version '临时'
$env:CARGO_ENCODED_RUSTFLAGS="--remap-path-prefix=$workspace=Lingua$([char]31)--remap-path-prefix=$env:USERPROFILE=Build"
$env:CARGO_HOME = Join-Path $version '构建/cargo'
$env:CARGO_TARGET_DIR = Join-Path $version '构建/target'
$env:PATH = "$PSScriptRoot/portable-node;$msvc/bin/Hostx64/x64;$sdk/bin/$ver/x64;$rust;$env:PATH"
$env:LIB = "$msvc/lib/x64;$sdk/Lib/$ver/ucrt/x64;$sdk/Lib/$ver/um/x64"
$env:INCLUDE = "$msvc/include;$sdk/Include/$ver/ucrt;$sdk/Include/$ver/um;$sdk/Include/$ver/shared;$sdk/Include/$ver/winrt"
Set-Location -LiteralPath "$version/源码/desktop"
if (!$Check) {
  & "$PSScriptRoot/portable-node/node.exe" node_modules/typescript/bin/tsc --noEmit
  if ($LASTEXITCODE) { exit $LASTEXITCODE }
  & "$PSScriptRoot/portable-node/node.exe" node_modules/vite/bin/vite.js build
  if ($LASTEXITCODE -or $Frontend) { exit $LASTEXITCODE }
}
$action = if ($Check) { 'check' } else { 'build' }
& "$rust/cargo.exe" $action --locked --offline --manifest-path src-tauri/Cargo.toml --release --features tauri/custom-protocol --jobs 4
exit $LASTEXITCODE

