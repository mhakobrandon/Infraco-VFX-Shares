@echo off
title Stop InfraCo Dashboard
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\stop_app.ps1" %*
echo.
timeout /t 6
