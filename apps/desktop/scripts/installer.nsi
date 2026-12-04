Unicode true
RequestExecutionLevel user
SetCompressor /SOLID lzma

!include "MUI2.nsh"

Name "Hey Hey"
OutFile "${INSTALLER}"
InstallDir "$LOCALAPPDATA\Programs\Hey Hey"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Hey Hey"
VIAddVersionKey "FileDescription" "Hey Hey Setup"
VIAddVersionKey "FileVersion" "${VERSION}"

!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\HeyHey"
!define MUI_FINISHPAGE_RUN "$INSTDIR\Hey Hey.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Open Hey Hey"
!define MUI_ABORTWARNING

!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

!uninstfinalize '"${NODE}" "${SIGN_SCRIPT}" "%1"' = 0

Function .onInit
  ; Use one owned location. Setup must never replace a running or partial install.
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Hey Hey"
  IfFileExists "$INSTDIR\*.*" 0 done
  MessageBox MB_OK|MB_ICONSTOP "Uninstall the existing Hey Hey app before installing this build. Uninstall keeps your workspace data by default." /SD IDOK
  SetErrorLevel 1
  Abort
done:
FunctionEnd

Section
  ClearErrors
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall Hey Hey.exe"
  File /r "${PAYLOAD}\*"
  CreateShortCut "$SMPROGRAMS\Hey Hey.lnk" "$INSTDIR\Hey Hey.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "Hey Hey"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\Hey Hey.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall Hey Hey.exe"'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
  IfErrors 0 done
  MessageBox MB_OK|MB_ICONSTOP "Setup could not finish writing the application files or shortcuts." /SD IDOK
  SetErrorLevel 1
  Abort
done:
SectionEnd

Function un.onInit
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Hey Hey"
FunctionEnd

Section "Uninstall"
  SetShellVarContext current
  ; Windows refuses to delete a running image. Stop here before touching anything else.
  ClearErrors
  Delete "$INSTDIR\Hey Hey.exe"
  IfErrors failed
  SetOutPath "$LOCALAPPDATA"
  RMDir /r "$INSTDIR"
  IfErrors failed
  Delete "$SMPROGRAMS\Hey Hey.lnk"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
  IfFileExists "$LOCALAPPDATA\HeyHey\." 0 done
  IfSilent done
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also permanently delete your local Hey Hey workspace and settings?" /SD IDNO IDNO done
  ClearErrors
  RMDir /r "$LOCALAPPDATA\HeyHey"
  IfErrors failed done
failed:
  MessageBox MB_OK|MB_ICONSTOP "Hey Hey could not finish uninstalling. Close Hey Hey and any files open in its folders, then try again." /SD IDOK
  SetErrorLevel 1
  Abort
done:
SectionEnd
