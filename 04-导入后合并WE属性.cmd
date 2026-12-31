@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [CLT] Node.js 20+ is required. Install it from https://nodejs.org/ and try again.
  pause
  exit /b 1
)
echo ============================================================
echo  CLT // ORBITAL - add 58 inputs, the optional support note
echo  and 12-language labels to your Wallpaper Engine project.
echo.
echo  BEFORE running this:
echo   1. In Wallpaper Engine editor choose Create Wallpaper and
echo      import:  "%~dp0wallpaper\index.html"
echo   2. Confirm the import, then completely close the editor
echo      with File ^> Quit.
echo   3. Come back here and press any key.
echo ============================================================
pause
node scripts\merge-latest-we-project.mjs
echo.
pause
