@echo off
title Coceski TERCA MIDI - Android .APK Builder
echo ==========================================================
echo   Coceski TERCA MIDI - Kreiranje na Android .APK
echo ==========================================================
echo.
where node >nul 2>nul
if %errorlevel% neq 0 (
  echo [GRESKA] Node.js ne e instaliran. Prezemete go od https://nodejs.org
  pause
  exit /b 1
)
where gradle >nul 2>nul
if %errorlevel% neq 0 (
  echo [INFO] Gradle ne e najden vo PATH.
  echo Za Android .APK imate 2 opcii:
  echo   1. Kacete go proektot na GitHub - GitHub Actions avtomatski ke napravi .APK!
  echo   2. Otvorete go folderot "android" vo Android Studio i kliknete Build APK.
  pause
  exit /b 1
)

echo [1/3] Instalacija na zavisnosti...
call npm install --legacy-peer-deps
if %errorlevel% neq 0 (
  echo [GRESKA] npm install ne uspea.
  pause
  exit /b 1
)

echo.
echo [2/3] Bildanje i kopiranje na web aplikacijata vo Android...
call node scripts/prepare-native.mjs
if %errorlevel% neq 0 (
  echo [GRESKA] Prepare native build ne uspea.
  pause
  exit /b 1
)

echo.
echo [3/3] Kompajliranje na Android .APK...
call gradle -p android assembleDebug
if %errorlevel% neq 0 (
  echo [GRESKA] Gradle build ne uspea. Proverete ANDROID_HOME i JDK 17.
  pause
  exit /b 1
)

echo.
echo GOTOVO! Vasiot .APK fajl e vo:
echo   android\app\build\outputs\apk\debug\app-debug.apk
start "" "android\app\build\outputs\apk\debug"
pause
