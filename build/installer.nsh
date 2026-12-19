!macro customInit
  ; The in-app updater installs silently, so it must still be able to replace
  ; the existing build. Only a user double-clicking the setup gets this notice.
  IfSilent 0 checkExistingInstall
    Goto installerInitDone
  checkExistingInstall:
    IfFileExists "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 installerInitDone
      MessageBox MB_ICONINFORMATION|MB_OK "Thumbnail Studio is already installed. Open it from the Start menu; you do not need to run this installer again."
      Quit
  installerInitDone:
!macroend
