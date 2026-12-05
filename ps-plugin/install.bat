@echo off
setlocal
rem Qingframe PS panel - installer launcher.
rem Runs tools\install.ps1 with ExecutionPolicy Bypass so users do not need to
rem change any system settings. Everything stays in the user profile.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\install.ps1" %*
echo.
pause
