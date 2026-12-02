@echo off
title Download FFmpeg for AI Video Captions
echo ===================================================
echo Checking / Downloading FFmpeg for Video Captions...
echo ===================================================

set "TARGET_DIR=%~dp0ffmpeg\bin"
if exist "%TARGET_DIR%\ffmpeg.exe" (
    if exist "%TARGET_DIR%\ffprobe.exe" (
        echo [OK] FFmpeg is already installed in "%TARGET_DIR%".
        if /i "%~1" NEQ "--no-pause" pause
        exit /b 0
    )
)

echo Downloading standalone FFmpeg Essentials...
powershell -NoProfile -ExecutionPolicy Bypass -Command "& { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; $zip = Join-Path $env:TEMP 'ffmpeg.zip'; $extract = Join-Path $env:TEMP 'ffmpeg_temp'; $dest = '%~dp0ffmpeg'; Invoke-WebRequest -Uri 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip' -OutFile $zip; Expand-Archive -Path $zip -DestinationPath $extract -Force; New-Item -ItemType Directory -Force -Path (Join-Path $dest 'bin') | Out-Null; Copy-Item -Path (Join-Path $extract '*\bin\*') -Destination (Join-Path $dest 'bin') -Force; Remove-Item -Recurse -Force $extract, $zip; Write-Output 'FFmpeg downloaded successfully.' }"

if exist "%TARGET_DIR%\ffmpeg.exe" (
    echo ===================================================
    echo [OK] FFmpeg successfully installed to "%TARGET_DIR%"!
    echo ===================================================
    if /i "%~1" NEQ "--no-pause" pause
    exit /b 0
) else (
    echo ===================================================
    echo [ERROR] Could not download FFmpeg automatically.
    echo You can install it manually via winget:
    echo   winget install Gyan.FFmpeg.Essentials
    echo ===================================================
    if /i "%~1" NEQ "--no-pause" pause
    exit /b 1
)
