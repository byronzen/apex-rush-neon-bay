@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
title 极速破界：霓虹湾 Apex Rush: Neon Bay - 本地试玩启动器
echo ============================================================
echo   极速破界：霓虹湾 / Apex Rush: Neon Bay  本地试玩启动器
echo   按 Ctrl+C 可停止本地服务，直接关闭窗口即可退出。
echo ============================================================
where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node 22.18+ 后重试。
  pause
  exit /b 1
)
if not exist "node_modules\.bin\vite.cmd" (
  echo [提示] 正在安装本地依赖...
  call npm.cmd install --no-audit --no-fund
  if errorlevel 1 (
    echo [错误] 依赖安装失败。
    pause
    exit /b 1
  )
)
if not exist "dist\index.html" (
  echo [提示] 正在构建本地发行包...
  call npm.cmd run build
  if errorlevel 1 (
    echo [错误] 构建失败。
    pause
    exit /b 1
  )
)
echo [启动] 正在启动本地试玩服务 (http://127.0.0.1:4178) 并打开浏览器...
node.exe scripts\play-local.mjs %*
if errorlevel 1 (
  echo [错误] 本地试玩服务异常退出，退出码: %ERRORLEVEL%
  pause
  exit /b %ERRORLEVEL%
)
endlocal
