@echo off
setlocal
rem Qingframe PS panel - uninstaller launcher.
rem Removes the extension folder only; PlayerDebugMode is left untouched
rem because other unsigned panels may rely on it.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\uninstall.ps1" %*
echo.
pause
