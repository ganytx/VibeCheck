@echo off
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
if not exist "dist\index.html" (
  echo [VibeCheck] Building desktop UI...
  call npm.cmd run build
)
start "" "node_modules\electron\dist\electron.exe" .
