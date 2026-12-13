; OpenMeet - server installer for Windows Server 2025 (runs openmeet-setup.exe)
Unicode true
ManifestDPIAware true
!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"

!define APP "OpenMeet Server"
!define VER "1.3.0"
!define REGUN "Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenMeetServer"

Name "${APP}"
OutFile "${OUTDIR}\OpenMeet-Server-Setup-${VER}.exe"
InstallDir "C:\OpenMeet"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
SetCompressorDictSize 64
BrandingText "OpenMeet Server ${VER}"
ShowInstDetails show
VIProductVersion "1.3.0.0"
VIAddVersionKey /LANG=1033 "ProductName" "${APP}"
VIAddVersionKey /LANG=1033 "CompanyName" "OpenMeet"
VIAddVersionKey /LANG=1033 "LegalCopyright" "OpenMeet"
VIAddVersionKey /LANG=1033 "FileDescription" "OpenMeet server setup"
VIAddVersionKey /LANG=1033 "FileVersion" "${VER}"

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_LINK "Open OpenMeet / فتح النظام"
!define MUI_FINISHPAGE_LINK_LOCATION "$Url"

Var HostName
Var AdminUser
Var AdminPass
Var PfxPath
Var PfxPass
Var Port
Var hPort
Var Url
Var hHost
Var hUser
Var hPass
Var hPfx
Var hPfxPass

!insertmacro MUI_PAGE_WELCOME
Page custom SettingsPage SettingsLeave
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Arabic"

Function .onInit
  StrCpy $AdminUser "admin"
  StrCpy $Port "443"
  ReadEnvStr $0 COMPUTERNAME
  ReadEnvStr $1 USERDNSDOMAIN
  ${If} $1 != ""
    StrCpy $HostName "$0.$1"
  ${Else}
    StrCpy $HostName $0
  ${EndIf}
FunctionEnd

Function SettingsPage
  !insertmacro MUI_HEADER_TEXT "Server settings / إعدادات الخادم" "Address, first administrator and HTTPS certificate"
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 78% 10u "Server DNS name (users open https://<name>) / اسم الخادم:"
  Pop $0
  ${NSD_CreateLabel} 82% 0 18% 10u "HTTPS port / المنفذ:"
  Pop $0
  ${NSD_CreateText} 0 11u 78% 12u "$HostName"
  Pop $hHost
  ${NSD_CreateNumber} 82% 11u 18% 12u "$Port"
  Pop $hPort
  ${NSD_CreateLabel} 0 28u 48% 10u "Administrator user / اسم المدير:"
  Pop $0
  ${NSD_CreateText} 0 39u 48% 12u "$AdminUser"
  Pop $hUser
  ${NSD_CreateLabel} 52% 28u 48% 10u "Admin password (min 8) / كلمة المرور:"
  Pop $0
  ${NSD_CreatePassword} 52% 39u 48% 12u ""
  Pop $hPass
  ${NSD_CreateLabel} 0 58u 100% 10u "Certificate .pfx from your internal CA (optional - empty = self-signed) / الشهادة:"
  Pop $0
  ${NSD_CreateFileRequest} 0 69u 80% 12u ""
  Pop $hPfx
  ${NSD_CreateBrowseButton} 82% 69u 18% 12u "..."
  Pop $0
  ${NSD_OnClick} $0 BrowsePfx
  ${NSD_CreateLabel} 0 86u 100% 10u "Certificate password / كلمة مرور الشهادة:"
  Pop $0
  ${NSD_CreatePassword} 0 97u 48% 12u ""
  Pop $hPfxPass
  ${NSD_CreateLabel} 0 116u 100% 24u "Opens the firewall (80, HTTPS port, 7881/TCP, 3478 and 30000-60000/UDP), installs and starts two automatic Windows services (OpenMeet-Web, OpenMeet-Media). If port 443 is used by IIS, choose another port such as 8443."
  Pop $0
  nsDialogs::Show
FunctionEnd

Function BrowsePfx
  nsDialogs::SelectFileDialog open "" "PFX certificate|*.pfx;*.p12"
  Pop $0
  ${If} $0 != ""
    ${NSD_SetText} $hPfx $0
  ${EndIf}
FunctionEnd

Function SettingsLeave
  ${NSD_GetText} $hHost $HostName
  ${NSD_GetText} $hPort $Port
  ${NSD_GetText} $hUser $AdminUser
  ${NSD_GetText} $hPass $AdminPass
  ${NSD_GetText} $hPfx $PfxPath
  ${NSD_GetText} $hPfxPass $PfxPass
  ${If} $HostName == ""
    MessageBox MB_ICONEXCLAMATION "Server name is required."
    Abort
  ${EndIf}
  ${If} $Port < 1
  ${OrIf} $Port > 65535
    MessageBox MB_ICONEXCLAMATION "Invalid HTTPS port."
    Abort
  ${EndIf}
  ${If} $Port == 443
    StrCpy $Url "https://$HostName/"
  ${Else}
    StrCpy $Url "https://$HostName:$Port/"
  ${EndIf}
  StrLen $0 $AdminPass
  ${If} $0 < 8
    MessageBox MB_ICONEXCLAMATION "Administrator password must be at least 8 characters."
    Abort
  ${EndIf}
  ${If} $PfxPath != ""
  ${AndIfNot} ${FileExists} $PfxPath
    MessageBox MB_ICONEXCLAMATION "Certificate file not found."
    Abort
  ${EndIf}
FunctionEnd

Section "OpenMeet Server" SecMain
  SetOutPath "$INSTDIR"
  File "${PKG}\openmeet-setup.exe"
  ${If} ${FileExists} "$INSTDIR\services\openmeet-service.exe"
    DetailPrint "Stopping the running services before upgrading..."
    nsExec::ExecToLog '"$INSTDIR\openmeet-setup.exe" stop -dir "$INSTDIR"'
    Pop $1
  ${EndIf}
  DetailPrint "Copying files..."
  File /r "${PKG}\payload\*"
  File "${ICON}"
  SetOutPath "$INSTDIR\scripts"
  File "${PKG}\*.ps1"
  SetOutPath "$INSTDIR\docs"
  File "${PKG}\ADMIN-GUIDE.md"
  File "${PKG}\README.md"
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall-Server.exe"

  ; secrets go through environment variables, not the command line
  System::Call 'Kernel32::SetEnvironmentVariable(t "OM_ADMIN_PASSWORD", t "$AdminPass")'
  System::Call 'Kernel32::SetEnvironmentVariable(t "OM_PFX_PASSWORD", t "$PfxPass")'
  StrCpy $0 ""
  ${If} $PfxPath != ""
    StrCpy $0 '-pfx "$PfxPath"'
  ${EndIf}
  DetailPrint "Configuring certificate, firewall and Windows services, then starting them..."
  nsExec::ExecToLog '"$INSTDIR\openmeet-setup.exe" install -dir "$INSTDIR" -host "$HostName" -port $Port -admin "$AdminUser" $0'
  Pop $1
  System::Call 'Kernel32::SetEnvironmentVariable(t "OM_ADMIN_PASSWORD", i 0)'
  System::Call 'Kernel32::SetEnvironmentVariable(t "OM_PFX_PASSWORD", i 0)'

  CreateDirectory "$SMPROGRAMS\OpenMeet Server"
  WriteINIStr "$SMPROGRAMS\OpenMeet Server\OpenMeet (web).url" "InternetShortcut" "URL" "$Url"
  CreateShortcut "$SMPROGRAMS\OpenMeet Server\Diagnostics.lnk" "$SYSDIR\cmd.exe" '/k ""$INSTDIR\openmeet-setup.exe" doctor -dir "$INSTDIR""' "$INSTDIR\icon.ico"
  CreateShortcut "$SMPROGRAMS\OpenMeet Server\Configuration folder.lnk" "$INSTDIR\config"
  CreateShortcut "$SMPROGRAMS\OpenMeet Server\Logs.lnk" "$INSTDIR\logs"
  WriteRegStr HKLM "${REGUN}" "DisplayName" "${APP}"
  WriteRegStr HKLM "${REGUN}" "DisplayVersion" "${VER}"
  WriteRegStr HKLM "${REGUN}" "Publisher" "OpenMeet"
  WriteRegStr HKLM "${REGUN}" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKLM "${REGUN}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${REGUN}" "UninstallString" '"$INSTDIR\Uninstall-Server.exe"'
  WriteRegDWORD HKLM "${REGUN}" "NoModify" 1
  WriteRegDWORD HKLM "${REGUN}" "NoRepair" 1

  ${If} $1 != 0
    MessageBox MB_ICONSTOP "The server did not start (code $1).$\r$\nThe reason is shown in the details above and in $INSTDIR\logs\setup.log.$\r$\nAfter fixing it, run 'Diagnostics' from the Start menu or re-run this setup."
    DetailPrint "Setup finished with errors - see $INSTDIR\logs\setup.log"
  ${Else}
    DetailPrint "Done. OpenMeet is running: $Url"
  ${EndIf}
SectionEnd

Section "Uninstall"
  ; keeps config\ data\ logs\ (database and uploads) - delete them manually if no longer needed
  nsExec::ExecToLog '"$INSTDIR\openmeet-setup.exe" uninstall -dir "$INSTDIR"'
  Pop $0
  RMDir /r "$SMPROGRAMS\OpenMeet Server"
  DeleteRegKey HKLM "${REGUN}"
  RMDir /r "$INSTDIR\scripts"
  RMDir /r "$INSTDIR\docs"
  Delete "$INSTDIR\OpenMeet-Certificate.cer"
  Delete "$INSTDIR\icon.ico"
  Delete "$INSTDIR\openmeet-setup.exe"
  Delete "$INSTDIR\Uninstall-Server.exe"
SectionEnd
