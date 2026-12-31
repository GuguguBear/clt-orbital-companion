@echo off
setlocal
cd /d "%~dp0"
rem Launch the installed native companion launcher without keeping a console open.
if not exist "%LOCALAPPDATA%\CLT-ORBITAL\bin\clt-backend.exe" (
  echo The CLT Rust backend is not installed yet.
  echo From this folder run: npm run rust:build ^&^& npm run rust:install
  pause
  exit /b 1
)
wscript.exe //B //NoLogo "%~dp003-启动完整功能伴侣-托盘.vbs"
exit /b 0
