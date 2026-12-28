<#
  Instala el gateway como tarea programada de Windows que arranca con el equipo (como SYSTEM) y se reinicia sola.
  Ejecutar en PowerShell COMO ADMINISTRADOR, dentro de la carpeta del gateway:

    powershell -ExecutionPolicy Bypass -File .\install-service.ps1 -Url https://protheo.tu-empresa.com -Token gwt_xxxxx

  -AllowedHost (opcional, repetible) limita a qué servidores SQL puede conectarse:  -AllowedHost 10.0.0.5,sql01.miempresa.local
#>
param(
  [Parameter(Mandatory = $true)][string]$Url,
  [Parameter(Mandatory = $true)][string]$Token,
  [string[]]$AllowedHost = @(),
  [string]$TaskName = 'ZENTRA Gateway',
  # ZENTRA publicado solo con http (sin certificado): el token y los datos viajan sin cifrar.
  [switch]$AllowInsecureHttp
)
$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not (Test-Path (Join-Path $dir 'src\agent.js'))) { throw "Falta src\agent.js en $dir. Descomprime completo el zentra-gateway.zip descargado de ZENTRA y ejecuta este script desde esa carpeta." }
if ($Url -like 'http://*' -and -not $AllowInsecureHttp) { throw 'La dirección de ZENTRA es http (sin cifrar). Si es correcto, repite el comando agregando -AllowInsecureHttp.' }
if ($AllowInsecureHttp) { Write-Warning 'Conexión sin cifrar: el token y los datos viajan por http. Usa https cuando el servidor de ZENTRA tenga certificado.' }

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw 'Ejecuta este script en un PowerShell abierto como Administrador.' }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'No se encontró Node.js 18 o superior. Instálalo desde https://nodejs.org y repite.' }
if (-not $Token.StartsWith('gwt_')) { throw 'El token debe empezar por gwt_ (se muestra una sola vez al crear el gateway en ZENTRA).' }

Push-Location $dir
try {
  if (-not (Test-Path (Join-Path $dir 'node_modules'))) {
    Write-Host 'Instalando dependencias (npm install)...'
    npm.cmd install --omit=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'npm install falló.' }
  }

  $cfg = [ordered]@{ url = $Url.TrimEnd('/'); token = $Token; workers = 2; allowedHosts = @($AllowedHost | ForEach-Object { $_.Trim() } | Where-Object { $_ }); allowInsecureHttp = [bool]$AllowInsecureHttp }
  $cfgFile = Join-Path $dir 'gateway.config.json'
  ($cfg | ConvertTo-Json) | Set-Content -Path $cfgFile -Encoding UTF8
  # El token y la clave privada solo los leen SYSTEM y los administradores.
  icacls $cfgFile /inheritance:r /grant:r 'SYSTEM:(F)' 'BUILTIN\Administrators:(F)' | Out-Null
  # El par de claves RSA se genera ahora (y no en el primer arranque) para protegerlo igual que el token.
  node -e "require('./src/secrets')"
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo generar gateway.keys.json.' }
  icacls (Join-Path $dir 'gateway.keys.json') /inheritance:r /grant:r 'SYSTEM:(F)' 'BUILTIN\Administrators:(F)' | Out-Null

  $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$dir\start-gateway.bat`"" -WorkingDirectory $dir
  $trigger = New-ScheduledTaskTrigger -AtStartup
  $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Gateway de datos de ZENTRA (conexión saliente)' | Out-Null
  Start-ScheduledTask -TaskName $TaskName
  Write-Host "Listo. Tarea '$TaskName' instalada y en ejecución. Registro: $dir\logs\gateway.log"
  Write-Host 'En ZENTRA (Conexiones → Gateways) el estado debe pasar a «En línea» en unos segundos.'
}
finally { Pop-Location }
