Unicode true
RequestExecutionLevel user
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"
!include "nsDialogs.nsh"
!define APP "lingua-desktop-12.exe"
!define WV "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
!define UN "Software\Microsoft\Windows\CurrentVersion\Uninstall"
!define MUI_ICON "..\desktop\src-tauri\icons\lingua.ico"
!define MUI_UNICON "..\desktop\src-tauri\icons\lingua.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP}"
!define MUI_FINISHPAGE_RUN_TEXT "启动灵语"

Name "灵语 Lingua 1.2.0"
OutFile "..\out\Lingua_1.2.0_x64_setup.exe"
InstallDir "$LOCALAPPDATA\Programs\Lingua"
BrandingText "灵语 Lingua · Windows x64 · v1.2.0"
VIProductVersion "1.2.0.0"
VIAddVersionKey "ProductName" "灵语 Lingua"
VIAddVersionKey "ProductVersion" "1.2.0"
VIAddVersionKey "FileDescription" "灵语 Lingua Windows x64 安装程序"
VIAddVersionKey "FileVersion" "1.2.0.0"
VIAddVersionKey "LegalCopyright" "Lingua · Based on BabelTower by c1375rick · GPL v3"
SetCompressor /SOLID lzma
SetCompressorDictSize 32
ShowInstDetails show
ShowUninstDetails show
Var Mode
Var Old
Var PreviousApp
Var Key
Var LinkName
Var RunKey
Var Login
Var LegacyLogin
Var Plug
Var Data
Var Stats
Var Pick1
Var Pick2
Var Pick3
Var DesktopLink
Var Updating
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "payload\runtime\LICENSE"

!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_WELCOME
UninstPage custom un.Options un.ReadOptions
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH
!insertmacro MUI_LANGUAGE "SimpChinese"

!macro Paths
 SetShellVarContext current
 System::Call 'kernel32::SetEnvironmentVariableW(w "NODE_OPTIONS", p 0)'
 System::Call 'kernel32::SetEnvironmentVariableW(w "NODE_PATH", p 0)'
 SetRegView 64
 StrCpy $Key "${UN}\Lingua11"
 StrCpy $RunKey "Software\Microsoft\Windows\CurrentVersion\Run"
 StrCpy $LinkName "灵语 Lingua"
 ${If} $Mode == lab
   StrCpy $Key "${UN}\Lingua11-Lab"
   StrCpy $RunKey "Software\Lingua\Preview11\Run"
   StrCpy $LinkName "灵语 Lingua 11 独立验收"
 ${EndIf}
 ReadRegStr $Old HKCU "$Key" "InstallLocation"
 ${If} $Old == ""
 ${AndIf} $Mode == live
   ReadRegStr $0 HKCU "${UN}\Lingua10" "InstallLocation"
   IfFileExists "$0\runtime\deployed-10" 0 +2
   StrCpy $Old $0
 ${EndIf}
 StrCpy $PreviousApp "lingua-desktop-12.exe"
 IfFileExists "$Old\runtime\lab-11" 0 +2
 StrCpy $PreviousApp "lingua-desktop-11.exe"
 IfFileExists "$Old\runtime\deployed-11" 0 +2
 StrCpy $PreviousApp "lingua-desktop-11.exe"
 IfFileExists "$Old\runtime\lab-10" 0 +2
 StrCpy $PreviousApp "lingua-desktop-10.exe"
 IfFileExists "$Old\runtime\deployed-10" 0 +2
 StrCpy $PreviousApp "lingua-desktop-10.exe"
 ReadRegStr $LegacyLogin HKCU "$RunKey" "BabelTowerBridge"
 ReadRegStr $Login HKCU "$RunKey" "LinguaDesktop"
!macroend
!macro Fail CODE MSG
 ${If} $Updating == 1
   MessageBox MB_OK|MB_ICONSTOP "更新未完成，请重新打开灵语或手动安装。$\r$\n${MSG}"
 ${Else}
   MessageBox MB_OK|MB_ICONSTOP "${MSG}" /SD IDOK
 ${EndIf}
 SetErrorLevel ${CODE}
 Abort
!macroend
Function .onInit
 ${IfNot} ${RunningX64}
   !insertmacro Fail 2 "需要 Windows x64。"
 ${EndIf}
 StrCpy $Mode live
 ${GetParameters} $0
 ClearErrors
 ${GetOptions} $0 "/UPDATE" $1
 ${IfNot} ${Errors}
   StrCpy $Updating 1
 ${EndIf}
 ClearErrors
 ${GetOptions} $0 "/LAB" $1
 ${IfNot} ${Errors}
   StrCpy $Mode lab
 ${EndIf}
 !insertmacro Paths

 ReadRegDWORD $0 HKLM "SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full" "Release"
 ${If} $0 < 528040
   !insertmacro Fail 3 "本机需要 Microsoft .NET Framework 4.8。请通过 Windows 更新或 https://dotnet.microsoft.com/download/dotnet-framework/net48 安装后重试。"
 ${EndIf}
FunctionEnd
Function un.onInit
 StrCpy $Mode live
 IfFileExists "$INSTDIR\runtime\lab-12" 0 +2
 StrCpy $Mode lab
 !insertmacro Paths
 StrCpy $Plug 0
 StrCpy $Data 0
 StrCpy $Stats 0
 ${If} $Mode == lab
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/LABPURGE" $1
  ${IfNot} ${Errors}
   StrCpy $Data 1
   StrCpy $Stats 1
  ${EndIf}
 ${EndIf}
FunctionEnd
Function un.Options
 !insertmacro MUI_HEADER_TEXT "选择卸载范围" "默认保留插件、个人配置、术语和历史统计。"
 nsDialogs::Create 1018
 Pop $0
 ${NSD_CreateLabel} 0 4u 100% 32u "将退出灵语，移除程序、快捷方式、灵语登录项和本版本创建的专用证书。不会删除共享运行库、上游证书或其他 MOD。"
 Pop $0
 ${NSD_CreateCheckbox} 0 42u 100% 14u "同时卸载由灵语安装的插件和配置（先退出 Steam 和游戏）"
 Pop $Pick1
 ${NSD_CreateCheckbox} 0 66u 100% 14u "删除个人配置、密钥、自定义术语、日志和界面偏好"
 Pop $Pick2
 ${NSD_CreateCheckbox} 0 90u 100% 14u "删除翻译与语音历史统计（无法恢复）"
 Pop $Pick3
 ${NSD_CreateLabel} 0 112u 100% 30u "翻译缓存随进程退出释放。保留游戏插件时，会保留必要的安装记录。"
 Pop $0
 nsDialogs::Show
FunctionEnd
Function un.ReadOptions
 ${NSD_GetState} $Pick1 $Plug
 ${NSD_GetState} $Pick2 $Data
 ${NSD_GetState} $Pick3 $Stats
FunctionEnd
Function MakeDesktop
 IfFileExists "$DESKTOP\$LinkName.lnk" done
 CreateShortCut "$DESKTOP\$LinkName.lnk" "$INSTDIR\${APP}"
 done:
FunctionEnd

!macro Result
 ${If} $0 == 10
  !insertmacro Fail 10 "请使用独立空目录或灵语原安装目录。路径不能是链接、系统目录或游戏目录。"
 ${ElseIf} $0 == 11
  !insertmacro Fail 11 "请自行退出 Deadlock 后重试。"
 ${ElseIf} $0 == 12
  !insertmacro Fail 12 "灵语未正常退出。请从托盘完全退出后重试。"
 ${ElseIf} $0 == 13
  !insertmacro Fail 13 "程序文件校验失败或存在其他文件，已停止以保护原文件。"
 ${ElseIf} $0 == 14
  !insertmacro Fail 14 "无法安全卸载游戏插件。请在插件管理中核对归属、关闭 Steam 后重试，或取消勾选插件。"
 ${ElseIf} $0 == 15
  !insertmacro Fail 15 "无法清理专用证书，请确认 Windows 提示后重试。"
 ${ElseIf} $0 == 20
  MessageBox MB_OK "桌面已安装，旧插件无法自动升级。请到插件管理核对文件状态。" /SD IDOK
 ${ElseIf} $0 == 18
  MessageBox MB_OK "新程序已安装，但旧目录有文件被占用，保留原件。" /SD IDOK
 ${ElseIf} $0 != 0
  !insertmacro Fail 16 "操作未完成，请检查目录权限、可用空间及文件占用。"
 ${EndIf}
!macroend
Section "灵语" Main
 StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Lingua"
 ${If} $Mode == lab
   StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Lingua11-Lab"
 ${EndIf}
 ${If} $Old == ""
   StrCpy $Old $INSTDIR
 ${EndIf}
 SetRegView 32
 ReadRegStr $0 HKLM "${WV}" "pv"
 ${If} $0 == ""
  ReadRegStr $0 HKCU "${WV}" "pv"
 ${EndIf}
 ${If} $0 == ""
 ${OrIf} $0 == "0.0.0.0"
  DetailPrint "从微软安装 WebView2 Runtime，需要联网…"
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "..\release-tools\MicrosoftEdgeWebview2Setup.exe"
  ExecWait '"$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe" /silent /install' $0
  ReadRegStr $0 HKLM "${WV}" "pv"
  ${If} $0 == ""
    ReadRegStr $0 HKCU "${WV}" "pv"
  ${EndIf}
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
   !insertmacro Fail 4 "WebView2 未就绪，请联网重试或从微软官网下载 Evergreen Runtime。https://developer.microsoft.com/microsoft-edge/webview2/"
  ${EndIf}
 ${EndIf}
 SetRegView 64
 InitPluginsDir
 SetOutPath "$PLUGINSDIR\files"
 File /r "payload\*.*"
 WriteUninstaller "$PLUGINSDIR\files\Uninstall.exe"
 ExecWait '"$OUTDIR\runtime\LinguaSupport.exe" link "$DESKTOP\$LinkName.lnk" "$Old\$PreviousApp"' $DesktopLink
 ExecWait '"$OUTDIR\runtime\LinguaSupport.exe" link "$SMPROGRAMS\$LinkName.lnk" "$Old\$PreviousApp"' $1
 ${If} $1 > 1
  !insertmacro Fail 5 "开始菜单中存在不属于本程序的同名快捷方式。请先更名。"
 ${EndIf}
 DetailPrint "正在校验文件和安装位置…"
 ExecWait '"$OUTDIR\runtime\portable-node\node.exe" "$OUTDIR\runtime\manage.cjs" install "$Mode" "$INSTDIR" "$Old"' $0
 !insertmacro Result
 SetOutPath "$INSTDIR"
 CreateShortcut "$SMPROGRAMS\$LinkName.lnk" "$INSTDIR\${APP}"
 ${If} $DesktopLink == 1
   CreateShortcut "$DESKTOP\$LinkName.lnk" "$INSTDIR\${APP}"
 ${ElseIf} $DesktopLink == 0
   Call MakeDesktop
 ${EndIf}
 ${If} $Login == '"$Old\$PreviousApp" --background'
   WriteRegStr HKCU "$RunKey" "LinguaDesktop" '"$INSTDIR\${APP}" --background'
 ${EndIf}
 ${If} $LegacyLogin == '"$Old\$PreviousApp" --background'
   ${If} $Login == ""
   ${OrIf} $Login == '"$Old\$PreviousApp" --background'
     ClearErrors
     WriteRegStr HKCU "$RunKey" "LinguaDesktop" '"$INSTDIR\${APP}" --background'
     ${IfNot} ${Errors}
       DeleteRegValue HKCU "$RunKey" "BabelTowerBridge"
     ${EndIf}
   ${EndIf}
 ${EndIf}
 ${If} $Mode == live
 ${AndIf} $PreviousApp == "lingua-desktop-10.exe"
   ReadRegStr $0 HKCU "${UN}\Lingua10" "InstallLocation"
   ${If} $0 == $Old
     DeleteRegKey HKCU "${UN}\Lingua10"
   ${EndIf}
 ${EndIf}
 WriteRegStr HKCU "$Key" "DisplayName" "$LinkName"
 WriteRegStr HKCU "$Key" "DisplayVersion" "1.2.0"
 WriteRegStr HKCU "$Key" "InstallLocation" "$INSTDIR"
 WriteRegStr HKCU "$Key" "DisplayIcon" "$INSTDIR\${APP}"
 WriteRegStr HKCU "$Key" "UninstallString" '"$INSTDIR\Uninstall.exe"'
 WriteRegStr HKCU "$Key" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
 WriteRegDWORD HKCU "$Key" "NoModify" 1
 ${If} $Mode == live
   ExecWait '"$INSTDIR\runtime\LinguaSupport.exe" migrate' $0
   ${If} $0 != 0
    DetailPrint "专用信任未建立，保留原证书。可在软件设置重试。"
   ${EndIf}
 ${EndIf}
 WriteRegDWORD HKCU "$Key" "EstimatedSize" ${SIZEKB}
 ${If} $Updating == 1
   Exec '"$INSTDIR\${APP}"'
 ${EndIf}
SectionEnd

Section "Uninstall"
 SetOutPath "$TEMP"
 ExecWait '"$INSTDIR\runtime\portable-node\node.exe" "$INSTDIR\runtime\manage.cjs" uninstall "$Mode" "$INSTDIR" "$Old" "$Plug" "$Data" "$Stats"' $0
 !insertmacro Result
 ExecWait '"$INSTDIR\runtime\LinguaSupport.exe" link "$DESKTOP\$LinkName.lnk" "$INSTDIR\${APP}"' $1
 ${If} $1 == 1
  Delete "$DESKTOP\$LinkName.lnk"
 ${EndIf}
 ExecWait '"$INSTDIR\runtime\LinguaSupport.exe" link "$SMPROGRAMS\$LinkName.lnk" "$INSTDIR\${APP}"' $1
 ${If} $1 == 1
  Delete "$SMPROGRAMS\$LinkName.lnk"
 ${EndIf}
 ${If} $Login == '"$INSTDIR\${APP}" --background'
  DeleteRegValue HKCU "$RunKey" "LinguaDesktop"
 ${EndIf}
 ${If} $Data == 1
  ${If} $Mode == lab
   DeleteRegValue HKCU "Software\Lingua\Preview11" "AutoService"
  ${Else}
   DeleteRegValue HKCU "Software\Lingua\Desktop11" "AutoService"
  ${EndIf}
 ${EndIf}
 !include "files.nsh"
 Delete "$INSTDIR\Uninstall.exe"
 RMDir "$INSTDIR"
 DeleteRegKey HKCU "$Key"
SectionEnd


