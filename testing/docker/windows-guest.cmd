@echo off
setlocal
set "PYTHONUTF8=1"
for %%D in (D E F G H I J K L M N O P Q R S T U V W X Y Z) do (
  if exist %%D:\ADPAIN.TAG set "MEDIA=%%D:"
  if exist %%D:\ADPAOUT.TAG set "RESULT=%%D:"
)
if not defined RESULT exit /b 1
if not defined MEDIA exit /b 2
if exist "%RESULT%\done.txt" exit /b 0
echo Started > "%RESULT%\started.txt"
reg add HKLM\SYSTEM\CurrentControlSet\Control\FileSystem /v LongPathsEnabled /t REG_DWORD /d 1 /f >nul
mkdir C:\adpa\python 2>nul
powershell.exe -NoProfile -NonInteractive -Command "Expand-Archive -Force -LiteralPath '%MEDIA%\python.zip' -DestinationPath C:\adpa\python" > "%RESULT%\boot.log" 2>&1
for %%F in (C:\adpa\python\python*._pth) do (
  echo Lib/site-packages>>"%%F"
  echo import site>>"%%F"
)
C:\adpa\python\python.exe "%MEDIA%\windows-guest.py" "%MEDIA%/." "%RESULT%/." > "%RESULT%\python.log" 2>&1
echo Exit %ERRORLEVEL% > "%RESULT%\done.txt"
shutdown /s /t 10 /f
