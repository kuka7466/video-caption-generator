@echo off
title AI Video Captions - Frontend (Port 3000)
for %%I in ("%~dp0..") do set "ROOT=%%~fI"
cd /d "%ROOT%\frontend"
set "DATABASE_URL=file:./data/captions.db"
echo ===================================================
echo Starting AI Video Captions Frontend on port 3000...
echo ===================================================
call npm.cmd run dev
pause
