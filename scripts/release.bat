@echo off
setlocal
set "SCRIPT_DIR=%~dp0"
set "INTERACTIVE_MODE=0"
if "%~1"=="" set "INTERACTIVE_MODE=1"
node "%SCRIPT_DIR%release.mjs" %*
set "EXIT_CODE=%ERRORLEVEL%"
if not "%EXIT_CODE%"=="0" (
  echo.
  echo [release] Script failed. Review the error above.
  pause
  exit /b %EXIT_CODE%
)
if "%INTERACTIVE_MODE%"=="1" (
  echo.
  echo [release] Script completed. Review the output above.
  pause
)
exit /b %EXIT_CODE%