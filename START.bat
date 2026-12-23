@echo off
chcp 65001 >nul
cd /d "%~dp0"
title BLOCK RUSH
where node >nul 2>nul || (echo Node.js 가 필요합니다: https://nodejs.org & pause & exit /b 1)
if not exist node_modules (
  echo [1/2] 패키지 설치 중...
  call npm install || (pause & exit /b 1)
)
echo [2/2] 게임 실행: http://localhost:5173
echo   (공방은 P2P 방식이라 별도 게임 서버가 필요 없어요. 창을 닫으면 종료됩니다.)
call npx vite --port 5173 --open
pause
