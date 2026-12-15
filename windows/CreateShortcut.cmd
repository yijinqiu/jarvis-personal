@echo off
setlocal DisableDelayedExpansion
"%SystemRoot%\System32\cscript.exe" //NoLogo "%~dp0Shortcut.js"
if errorlevel 1 (
    echo Could not create the shortcut. You can open https://relay.example.com/jarvis/ in Edge.
    pause
    exit /b 1
)
exit /b 0
