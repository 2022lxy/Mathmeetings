@echo off
call "%~dp0Start-Mock-Windows.cmd" --instant
exit /b %errorlevel%
