@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ==========================================
echo    Web Terminal - GitHub 一键同步脚本
echo ==========================================
echo.

:: 检查当前 Git 状态
git status -s
echo.

:: 提示输入提交说明（直接按回车则使用默认时间戳备注）
set "msg="
set /p "msg=请输入本次更新说明 (直接回车默认自动生成): "
if "%msg%"=="" (
    set "msg=update: 自动同步代码 (%date% %time:~0,8%)"
)

echo.
echo [1/3] 正在暂存修改 (git add .)...
git add .

echo [2/3] 正在提交到本地仓库 (git commit)...
git commit -m "%msg%"
if %errorlevel% neq 0 (
    echo.
    echo [提示] 没有检测到新的代码改动，无需重复提交。
    pause
    exit /b 0
)

echo [3/3] 正在推送到 GitHub (git push)...
git push -u origin main

if %errorlevel% equ 0 (
    echo.
    echo ✅ 代码已成功同步到 GitHub！
) else (
    echo.
    echo ❌ 推送失败，请检查网络连接或 GitHub 登录状态。
)

echo.
pause
