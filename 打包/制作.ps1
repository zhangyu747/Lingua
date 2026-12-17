$ErrorActionPreference='Stop'
$base=Split-Path $PSScriptRoot -Parent
$tools="$base/工具"
$env:TEMP=$env:TMP="$base/临时"
$payload="$PSScriptRoot/payload"
$rt="$payload/runtime"
$src="$base/源码"
$bin="$tools/portable-node/node.exe"
$ms="$tools/MicrosoftEdgeWebview2Setup.exe"
if(Test-Path $payload){throw 'Use a fresh payload directory'}
if((Get-FileHash $bin).Hash -ne '1C63F1417E2E26D83CA9A9EC1D548524AB1305BC7209D90EBCA56257FF0D84ED'){throw 'Node mismatch'}
if((Get-FileHash $ms).Hash -ne 'AA0D34BC63AE42C4F6164C2EE6ECFDF573004A2D073234EF23394A8D8ADA2577'){throw 'WebView2 bootstrapper mismatch'}
if((Get-FileHash "$base/本机资源/07-final/pak01_dir.vpk").Hash -ne '100C089E105EE512F8F4AE3DB248096A4F8F7E571437435361B2D89F1B39F0CB'){throw 'VPK mismatch'}
foreach($dir in 'core','config','portable-node','assets','mod/panorama/scripts'){[void][io.directory]::CreateDirectory("$rt/$dir")}
Copy-Item "$base/构建/target/release/lingua-desktop-12.exe" $payload
Copy-Item "$PSScriptRoot/LinguaSupport.exe","$PSScriptRoot/Node-LICENSE.txt","$PSScriptRoot/manage.cjs","$src/LICENSE","$src/LICENSE_NOTICE.md","$src/VERSION" $rt
Copy-Item $bin "$rt/portable-node"
Copy-Item "$base/本机资源/07-final/pak01_dir.vpk" "$rt/assets"
foreach($file in Get-ChildItem "$src/core" -File -Recurse |Where-Object Extension -in '.js'){
 if($file.Name -in 'quickchat_match.js','quickchat_sync.js'){continue} # 仅用于测试端与游戏端的结果对照
 $rel=[io.path]::GetRelativePath("$src/core",$file.FullName)
 [void][io.directory]::CreateDirectory((Split-Path "$rt/core/$rel"))
 Copy-Item -LiteralPath $file.FullName -Destination "$rt/core/$rel"
}
foreach($file in 'config.example.json','dictionary.json','gamenames.json','quickchat.json','terminology.local.json'){Copy-Item "$src/config/$file" "$rt/config"}
Copy-Item "$src/mod/panorama/scripts/*_fallback.js" "$rt/mod/panorama/scripts"
& $bin "$PSScriptRoot/manifest.cjs"
if($LASTEXITCODE){throw 'manifest'}
$kb=[math]::Ceiling((Get-ChildItem $payload -File -Recurse|Measure-Object Length -Sum).Sum/1KB)
Push-Location $PSScriptRoot
$p=Start-Process -FilePath "$tools/nsis/nsis-3.13/Bin/makensis.exe" -WorkingDirectory $PSScriptRoot -ArgumentList "/V3 /INPUTCHARSET UTF8 /OUTPUTCHARSET UTF8 /Obuild.log /DSIZEKB=$kb Lingua.nsi" -WindowStyle Hidden -Wait -PassThru
Get-Content build.log -Tail 14
Pop-Location
if($p.ExitCode){throw 'NSIS failed'}
$exe=Get-Item "$base/交付/Lingua_1.1.0_x64_setup.exe"
(Get-FileHash $exe.FullName).Hash.ToLowerInvariant()+'  '+$exe.Name|Set-Content -Encoding ascii "$($exe.FullName).sha256"
