<#
  Quita la tarea programada del gateway (PowerShell como Administrador). No borra la carpeta ni la configuración.
    powershell -ExecutionPolicy Bypass -File .\uninstall-service.ps1
#>
param([string]$TaskName = 'ZENTRA Gateway')
$ErrorActionPreference = 'Stop'
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like '*src\agent.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
Write-Host "Tarea '$TaskName' eliminada. Revoca también el gateway en ZENTRA (Conexiones → Gateways)."
