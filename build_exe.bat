@echo off
set "PY_EXE=python"
if exist "%~dp0.venv\Scripts\python.exe" set "PY_EXE=%~dp0.venv\Scripts\python.exe"
if defined CONDA_PREFIX if exist "%CONDA_PREFIX%\python.exe" set "PY_EXE=%CONDA_PREFIX%\python.exe"
if defined FEISHU_MEMO_PYTHON set "PY_EXE=%FEISHU_MEMO_PYTHON%"

"%PY_EXE%" "%~dp0build_exe.py"
if errorlevel 1 pause
