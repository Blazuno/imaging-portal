@echo off
rem Creates a "Milton Eye Care Portal" shortcut on the desktop that starts the portal.
rem Run this once (double-click). Afterwards, use the desktop shortcut.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$s = (New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Desktop') + '\Milton Eye Care Portal.lnk');" ^
  "$s.TargetPath = '%~dp0Start Imaging Portal.bat';" ^
  "$s.WorkingDirectory = '%~dp0';" ^
  "$s.IconLocation = '%~dp0public\img\mec.ico';" ^
  "$s.Description = 'Start the Milton Eye Care Portal';" ^
  "$s.Save()"
if errorlevel 1 (
  echo Could not create the shortcut.
) else (
  echo Done! "Milton Eye Care Portal" is now on the desktop.
)
echo.
pause
