@echo off
rem Dev launcher: runs the app from source with the Electron in node_modules (npm install first).
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
