@echo off
title InfraCo VFEX Share Price System
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start_app.ps1" %*
if errorlevel 1 (
    echo.
    pause
    exit /b 1
)
timeout /t 6 >nul
