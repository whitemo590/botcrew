@echo off
setlocal
cd /d "%~dp0"
set "HOST=127.0.0.1"
set "PORT=8787"
if not exist "node_modules\vite" (
  echo Dependencies missing. Run npm ci in the project directory.
  pause
  exit /b 1
)
call npm.cmd run build
if errorlevel 1 (
  pause
  exit /b 1
)
echo Open http://127.0.0.1:8787/#today
echo Keep this window open for scheduled jobs.
call npm.cmd start
pause
