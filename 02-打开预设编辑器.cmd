@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [CLT] Node.js 20+ is required. Install it from https://nodejs.org/ and try again.
  pause
  exit /b 1
)
if not exist "node_modules" call npm install --no-audit --no-fund
if errorlevel 1 (
  pause
  exit /b 1
)
if not exist "studio\index.html" call npm run build
if errorlevel 1 (
  pause
  exit /b 1
)
echo [CLT] Starting Preset Studio. Your browser will open automatically.
echo       Keep this window open while editing. Press Ctrl+C to stop.
node scripts\serve.mjs --open
pause
