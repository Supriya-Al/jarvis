@echo off
title JARVIS-SERVER [auto-restart]
cd /d C:\Users\dell\Downloads\JARVIS\JARVIS
:loop
echo [%date% %time%] Starting JARVIS server...
node server.js
echo [%date% %time%] Server stopped. Restarting in 3 seconds...
timeout /t 3 /nobreak >nul
goto loop
