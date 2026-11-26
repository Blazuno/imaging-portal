@echo off
setlocal
title Milton Eye Care Portal - Install clinic security certificate
color 1F
cd /d "%~dp0"
echo.
echo   This makes Chrome and Edge trust the Milton Eye Care Portal, so it shows
echo   a padlock instead of "Not secure". Do this once on each computer
echo   (and once for each Windows user who uses the portal).
echo.

set "CERT=%~dp0data\tls\ca.crt"
if exist "%CERT%" (
  echo   Using the certificate from this computer ^(the portal host^).
  goto install
)

echo   Enter the portal computer's NAME or NUMBER address, as shown in the
echo   portal's blue window. For example:
echo       frontdesk          (the computer's name)
echo       192.168.1.25       (its number address)
echo.
set "HOSTADDR="
set /p "HOSTADDR=  Address: "
if "%HOSTADDR%"=="" goto failed
rem Accept a pasted full address too, e.g. https://frontdesk:3000/login
set "HOSTADDR=%HOSTADDR: =%"
set "HOSTADDR=%HOSTADDR:https://=%"
set "HOSTADDR=%HOSTADDR:http://=%"
for /f "tokens=1 delims=:/" %%a in ("%HOSTADDR%") do set "HOSTADDR=%%a"
if "%HOSTADDR%"=="" goto failed
echo.
echo   Getting the certificate from %HOSTADDR% ...
set "CERT=%TEMP%\MEC-Imaging-Portal-CA.crt"
curl.exe -k -s -f -o "%CERT%" "https://%HOSTADDR%:3000/ca.crt"
if errorlevel 1 (
  echo.
  echo   Could not reach the portal at %HOSTADDR%. Check the address, and that the
  echo   portal is running on that computer, then try again.
  goto failed
)

:install
echo.
echo   Windows will now ask "Do you want to install this certificate?"
echo   Check that the Thumbprint matches the one in the portal's blue window,
echo   then click YES.
echo.
certutil -user -addstore Root "%CERT%" >nul
if errorlevel 1 (
  echo   The certificate was NOT installed ^(cancelled or blocked^).
  goto failed
)
color 2F
echo   ------------------------------------------------------------
echo    Done! Now close ALL Chrome and Edge windows and open the
echo    portal again. It should show a padlock.
echo   ------------------------------------------------------------
echo.
pause
exit /b 0

:failed
color 4F
echo.
pause
exit /b 1
