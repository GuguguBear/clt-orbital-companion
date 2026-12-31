@echo off
setlocal
cd /d "%~dp0"
if not exist "wallpaper\index.html" (
  echo [CLT] wallpaper\index.html was not found. Run "npm run build" first.
  pause
  exit /b 1
)
start "" "%~dp0wallpaper\index.html"
