@echo off
call "%~dp0Start-Mock-Windows.cmd" --tailscale
exit /b %errorlevel%
