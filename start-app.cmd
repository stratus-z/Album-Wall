@echo off
cd /d "%~dp0"
if exist "dist\Album Wall-win32-x64\Album Wall.exe" (
  start "" "dist\Album Wall-win32-x64\Album Wall.exe"
  exit /b
)
if exist "node_modules\electron\dist\electron.exe" (
  start "" "node_modules\electron\dist\electron.exe" "desktop\main.mjs"
  exit /b
)
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Please install Node.js 22.12 or newer.
  pause
  exit /b 1
)
if not exist ".env" (
  echo .env not found. Please copy .env.example to .env and set PGPASSWORD.
  pause
  exit /b 1
)
echo Starting Album Wall (PostgreSQL 17)... Close this window to stop.
node --env-file-if-exists=.env server.mjs --open
if errorlevel 1 pause
