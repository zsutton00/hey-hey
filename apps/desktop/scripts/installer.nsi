Unicode true
RequestExecutionLevel user
SetCompressor /SOLID lzma

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"

Name "Hey Hey"
OutFile "${INSTALLER}"
InstallDir "$LOCALAPPDATA\Programs\Hey Hey"
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "Hey Hey"
VIAddVersionKey "FileDescription" "Hey Hey Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "CompanyName" "Hey Hey"
VIAddVersionKey "LegalCopyright" "Copyright Hey Hey"

; An update installs beside the current app and swaps the folders, so a failed update leaves the
; installed version untouched. Both names are as long as "Hey Hey", keeping the path budget in
; release-windows.mjs.
!define NEXT_DIR "$LOCALAPPDATA\Programs\HH-next"
!define PREVIOUS_DIR "$LOCALAPPDATA\Programs\HH-prev"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\HeyHey"
!define MUI_FINISHPAGE_RUN "$INSTDIR\Hey Hey.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Open Hey Hey"
!define MUI_ABORTWARNING
!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"

!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

!uninstfinalize '"${NODE}" "${SIGN_SCRIPT}" "%1"' = 0

Var UpdateMode
Var Target
Var PreviousVersion

Function .onInit
  ; Use one owned location. Setup must never replace a running or partial install.
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Hey Hey"
  StrCpy $UpdateMode 0
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/UPDATE" $R1
  ${IfNot} ${Errors}
    ; Only the app starts an update, silently, after it has stopped its workspace. It replaces a
    ; complete install and nothing else.
    ${IfNot} ${Silent}
    ${OrIfNot} ${FileExists} "$INSTDIR\Hey Hey.exe"
      SetErrorLevel 2
      Abort
    ${EndIf}
    StrCpy $UpdateMode 1
    Return
  ${EndIf}
  IfFileExists "$INSTDIR\*.*" 0 done
  MessageBox MB_OK|MB_ICONSTOP "Uninstall the existing Hey Hey app before installing this build. Uninstall keeps your workspace data by default." /SD IDOK
  SetErrorLevel 1
  Abort
done:
FunctionEnd

Function WriteFailed
  MessageBox MB_OK|MB_ICONSTOP "Setup could not finish writing the application files or shortcuts." /SD IDOK
  SetErrorLevel 1
  Abort
FunctionEnd

; The update could not be applied: reopen the version that is still installed, on the same data.
Function ReopenAndFail
  Exec '"$INSTDIR\Hey Hey.exe"'
  SetErrorLevel 1
  Abort
FunctionEnd

; The new version is in place but could not be registered: put the previous version back. If its
; files cannot be moved, both folders are kept and whichever is installed is reopened.
Function RestorePrevious
  ClearErrors
  Rename "$INSTDIR" "${NEXT_DIR}"
  ${IfNot} ${Errors}
    Rename "${PREVIOUS_DIR}" "$INSTDIR"
    ${If} ${Errors}
      Rename "${NEXT_DIR}" "$INSTDIR"
    ${Else}
      RMDir /r "${NEXT_DIR}"
      ${If} $PreviousVersion != ""
        WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "$PreviousVersion"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Call ReopenAndFail
FunctionEnd

; Waits up to a minute for the exiting app to release its files, then swaps the new version in.
Function SwapInstall
  ; The installer's working directory would hold the folders open.
  SetOutPath "$LOCALAPPDATA"
  StrCpy $R2 0
retry:
  ClearErrors
  Rename "$INSTDIR" "${PREVIOUS_DIR}"
  ${If} ${Errors}
    IntOp $R2 $R2 + 1
    ${If} $R2 >= 60
      RMDir /r "${NEXT_DIR}"
      Call ReopenAndFail
    ${EndIf}
    Sleep 1000
    Goto retry
  ${EndIf}
  ClearErrors
  Rename "${NEXT_DIR}" "$INSTDIR"
  ${If} ${Errors}
    Rename "${PREVIOUS_DIR}" "$INSTDIR"
    RMDir /r "${NEXT_DIR}"
    Call ReopenAndFail
  ${EndIf}
FunctionEnd

Section
  SetShellVarContext current
  StrCpy $Target "$INSTDIR"
  ${If} $UpdateMode == 1
    StrCpy $Target "${NEXT_DIR}"
    RMDir /r "${NEXT_DIR}"
    RMDir /r "${PREVIOUS_DIR}"
  ${EndIf}
  ClearErrors
  SetOutPath "$Target"
  WriteUninstaller "$Target\Uninstall Hey Hey.exe"
  File /r "${PAYLOAD}\*"
  ${If} ${Errors}
    ${If} $UpdateMode == 1
      SetOutPath "$LOCALAPPDATA"
      RMDir /r "${NEXT_DIR}"
      Call ReopenAndFail
    ${EndIf}
    Call WriteFailed
  ${EndIf}
  ${If} $UpdateMode == 1
    ReadRegStr $PreviousVersion HKCU "${UNINSTALL_KEY}" "DisplayVersion"
    Call SwapInstall
  ${EndIf}
  ClearErrors
  CreateShortCut "$SMPROGRAMS\Hey Hey.lnk" "$INSTDIR\Hey Hey.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "Hey Hey"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "Publisher" "Hey Hey"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\Hey Hey.exe"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall Hey Hey.exe"'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
  ${If} ${Errors}
    ${If} $UpdateMode == 1
      Call RestorePrevious
    ${EndIf}
    Call WriteFailed
  ${EndIf}
  ${If} $UpdateMode == 1
    ; The update is complete. Reopen it against the same data; startup applies pending
    ; migrations before serving.
    RMDir /r "${PREVIOUS_DIR}"
    Exec '"$INSTDIR\Hey Hey.exe"'
  ${EndIf}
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
