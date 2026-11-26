@echo off
setlocal
title Milton Eye Care Portal - KEEP THIS WINDOW OPEN
color 1F
cd /d "%~dp0"

rem ==================================================================
rem   Milton Eye Care Portal launcher. Double-click to start the portal.
rem   Settings (only change these if IT asks you to):
rem ==================================================================
rem   Let other computers in the clinic connect:
set "HOST=0.0.0.0"
rem   Port number (the :3000 in the address). Keep 3000. Do NOT use a port
rem   another program needs, e.g. 8080 (IMAGEnet) or 80/443:
set "PORT=3000"
rem ==================================================================

echo.
echo   Starting the Milton Eye Care Portal...
echo.

where node >nul 2>nul
if errorlevel 1 goto nonode

rem Open the portal in the browser a few seconds after it starts.
start "" /min powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 4; Start-Process 'https://localhost:%PORT%'"

:run
node server.js
if errorlevel 2 goto alreadyrunning

echo.
echo   The portal stopped unexpectedly. Restarting it in 10 seconds...
echo   (To stop the portal for good, close this window.)
timeout /t 10 /nobreak >nul
goto run

:alreadyrunning
echo.
pause
exit /b 0

:nonode
color 4F
echo   ------------------------------------------------------------
echo    Node.js is not installed on this computer, so the portal
echo    can't start. Please ask IT to install Node.js from
echo    https://nodejs.org  (the "LTS" version).
echo   ------------------------------------------------------------
echo.
pause
exit /b 1
