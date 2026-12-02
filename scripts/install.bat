@echo off
setlocal enabledelayedexpansion

for %%I in ("%~dp0..") do set "ROOT=%%~fI"

echo ==============================================================================
echo           AI Video Caption Generator - 1-Click Installation Setup
echo ==============================================================================
echo.

:: 1. Check Node.js
node --version >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js is not installed or not in PATH!
    echo Please install Node.js 20+ from https://nodejs.org/.
    if /i "%~1" NEQ "--no-pause" pause
    exit /b 1
)
echo [OK] Node.js detected.

:: 2. Ensure FFmpeg is available (PATH or bundled tools\ffmpeg\bin)
where ffmpeg >nul 2>&1
if errorlevel 1 (
    if not exist "%ROOT%\tools\ffmpeg\bin\ffmpeg.exe" (
        echo [NOTICE] FFmpeg not found. Downloading standalone FFmpeg...
        call "%ROOT%\tools\download-ffmpeg.bat" --no-pause
        if errorlevel 1 (
            echo [WARNING] FFmpeg download failed. Please install FFmpeg manually before processing videos.
        )
    ) else (
        echo [OK] Bundled FFmpeg detected.
    )
) else (
    echo [OK] System FFmpeg detected.
)

:: 3. Setup Backend Environment (prefer Python 3.11/3.12/3.13 for faster-whisper & onnxruntime wheel support)
echo.
echo [1/3] Setting up Python virtual environment and backend dependencies...
pushd "%ROOT%\backend"
if not exist ".env" (
    if exist ".env.example" copy ".env.example" ".env" >nul
)

set "VENV_CREATED=0"
if not exist ".venv" (
    where uv >nul 2>&1
    if not errorlevel 1 (
        echo [INFO] Creating isolated Python 3.12 virtual environment via uv...
        uv venv --python 3.12 --seed .venv
        if not errorlevel 1 set "VENV_CREATED=1"
    )
    if "!VENV_CREATED!"=="0" (
        py -3.12 -m venv .venv >nul 2>&1
        if not errorlevel 1 set "VENV_CREATED=1"
    )
    if "!VENV_CREATED!"=="0" (
        py -3.11 -m venv .venv >nul 2>&1
        if not errorlevel 1 set "VENV_CREATED=1"
    )
    if "!VENV_CREATED!"=="0" (
        py -3.13 -m venv .venv >nul 2>&1
        if not errorlevel 1 set "VENV_CREATED=1"
    )
    if "!VENV_CREATED!"=="0" (
        python --version >nul 2>&1
        if errorlevel 1 (
            echo [ERROR] Python 3.11-3.13 or uv is required!
            popd
            if /i "%~1" NEQ "--no-pause" pause
            exit /b 1
        )
        python -m venv .venv
    )
)

call ".venv\Scripts\activate.bat"
where uv >nul 2>&1
if not errorlevel 1 (
    uv pip install -r requirements.txt
) else (
    python -m pip install --upgrade pip --quiet
    pip install -r requirements.txt
)
if errorlevel 1 (
    echo [ERROR] Failed to install backend Python packages.
    echo [HINT] faster-whisper/onnxruntime requires Python 3.10-3.13. Install uv or Python 3.12.
    popd
    if /i "%~1" NEQ "--no-pause" pause
    exit /b 1
)
popd
echo [OK] Backend dependencies installed successfully!

:: 4. Setup Frontend Environment
echo.
echo [2/3] Setting up Next.js frontend dependencies...
pushd "%ROOT%\frontend"
if not exist ".env" (
    if exist ".env.example" copy ".env.example" ".env" >nul
)
call npm.cmd install
if errorlevel 1 (
    echo [ERROR] Failed to install frontend npm packages.
    popd
    if /i "%~1" NEQ "--no-pause" pause
    exit /b 1
)
echo [OK] Frontend dependencies installed!

:: 5. Initialize Prisma Database
echo.
echo [3/3] Initializing local SQLite database...
call npx.cmd prisma generate
set "DATABASE_URL=file:./data/captions.db"
call npx.cmd prisma db push --skip-generate
if errorlevel 1 (
    echo [ERROR] Failed to initialize SQLite database.
    popd
    if /i "%~1" NEQ "--no-pause" pause
    exit /b 1
)
popd
echo [OK] Database schema initialized!

echo.
echo ==============================================================================
echo   [SUCCESS] Setup Completed! Double-click "AI Video Captions" to launch.
echo ==============================================================================
echo.
if /i "%~1" NEQ "--no-pause" pause
