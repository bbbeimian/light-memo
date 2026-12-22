@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "PY_EXE=python"
if exist "%~dp0.venv\Scripts\python.exe" set "PY_EXE=%~dp0.venv\Scripts\python.exe"
if defined CONDA_PREFIX if exist "%CONDA_PREFIX%\python.exe" set "PY_EXE=%CONDA_PREFIX%\python.exe"
if defined FEISHU_MEMO_PYTHON set "PY_EXE=%FEISHU_MEMO_PYTHON%"

echo Starting Feishu Memo (debug console)...
"%PY_EXE%" "windows\app.py"
if errorlevel 1 (
    echo.
    echo Program exited with an error. Press any key to close.
    pause >nul
)
