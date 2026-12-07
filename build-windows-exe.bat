@echo off
title Coceski TERCA MIDI - Windows .EXE Builder
echo ==========================================================
echo   Coceski TERCA MIDI - Kreiranje na Windows .EXE (x64)
echo ==========================================================
echo.
where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [GRESKA] Node.js ne e instaliran. Prezemete go od https://nodejs.org
  pause
  exit /b 1
)

echo [1/4] Instalacija na zavisnosti...
call npm install --legacy-peer-deps
if %errorlevel% neq 0 (
  echo [GRESKA] npm install ne uspea.
  pause
  exit /b 1
)

echo.
echo [2/4] Bildanje na aplikacijata za desktop...
call node scripts/prepare-native.mjs
if %errorlevel% neq 0 (
  echo [GRESKA] Vite build ne uspea.
  pause
  exit /b 1
)

echo.
echo [3/4] Instalacija na Electron i electron-builder...
call npm install --no-save --legacy-peer-deps electron@^33.2.0 electron-builder@^25.1.8
if %errorlevel% neq 0 (
  echo [GRESKA] Instalacijata na Electron ne uspea.
  pause
  exit /b 1
)

echo.
echo [4/4] Kompajliranje na Setup .EXE i Portable .EXE...
call npx electron-builder --config electron-builder.json --win portable nsis --publish=never
if %errorlevel% neq 0 (
  echo [GRESKA] Build ne uspea.
  pause
  exit /b 1
)

echo.
echo GOTOVO! Vasite .EXE fajlovi se vo folderot "release\windows".
start "" "release\windows"
pause
