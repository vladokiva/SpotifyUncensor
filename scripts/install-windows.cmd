@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
set "name=SpotifyUncensor.js"
echo SpotifyUncensor Windows installer v3
set "stage=locating spicetify.exe"
set "cli="
if /i "%~nx1"=="spicetify.exe" if exist "%~f1" set "cli=%~f1"
if not defined cli for %%I in (spicetify.exe) do set "cli=%%~$PATH:I"
for %%I in ("%LOCALAPPDATA%\spicetify" "%APPDATA%\spicetify" "%USERPROFILE%\spicetify" "%USERPROFILE%\.spicetify" "%USERPROFILE%\scoop\apps\spicetify-cli\current" "%USERPROFILE%\scoop\shims" "%LOCALAPPDATA%\Microsoft\WinGet\Links" "%ProgramFiles%\spicetify" "%ProgramData%\chocolatey\bin") do if not defined cli if exist "%%~I\spicetify.exe" set "cli=%%~I\spicetify.exe"
if not defined cli (
  echo Spicetify CLI not found. Drag spicetify.exe onto install-windows.cmd to specify it.
  goto failed
)
echo CLI: "%cli%"
set "probe=%TEMP%\acplus-%RANDOM%-%RANDOM%.txt"
if exist "%probe%" goto failed
set "stage=reading config path with spicetify -c"
"%cli%" -c >"%probe%" || goto probeError
set "cfg="
for /f "usebackq delims=" %%I in ("%probe%") do if exist "%%~I" set "cfg=%%~fI"
if not defined cfg goto probeError
echo Config: "%cfg%"
for %%I in ("%cfg%") do set "base=%%~dpI."
set "stage=reading Spotify folder"
"%cli%" config spotify_path >"%probe%" || goto probeError
set "spotify="
for /f "usebackq delims=" %%I in ("%probe%") do if exist "%%~I\Apps\." set "spotify=%%~fI"
if not defined spotify goto probeError
del "%probe%"
echo Spotify: "%spotify%"
set "dest=%base%\Extensions\%name%"
set "applied=%spotify%\Apps\xpui\extensions\%name%"
echo Target: "%dest%"
echo Applied: "%applied%"
set "stage=checking extracted files and SHA-256"
if not exist "%name%" goto invalid
if not exist "SHA256.txt" goto invalid
certutil -hashfile "%name%" SHA256 | findstr /i /l /x /g:"SHA256.txt" >nul || goto invalid
set "stage=creating backup"
set "backup=%base%\AntiCensor-backup-%RANDOM%-%RANDOM%"
mkdir "%backup%" || goto failed
echo Backup: "%backup%"
copy /b /y "%cfg%" "%backup%\config-xpui.ini" >nul || goto failed
if not exist "%dest%" goto saveApplied
copy /b /y "%dest%" "%backup%\%name%" >nul || goto failed
:saveApplied
if not exist "%applied%" goto install
copy /b /y "%applied%" "%backup%\applied.js" >nul || goto failed
:install
set "stage=copying extension"
if not exist "%base%\Extensions\." (
  mkdir "%base%\Extensions" || goto failed
)
copy /b /y "%name%" "%dest%" >nul || goto rollback
fc /b "%name%" "%dest%" >nul || goto rollback
set "stage=checking conflicting extensions"
call :enabled "AntiCensor[.]js"
if errorlevel 1 goto enablePlus
"%cli%" config extensions AntiCensor.js- || goto rollback
"%cli%" config extensions Anticensor.js- || goto rollback
call :enabled "AntiCensor[.]js"
if not errorlevel 1 goto rollback
:enablePlus
call :enabled "AntiCensor+[.]js"
if not errorlevel 1 (
  "%cli%" config extensions AntiCensor+.js- || goto rollback
  call :enabled "AntiCensor+[.]js"
  if not errorlevel 1 goto rollback
)
set "stage=enabling SpotifyUncensor"
call :enabled "SpotifyUncensor[.]js"
if not errorlevel 1 goto apply
"%cli%" config extensions "%name%" || goto rollback
call :enabled "SpotifyUncensor[.]js"
if errorlevel 1 goto rollback
:apply
set "stage=spicetify apply"
"%cli%" apply || goto rollback
set "stage=verifying installed and applied files"
fc /b "%name%" "%dest%" >nul || goto rollback
fc /b "%name%" "%applied%" >nul || goto rollback
echo Installed and verified: %name%
type SHA256.txt
pause
exit /b 0

:enabled
findstr /i /r /c:"^[ ]*extensions[ ]*=" "%cfg%" | findstr /i /r /c:"[=| ][ ]*%~1[ ]*$" /c:"[=| ][ ]*%~1[ ]*|" >nul
exit /b %errorlevel%

:rollback
echo Installation failed. Restoring previous configuration.
copy /b /y "%backup%\config-xpui.ini" "%cfg%" >nul || goto failed
if exist "%backup%\%name%" (
  copy /b /y "%backup%\%name%" "%dest%" >nul || goto failed
) else (
  if exist "%dest%" del "%dest%"
)
"%cli%" apply
goto failed
:probeError
if exist "%probe%" type "%probe%"
if exist "%probe%" del "%probe%"
echo No extension files changed.
goto failed
:invalid
echo Missing files or SHA-256 check failed. Extract all files together.
:failed
echo Failed at: %stage%
echo Please send a screenshot of this window.
pause
exit /b 1
