@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [CLT] Node.js 20+ is required. Install it from https://nodejs.org/ and try again.
  pause
  exit /b 1
)
if not exist "node_modules\ws" call npm install --no-audit --no-fund
if errorlevel 1 (
  pause
  exit /b 1
)
title CLT // ORBITAL - Local Companion
echo [CLT] Starting the local companion at ws://127.0.0.1:17890
echo       Enable "Connect to local companion" in the wallpaper's settings.
echo       Keep this window open. Close it or press Ctrl+C to stop.
echo       AMD Ryzen CPU temperature requires start-companion-admin.cmd.
node companion\server.mjs
pause