@echo off
rem Creates an "Imaging Portal" shortcut on the desktop that starts the portal.
rem Run this once (double-click). Afterwards, use the desktop shortcut.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$s = (New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Desktop') + '\Imaging Portal.lnk');" ^
  "$s.TargetPath = '%~dp0Start Imaging Portal.bat';" ^
  "$s.WorkingDirectory = '%~dp0';" ^
  "$s.IconLocation = '%~dp0public\img\mec.ico';" ^
  "$s.Description = 'Start the MEC Imaging Portal';" ^
  "$s.Save()"
if errorlevel 1 (
  echo Could not create the shortcut.
) else (
  echo Done! "Imaging Portal" is now on the desktop.
)
echo.
pause
