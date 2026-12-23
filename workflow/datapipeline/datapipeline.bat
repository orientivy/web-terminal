@echo off
set "PROJECT_DIR=db_query_app"

if not exist "%PROJECT_DIR%" mkdir "%PROJECT_DIR%"
cd /d "%PROJECT_DIR%"

type nul > templates.yaml
type nul > main.py
type nul > index.html

echo Directory and empty files created successfully in "%CD%":
dir /b
pause
