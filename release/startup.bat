@echo off
setlocal
cd /d "%~dp0"

echo Starting AI Term...

:: Start backend if not already listening on 127.0.0.1:18765
powershell -NoProfile -Command "try { Invoke-RestMethod 'http://127.0.0.1:18765/api/health' -TimeoutSec 1 | Out-Null; exit 0 } catch { exit 1 }" >nul 2>&1
if errorlevel 1 (
    echo Starting AI Term backend engine...
    start "" /min "%~dp0aiterm-backend.exe"
    :: Wait up to 15 seconds for backend health check
    powershell -NoProfile -Command "for ($i=0; $i -lt 30; $i++) { try { Invoke-RestMethod 'http://127.0.0.1:18765/api/health' -TimeoutSec 1 | Out-Null; exit 0 } catch { Start-Sleep -Milliseconds 500 } }; exit 1"
)

:: Launch Tauri desktop app
start "" "%~dp0ai-term.exe"
endlocal
