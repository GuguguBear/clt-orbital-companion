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
title CLT // ORBITAL - Full Local Companion launcher
echo ============================================================
echo  CLT // ORBITAL - FULL local companion
echo.
echo  One launcher, all current companion features:
echo    - real Windows telemetry
echo    - CPU temperature attempt (administrator / AMD Ryzen SDK)
echo    - new Windows toast notifications
echo    - media/volume controls
echo    - protected process termination (token required)
echo    - on-demand network diagnostics (token required)
echo.
echo  Windows will show a UAC prompt. Approve it to continue.
echo  The companion binds only to 127.0.0.1:17890 and prints the
echo  shared token inside the elevated window for the wallpaper setup.
echo  Keep that window open; close it or press Ctrl+C to stop.
echo ============================================================
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0companion\start-elevated.ps1"
if errorlevel 1 pause
