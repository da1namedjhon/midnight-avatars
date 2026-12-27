@echo off
rem A double click on this installs what is missing, makes an entry in the start menu, and starts the app. All of it is in setup\start-app.ps1.
title Midnight Avatars
if not exist "%~dp0setup\start-app.ps1" (
  echo This lies there alone. Unpack the whole zip first: right-click it, choose "Extract All", and open this file in the new folder.
  pause
  exit /b 1
)
rem Not left open in this folder, because that may be deleted while the app runs, when the app has got a place of its own.
(
  cd /d "%SystemRoot%"
  "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup\start-app.ps1" -Shortcut -Wait
)
