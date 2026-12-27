@echo off
rem A double click on this removes what the app has put on this PC, after it has said what that is and asked. All of it is in setup\start-app.ps1.
title Remove Midnight Avatars
if not exist "%~dp0setup\start-app.ps1" (
  echo This lies there alone. Unpack the whole zip first: right-click it, choose "Extract All", and open this file in the new folder.
  pause
  exit /b 1
)
rem In one block, because this file may lie in a folder that is removed, and so is not read any more after that. Nor is that folder left open.
(
  cd /d "%SystemRoot%"
  "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup\start-app.ps1" -Remove
  if errorlevel 1 (pause & exit /b 1) else (pause & exit /b 0)
)
