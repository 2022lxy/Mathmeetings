@echo off
call "%~dp0Start-Mock-Windows.cmd" --public
exit /b %errorlevel%
