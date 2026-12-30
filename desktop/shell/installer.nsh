; Always install for the current user: no "who should this be installed for" page, no administrator prompt.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TEXT "PMIS is installed for your Windows account only.$\r$\n$\r$\nIt unpacks about 1 GB, which can take several minutes. Keep at least 3 GB free on drive C:."
  !insertMacro MUI_PAGE_WELCOME
!macroend

; Unpacking needs room in the Temp folder as well as for the program; running out half way gives an unreadable error.
!include FileFunc.nsh
!macro customInit
  ${GetRoot} "$TEMP" $R0
  ${DriveSpace} "$R0\" "/D=F /S=M" $R1
  ${If} $R1 < 3000
    MessageBox MB_OK|MB_ICONSTOP "PMIS needs about 3 GB free on drive $R0 to install, and only $R1 MB is free. Free some space, then run the installer again." /SD IDOK
    Abort
  ${EndIf}
  ; An update runs silently, for minutes: without this there is nothing on screen and PMIS looks as if it had crashed.
  ${If} ${isUpdated}
    ${If} ${isForceRun}
      Banner::show /NOUNLOAD "Installing the PMIS update. This takes a few minutes; PMIS opens by itself."
    ${Else}
      Banner::show /NOUNLOAD "Installing the PMIS update. This takes a few minutes."
    ${EndIf}
  ${EndIf}
!macroend

!macro customInstall
  ${If} ${isUpdated}
    Banner::destroy
  ${EndIf}
!macroend

; Uninstalling keeps the data unless the user says otherwise, or passes --delete-app-data. An update and a repair install
; run this same uninstaller, silently: nothing is ever deleted then. Silent uninstalls answer "No".
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ClearErrors
    ${GetParameters} $R0
    ${GetOptions} $R0 "--delete-app-data" $R1
    ${If} ${Errors}
      MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "Also delete all PMIS data of this Windows account?$\r$\n$\r$\nProjects, findings, evidence, reports, templates and settings in $LOCALAPPDATA\PMIS are removed for good. Only a backup file saved elsewhere can bring them back.$\r$\n$\r$\nChoose No to keep them for a later installation." /SD IDNO IDNO pmis_keep_data
    ${EndIf}
    RMDir /r "$LOCALAPPDATA\PMIS"
    RMDir /r "$APPDATA\PMIS"
    RMDir /r "$APPDATA\pmis-desktop"
    ${If} ${FileExists} "$LOCALAPPDATA\PMIS\*.*"
      MessageBox MB_OK|MB_ICONEXCLAMATION "Some PMIS data could not be removed. Delete the folder $LOCALAPPDATA\PMIS by hand." /SD IDOK
    ${EndIf}
    pmis_keep_data:
  ${endIf}
!macroend
