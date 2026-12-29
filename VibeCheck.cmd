@echo off
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
if not exist "dist\index.html" (
  echo [VibeCheck] Building frontend...
  call npm.cmd run build
)
if not exist "dist-server\index.cjs" (
  echo [VibeCheck] Building backend bundle...
  call npm.cmd run build:server
)
if not exist "desktop-win\bin\Release\net48\VibeCheck.exe" (
  where dotnet >nul 2>nul
  if not errorlevel 1 (
    echo [VibeCheck] Building lightweight WebView2 desktop shell...
    dotnet build desktop-win\VibeCheck.csproj -c Release -o desktop-win\bin\Release\net48
  )
)
if exist "desktop-win\bin\Release\net48\VibeCheck.exe" (
  start "" "desktop-win\bin\Release\net48\VibeCheck.exe"
) else (
  start "" "node_modules\electron\dist\electron.exe" .
)
