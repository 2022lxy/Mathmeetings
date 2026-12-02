@echo off
call "%~dp0Start-Mock-Windows.cmd" --stop
pause
exit /b %errorlevel%
