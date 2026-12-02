@echo off
setlocal enabledelayedexpansion

for %%I in ("%~dp0..") do set "ROOT=%%~fI"

echo ==============================================================================
echo           AI Video Caption Generator - 1-Click Master Launcher
echo ==============================================================================
echo.

if not exist "%ROOT%\backend\.venv" (
    echo [NOTICE] First-time setup detected. Running automatic installation...
    call "%~dp0install.bat" --no-pause
    if errorlevel 1 (
        pause
        exit /b 1
    )
)

if not exist "%ROOT%\frontend\node_modules" (
    echo [NOTICE] Frontend packages missing. Installing...
    pushd "%ROOT%\frontend"
    call npm.cmd install
    call npx.cmd prisma generate
    set "DATABASE_URL=file:./data/captions.db"
    call npx.cmd prisma db push --skip-generate
    popd
)

if not exist "%ROOT%\frontend\prisma\data\captions.db" (
    pushd "%ROOT%\frontend"
    set "DATABASE_URL=file:./data/captions.db"
    call npx.cmd prisma db push --skip-generate >nul 2>&1
    popd
)

echo [1/2] Starting Python Backend on http://localhost:5000...
start "AI Captions - Backend API" /D "%ROOT%\backend" cmd /k "call .venv\Scripts\activate.bat && python app.py"

echo [2/2] Starting Next.js Frontend on http://localhost:3000...
start "AI Captions - Frontend Web" /D "%ROOT%\frontend" cmd /k "set DATABASE_URL=file:./data/captions.db && npm.cmd run dev"

timeout /t 4 >nul
start "" "http://localhost:3000"

echo.
echo ==============================================================================
echo   [SUCCESS] Both servers are up and running!
echo   Frontend: http://localhost:3000
echo   Backend:  http://localhost:5000
echo ==============================================================================
echo.
