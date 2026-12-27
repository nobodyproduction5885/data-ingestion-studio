@echo off
setlocal
cd /d "%~dp0"
set "URL=http://127.0.0.1:8765/"

echo.
echo LLM Data Infusion Studio - zero-install build
echo Opening %URL%
echo Keep this window open while using the app.
echo Press Ctrl+C to stop the local server.
echo.

where py >nul 2>nul
if %errorlevel%==0 (
  py scripts\run_standalone.py
  exit /b %errorlevel%
)

where python >nul 2>nul
if %errorlevel%==0 (
  python scripts\run_standalone.py
  exit /b %errorlevel%
)

echo Python was not found on PATH.
echo You can still try opening standalone\index.html directly in Edge or Chrome.
pause
exit /b 1
