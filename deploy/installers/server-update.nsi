; OpenMeet - server UPDATE for an existing installation (keeps config, data, certificate and services)
Unicode true
ManifestDPIAware true
!include "MUI2.nsh"
!include "LogicLib.nsh"

!define APP "OpenMeet Server Update"
!define VER "1.3.0"
!define REGUN "Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenMeetServer"

Name "${APP} ${VER}"
OutFile "${OUTDIR}\OpenMeet-Server-Update-${VER}.exe"
InstallDir "C:\OpenMeet"
InstallDirRegKey HKLM "${REGUN}" "InstallLocation"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
BrandingText "OpenMeet ${VER}"
ShowInstDetails show
VIProductVersion "1.3.0.0"
VIAddVersionKey /LANG=1033 "ProductName" "${APP}"
VIAddVersionKey /LANG=1033 "CompanyName" "OpenMeet"
VIAddVersionKey /LANG=1033 "LegalCopyright" "OpenMeet"
VIAddVersionKey /LANG=1033 "FileDescription" "OpenMeet server update"
VIAddVersionKey /LANG=1033 "FileVersion" "${VER}"

!define MUI_ICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_DIRECTORYPAGE_TEXT_TOP "Folder where OpenMeet Server is already installed. Settings, database, certificate and services are kept. / مجلد السيرفر المثبت حالياً - الإعدادات والبيانات تبقى كما هي."
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Arabic"

Function .onVerifyInstDir
  IfFileExists "$INSTDIR\bin\node.exe" +2
    Abort
FunctionEnd

Section "Update"
  SetOutPath "$INSTDIR"
  DetailPrint "Stopping OpenMeet services..."
  File "${PKG}\openmeet-setup.exe"
  nsExec::ExecToLog '"$INSTDIR\openmeet-setup.exe" stop -dir "$INSTDIR"'
  Pop $0
  DetailPrint "Updating server and web files..."
  RMDir /r "$INSTDIR\server\src"
  RMDir /r "$INSTDIR\web"
  File /r "${PKG}\payload\server"
  File /r "${PKG}\payload\web"
  File "${ICON}"
  SetOutPath "$INSTDIR\scripts"
  File "${PKG}\*.ps1"
  SetOutPath "$INSTDIR\docs"
  File "${PKG}\ADMIN-GUIDE.md"
  SetOutPath "$INSTDIR"
  DetailPrint "Starting OpenMeet services..."
  nsExec::ExecToLog 'sc.exe start OpenMeet-Media'
  Pop $0
  Sleep 2000
  nsExec::ExecToLog 'sc.exe start OpenMeet-Web'
  Pop $0
  Sleep 6000
  CreateDirectory "$SMPROGRAMS\OpenMeet Server"
  CreateShortcut "$SMPROGRAMS\OpenMeet Server\Diagnostics.lnk" "$SYSDIR\cmd.exe" '/k ""$INSTDIR\openmeet-setup.exe" doctor -dir "$INSTDIR""' "$INSTDIR\icon.ico"
  ReadRegStr $1 HKLM "${REGUN}" "DisplayName"
  ${If} $1 != ""
    WriteRegStr HKLM "${REGUN}" "DisplayVersion" "${VER}"
  ${EndIf}
  DetailPrint "Checking that the server answers..."
  nsExec::ExecToLog '"$INSTDIR\openmeet-setup.exe" doctor -dir "$INSTDIR"'
  Pop $0
  DetailPrint "Update finished. Press Ctrl+F5 in the browser to load the new design."
SectionEnd
