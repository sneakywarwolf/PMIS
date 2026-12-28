; Always install for the current user: no "who should this be installed for" page, no administrator prompt.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro customWelcomePage
  !define MUI_WELCOMEPAGE_TEXT "PMIS is installed for your Windows account only.$\r$\n$\r$\nIt unpacks about 1 GB, which can take several minutes. Keep at least 3 GB free on drive C:."
  !insertMacro MUI_PAGE_WELCOME
!macroend
