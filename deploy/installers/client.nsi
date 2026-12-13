; OpenMeet - Windows 10/11 client installer
; Silent install for GPO/SCCM:  OpenMeet-Setup-1.3.0.exe /S /SERVER=https://meet.example.local
Unicode true
ManifestDPIAware true
!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

!define APP "OpenMeet"
!define VER "1.3.0"
!define REGUN "Software\Microsoft\Windows\CurrentVersion\Uninstall\OpenMeet"
!ifndef SRC
  !define SRC "."
!endif

Name "${APP}"
OutFile "${OUTDIR}\OpenMeet-Setup-${VER}.exe"
InstallDir "$PROGRAMFILES64\OpenMeet"
InstallDirRegKey HKLM "Software\OpenMeet" "InstallDir"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
BrandingText "OpenMeet ${VER}"
VIProductVersion "1.3.0.0"
VIAddVersionKey /LANG=1033 "ProductName" "${APP}"
VIAddVersionKey /LANG=1033 "CompanyName" "OpenMeet"
VIAddVersionKey /LANG=1033 "FileDescription" "OpenMeet client setup"
VIAddVersionKey /LANG=1033 "FileVersion" "${VER}"

!define MUI_ICON "${SRC}\icon.ico"
!define MUI_UNICON "${SRC}\icon.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\OpenMeet.exe"

Var ServerUrl
Var ServerField

!insertmacro MUI_PAGE_WELCOME
Page custom ServerPage ServerPageLeave
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "Arabic"
!insertmacro MUI_LANGUAGE "English"

LangString SrvTitle ${LANG_ARABIC} "عنوان الخادم"
LangString SrvTitle ${LANG_ENGLISH} "Server address"
LangString SrvSub ${LANG_ARABIC} "أدخل عنوان خادم OpenMeet الخاص بمؤسستك"
LangString SrvSub ${LANG_ENGLISH} "Enter your OpenMeet server address"
LangString SrvBad ${LANG_ARABIC} "يجب أن يبدأ العنوان بـ https://"
LangString SrvBad ${LANG_ENGLISH} "The address must start with https://"

Function .onInit
  !insertmacro MUI_LANGDLL_DISPLAY
  StrCpy $ServerUrl "https://meet.example.local"
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/SERVER=" $1
  ${IfNot} ${Errors}
    StrCpy $ServerUrl $1
  ${EndIf}
FunctionEnd

Function ServerPage
  !insertmacro MUI_HEADER_TEXT "$(SrvTitle)" "$(SrvSub)"
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateLabel} 0 0 100% 20u "$(SrvSub):"
  Pop $0
  ${NSD_CreateText} 0 24u 100% 13u "$ServerUrl"
  Pop $ServerField
  nsDialogs::Show
FunctionEnd

Function ServerPageLeave
  ${NSD_GetText} $ServerField $ServerUrl
  StrCpy $0 $ServerUrl 8
  ${If} $0 != "https://"
    StrCpy $0 $ServerUrl 7
    ${If} $0 != "http://"
      MessageBox MB_ICONEXCLAMATION "$(SrvBad)"
      Abort
    ${EndIf}
  ${EndIf}
FunctionEnd

Section "OpenMeet" SecMain
  SetShellVarContext all
  SetOutPath "$INSTDIR"
  ExecWait 'taskkill /F /IM OpenMeet.exe' $0
  File "${SRC}\OpenMeet.exe"
  File "${SRC}\icon.ico"
  FileOpen $0 "$INSTDIR\config.json" w
  FileWrite $0 '{ "serverUrl": "$ServerUrl" }'
  FileClose $0

  CreateShortcut "$DESKTOP\OpenMeet.lnk" "$INSTDIR\OpenMeet.exe" "" "$INSTDIR\icon.ico"
  CreateDirectory "$SMPROGRAMS\OpenMeet"
  CreateShortcut "$SMPROGRAMS\OpenMeet\OpenMeet.lnk" "$INSTDIR\OpenMeet.exe" "" "$INSTDIR\icon.ico"
  CreateShortcut "$SMPROGRAMS\OpenMeet\Uninstall.lnk" "$INSTDIR\Uninstall.exe"

  ; openmeet://join/123-456-789 links open the app
  WriteRegStr HKLM "Software\Classes\openmeet" "" "URL:OpenMeet"
  WriteRegStr HKLM "Software\Classes\openmeet" "URL Protocol" ""
  WriteRegStr HKLM "Software\Classes\openmeet\DefaultIcon" "" "$INSTDIR\icon.ico"
  WriteRegStr HKLM "Software\Classes\openmeet\shell\open\command" "" '"$INSTDIR\OpenMeet.exe" "%1"'

  WriteRegStr HKLM "Software\OpenMeet" "InstallDir" "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKLM "${REGUN}" "DisplayName" "${APP}"
  WriteRegStr HKLM "${REGUN}" "DisplayVersion" "${VER}"
  WriteRegStr HKLM "${REGUN}" "Publisher" "OpenMeet"
  WriteRegStr HKLM "${REGUN}" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKLM "${REGUN}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKLM "${REGUN}" "NoModify" 1
  WriteRegDWORD HKLM "${REGUN}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  SetShellVarContext all
  ExecWait 'taskkill /F /IM OpenMeet.exe' $0
  Delete "$DESKTOP\OpenMeet.lnk"
  RMDir /r "$SMPROGRAMS\OpenMeet"
  DeleteRegKey HKLM "Software\Classes\openmeet"
  DeleteRegKey HKLM "Software\OpenMeet"
  DeleteRegKey HKLM "${REGUN}"
  Delete "$INSTDIR\OpenMeet.exe"
  Delete "$INSTDIR\icon.ico"
  Delete "$INSTDIR\config.json"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
