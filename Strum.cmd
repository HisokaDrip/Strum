@echo off
rem Double-click this file to start Strum.
if not "%~1"=="run" (
  where node >nul 2>nul
  if errorlevel 1 (
    echo Strum needs Node.js, a free program that runs it.
    echo The download page opens now. Install it, then double-click this file again.
    start "" https://nodejs.org/en/download
    pause
    exit /b 1
  )
  start "Strum" /min cmd /c ""%~f0" run"
  exit /b 0
)
cd /d "%~dp0"
node bin\strum.mjs
if errorlevel 1 pause
