@echo off
setlocal

echo.
echo ================================================
echo  Casino App - Windows Setup
echo ================================================
echo.

echo [1/2] Installing packages (npm)...
call npm install
if errorlevel 1 (
  echo ERROR: npm install failed
  pause & exit /b 1
)

if not exist ".env" (
  echo [2/2] Creating .env from .env.example...
  copy .env.example .env >nul
)

echo.
echo Setup complete!
echo.
echo Next steps:
echo   1. Edit .env  (set SESSION_SECRET, WEBHOOK_KEY, PHOTOS_DIR)
echo   2. Create seed-files\ folder and copy your Excel files
echo   3. Run: node db\seed.js
echo   4. Run: node server.js
echo   5. Open: http://localhost:3000
echo.
pause
