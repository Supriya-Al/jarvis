@echo off
cd /d "%~dp0.."
set JARVIS_PUBLIC_URL=http://localhost:3000
set RPA_VOICE_ONLY=1
echo JARVIS Alibaba RPA — keep this window open.
echo After login in Chrome, press Enter here to search.
echo.
if not "%~1"=="" (
  echo %*> .jarvis-rpa-command.txt
) else (
  echo email kumarrao1504@gmail.com first name Rithik last name Kumar password Kumar@2000 Alibaba workflow register and login search water bottles> .jarvis-rpa-command.txt
)
node scripts\windows-rpa-runner.js --headed --pause --from-file
pause
