@echo off
title AI Video Captions - Cache Cleaner
for %%I in ("%~dp0..") do set "ROOT=%%~fI"

echo ================================================================
echo             AI Video Captions - Cache & Temp Cleaner
echo ================================================================
echo.

echo Cleaning temporary files and build caches...

if exist "%ROOT%\frontend\.next" (
    echo Deleting frontend\.next build cache...
    rmdir /s /q "%ROOT%\frontend\.next"
)

if exist "%ROOT%\backend\data\temp" (
    echo Deleting backend\data\temp...
    rmdir /s /q "%ROOT%\backend\data\temp"
    mkdir "%ROOT%\backend\data\temp"
)

if exist "%ROOT%\backend\.pytest_cache" (
    rmdir /s /q "%ROOT%\backend\.pytest_cache"
)

for /d /r "%ROOT%\backend" %%d in (__pycache__) do (
    if exist "%%d" rmdir /s /q "%%d"
)

echo.
echo ================================================================
echo [SUCCESS] All cache and temporary files cleared successfully!
echo ================================================================
pause
