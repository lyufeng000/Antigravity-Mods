@echo off
setlocal
chcp 65001 >nul
title Antigravity Mods TUI
rem zh-cn 插件汉化已弃用：TUI 默认不勾选，推荐在客户端内按 Ctrl+Alt+Shift+L 开启官方中文。

if exist "%~dp0tui-installer.mjs" (
    cd /d "%~dp0"
) else (
    cd /d "f:\Code\Antigravity"
)

where node >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Node.js not found in PATH. Please install Node.js first.
    pause
    exit /b 1
)

if not exist "tui-installer.mjs" (
    echo [ERROR] tui-installer.mjs not found in %CD%.
    pause
    exit /b 1
)

node "tui-installer.mjs" %*
if errorlevel 1 (
    echo.
    echo [ERROR] TUI exited with code %ERRORLEVEL%.
    pause
    exit /b %ERRORLEVEL%
)

endlocal
