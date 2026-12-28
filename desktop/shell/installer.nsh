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
!macroend
