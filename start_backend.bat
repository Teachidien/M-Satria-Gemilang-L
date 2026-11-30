@echo off
title Backend Server (FastAPI)
cd /d E:\gilang\employee-technical-test\backend
echo Starting Backend Server on port 8000...
.venv\Scripts\uvicorn.exe main:app --reload --port 8000
pause
