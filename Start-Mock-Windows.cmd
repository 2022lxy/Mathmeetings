@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
pushd "%~dp0" || goto failed
if not exist "scripts\start-mock.mjs" goto not_extracted
where node.exe >nul 2>&1 || goto missing_node
node -e "const [major, minor] = process.versions.node.split('.').map(Number); process.exit(major > 22 || (major === 22 && minor >= 18) ? 0 : 1)"
if errorlevel 1 goto missing_node
where npm.cmd >nul 2>&1 || goto missing_node
if /i "%~1"=="--tailscale" (
  node "scripts\start-mock.mjs" --tailscale
) else if /i "%~1"=="--instant" (
  node "scripts\start-mock.mjs" --instant
) else if /i "%~1"=="--public" (
  node "scripts\start-mock.mjs" --public
) else if /i "%~1"=="--stop" (
  node "scripts\start-mock.mjs" --stop
) else (
  node "scripts\start-mock.mjs"
)
if errorlevel 1 goto failed
popd
exit /b 0

:not_extracted
echo Extract the entire ZIP, then double-click Start-Mock-Windows.cmd in the extracted folder.
goto failed

:missing_node
echo Install Node.js LTS ^(22.18 or later^) and open this file again.
echo https://nodejs.org/zh-cn/download

:failed
pause
exit /b 1
