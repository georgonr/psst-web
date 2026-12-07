; PSST (R-2701-UX): included by electron-builder into the per-user NSIS installer (nsis.include default).
; Before installing, remove the installs of the old Windows packages once, so that only one psst remains:
;   - the per-machine MSI of b38-b42 (C:\Program Files\psst, UpgradeCode {C43E4AE6-6036-5295-8D87-CC089C9A27E3}),
;     uninstalled with REBOOT=ReallySuppress after psst was closed (one UAC prompt, the MSI was installed as admin);
;   - the Squirrel setup.exe of b38-b42 (%LOCALAPPDATA%\psst, CI artifact only).
; Chats and keys live in %APPDATA%\psst and are not touched. The log is %TEMP%\psst-install-migrate.log.
!macro customInit
  InitPluginsDir
  File "/oname=$PLUGINSDIR\psst-migrate.ps1" "${BUILD_RESOURCES_DIR}\psst-migrate.ps1"
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\psst-migrate.ps1" -InstDir "$INSTDIR"'
  Pop $0
  DetailPrint "psst: old installs checked ($0)"
!macroend
