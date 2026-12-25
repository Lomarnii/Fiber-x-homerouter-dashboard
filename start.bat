@echo off
setlocal
REM Double-click to start the HomeNetwork dashboard. Keep this window open.
cd /d "%~dp0"
if errorlevel 1 (
  echo Could not open the HomeNetwork folder.
  pause
  exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js v22.9 or newer is required. Install it from https://nodejs.org
  pause
  exit /b 1
)

node -e "const [major,minor]=process.versions.node.split('.').map(Number);process.exit(major>22||(major===22&&minor>=9)?0:1)" >nul 2>nul
if errorlevel 1 (
  echo Node.js v22.9 or newer is required. Update Node.js from https://nodejs.org
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo npm was not found. Reinstall Node.js from https://nodejs.org and try again.
  pause
  exit /b 1
)

if not exist "web\node_modules\next" (
  echo Installing dashboard dependencies...
  pushd web
  call npm ci
  if errorlevel 1 (
    popd
    echo Dependency installation failed.
    pause
    exit /b 1
  )
  popd
)

if not exist "web\out\index.html" (
  echo Building the dashboard for the first time...
  pushd web
  call npm run build:static
  if errorlevel 1 (
    popd
    echo Dashboard build failed.
    pause
    exit /b 1
  )
  popd
)

echo Starting HomeNetwork. Keep this window open.
start "" http://localhost:4000
call npm start
if errorlevel 1 echo HomeNetwork stopped with an error.
pause
