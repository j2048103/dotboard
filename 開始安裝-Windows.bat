@echo off
chcp 65001 >nul
title 互動白板網站 安裝精靈
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  還沒有安裝 Node.js，正在自動安裝（會跳出視窗請按「是」）...
  winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
  set "PATH=%PATH%;%ProgramFiles%\nodejs"
)
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  自動安裝沒有成功。請到 https://nodejs.org 下載「LTS」版安裝，裝好後再雙擊這個檔案。
  start "" https://nodejs.org
  pause
  exit /b 1
)
node setup\web.mjs
if errorlevel 1 pause
