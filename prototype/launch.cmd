@echo off
rem Constellation prototype: serve both pages on http://127.0.0.1:8765/ and open the review page.
rem The Refresh button in the pages rebuilds them through this server. Close this window to stop it.
setlocal
cd /d "%~dp0"
set "PY=python"
where py >nul 2>nul && set "PY=py -3"
%PY% -c "import zoneinfo; zoneinfo.ZoneInfo('America/New_York')" >nul 2>nul
if errorlevel 1 (
  echo Python 3.9+ with time-zone data is required. Install Python from python.org, or run: %PY% -m pip install tzdata
  pause
  exit /b 1
)
title Constellation
%PY% serve.py --open %*
if errorlevel 1 pause
