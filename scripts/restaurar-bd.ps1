<#
.SYNOPSIS
  Restaura la base de datos PostgreSQL de PROTHEO desde un respaldo de backups/.

.DESCRIPTION
  Detiene la aplicación, restaura el volcado sobre la base protheo (borra y recrea los objetos del
  respaldo), vuelve a aplicar los permisos de protheo_app con db-migrate y arranca la aplicación.
  ACCION DESTRUCTIVA: reemplaza el contenido actual de la base. Pide confirmación.
  (Archivo en UTF-8 con BOM para que Windows PowerShell 5.1 lea bien los acentos.)

.PARAMETER Archivo
  Ruta del .dump. Si se omite, usa el más reciente de backups/.

.EXAMPLE
  .\scripts\restaurar-bd.ps1
  .\scripts\restaurar-bd.ps1 -Archivo backups\protheo-20261203-160000.dump
#>
param([string]$Archivo)
$ErrorActionPreference = 'Continue'
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root

if (-not $Archivo) {
  $Archivo = Get-ChildItem (Join-Path $root 'backups') -Filter 'protheo-*.dump' -ErrorAction SilentlyContinue |
             Sort-Object LastWriteTime -Descending | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $Archivo -or -not (Test-Path $Archivo)) { Write-Error 'No hay respaldo para restaurar en backups/.'; exit 1 }

$ok = Read-Host "Se reemplazará la base 'protheo' con $Archivo. Escribe SI para continuar"
if ($ok -ne 'SI') { Write-Output 'Cancelado.'; exit 0 }

docker compose stop protheo | Out-Null
docker cp $Archivo protheo-postgres:/tmp/restore.dump | Out-Null
docker exec protheo-postgres pg_restore -U protheo -d protheo --clean --if-exists --no-owner /tmp/restore.dump
$code = $LASTEXITCODE
docker exec protheo-postgres rm -f /tmp/restore.dump | Out-Null
docker compose up -d | Out-Null
if ($code -ne 0) { Write-Warning "pg_restore terminó con código $code (revisa los mensajes de arriba)." } else { Write-Output 'Base restaurada y aplicación arrancada.' }
