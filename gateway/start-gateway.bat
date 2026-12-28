@echo off
rem ZENTRA Gateway: arranca el agente y lo vuelve a levantar si se detiene por un error.
rem Uso:  start-gateway.bat        (Ctrl+C para detenerlo)
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo [gateway] No se encontro Node.js 18 o superior. Instalalo desde https://nodejs.org y vuelve a ejecutar este archivo.
  exit /b 1
)
if not exist node_modules (
  echo [gateway] Instalando dependencias...
  call npm install --omit=dev --no-audit --no-fund
  if errorlevel 1 exit /b 1
)
if not exist gateway.config.json (
  echo [gateway] Falta gateway.config.json. Copia gateway.config.example.json como gateway.config.json y escribe la url y el token.
  exit /b 1
)
:loop
node src\agent.js
echo [gateway] El agente se detuvo (codigo %errorlevel%). Reintento en 10 segundos...
rem ping en lugar de timeout: timeout falla sin consola (tarea programada como SYSTEM) y el bucle no esperaria.
ping -n 11 127.0.0.1 >nul
goto loop
