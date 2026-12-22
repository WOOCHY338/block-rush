@echo off
chcp 65001 >nul
cd /d "%~dp0"
title BLOCK RUSH server
where node >nul 2>nul || (echo Node.js 26 이상이 필요합니다: https://nodejs.org & pause & exit /b 1)
if not exist node_modules (
  echo [1/3] 패키지 설치 중...
  call npm install || (pause & exit /b 1)
)
echo [2/3] 클라이언트 빌드 중...
call npm run build || (pause & exit /b 1)
echo [3/3] 서버 시작: http://localhost:3210
start "" http://localhost:3210
node src/server/index.ts
pause
