@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-BlurOrganizer.ps1" %*
if errorlevel 1 (
  echo.
  echo Launcher exited with an error.
  pause
)
