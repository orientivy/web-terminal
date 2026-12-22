@echo off
chcp 65001 >nul
setlocal

set "ROOT=%~dp0"

rem 创建子目录
if not exist "%ROOT%static" mkdir "%ROOT%static"
if not exist "%ROOT%work" mkdir "%ROOT%work"
if not exist "%ROOT%outputs" mkdir "%ROOT%outputs"
if not exist "%ROOT%templates_sql" mkdir "%ROOT%templates_sql"
if not exist "%ROOT%templates_xlsx" mkdir "%ROOT%templates_xlsx"

rem 创建空文件（仅在不存在时创建）
call :touch "%ROOT%main.py"
call :touch "%ROOT%pipeline.py"
call :touch "%ROOT%requirements.txt"
call :touch "%ROOT%.env.example"
call :touch "%ROOT%static\index.html"
call :touch "%ROOT%templates_sql\monthly_reconcile.sql.txt"
call :touch "%ROOT%templates_xlsx\report_template.xlsx"

echo 目录与空文件创建完成: %ROOT%
pause
exit /b 0

:touch
if not exist "%~1" type nul > "%~1"
exit /b 0