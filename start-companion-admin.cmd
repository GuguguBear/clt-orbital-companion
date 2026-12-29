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
title CLT // ORBITAL - Local Companion (Administrator / CPU temperature)
echo [CLT] Requesting administrator approval for real AMD Ryzen CPU temperature.
echo       Windows will show a UAC prompt. Approve it to continue; cancel to change nothing.
echo       The standard shortcut keeps working without elevation.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0companion\start-elevated.ps1"
if errorlevel 1 pause