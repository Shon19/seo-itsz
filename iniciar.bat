@echo off
chcp 65001 >nul
title Sistema de Evaluacion Offline
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo No se encontro Node.js. Instalalo desde https://nodejs.org ^(version LTS^) y vuelve a intentar.
  pause
  exit /b 1
)
if not exist "node_modules\express\package.json" (
  echo Instalando dependencias por primera vez ^(requiere internet^)...
  call npm install --omit=dev
)
start "" cmd /c "timeout /t 2 >nul & start http://localhost:8080/docente"
node server.js
pause
