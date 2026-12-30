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
set "CLT_TOKEN="
for /f "usebackq delims=" %%T in (`node companion\process-token.mjs`) do set "CLT_TOKEN=%%T"
if not defined CLT_TOKEN (
  echo [CLT] Could not create or read the local process-control token.
  pause
  exit /b 1
)
title CLT // ORBITAL - Local Companion (process control opt-in)
echo [CLT] Starting the local companion at ws://127.0.0.1:17890
echo       This shortcut enables PROCESS TERMINATION (--allow-process-control).
echo       The same token also unlocks on-demand network diagnostics.
echo       A matching shared token is required. Copy this token into the compatible
echo       wallpaper's companion_token setting:
echo.
echo       %CLT_TOKEN%
echo.
echo       The token is saved in .clt-process-token (ignored by git). Keep it private.
echo       Process termination asks for confirmation; unsaved work may be lost.
echo       Critical Windows processes and the companion itself are protected.
echo       Keep this window open. Close it or press Ctrl+C to stop.
echo       For Windows toast notifications too, run:
echo         node companion\server.mjs --allow-process-control --notifications --token "%CLT_TOKEN%"
node companion\server.mjs --allow-process-control --token "%CLT_TOKEN%"
pause
