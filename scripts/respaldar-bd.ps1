<#
.SYNOPSIS
  Respaldo de la base de datos PostgreSQL de PROTHEO en backups/.

.DESCRIPTION
  Genera un volcado comprimido (pg_dump -Fc) del contenedor protheo-postgres, lo copia a
  backups/protheo-<fecha>.dump y comprueba que se pueda leer. backups/ está fuera de git:
  contiene usuarios y credenciales de conexiones.
  (Archivo en UTF-8 con BOM para que Windows PowerShell 5.1 lea bien los acentos.)

.EXAMPLE
  .\scripts\respaldar-bd.ps1
#>
$ErrorActionPreference = 'Continue'
$root = Split-Path $PSScriptRoot -Parent
$dir = Join-Path $root 'backups'
New-Item -ItemType Directory -Force $dir | Out-Null

docker exec protheo-postgres pg_isready -U protheo -d protheo | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Error 'PostgreSQL no está arriba. Ejecuta: docker compose up -d postgres'; exit 1 }

$file = Join-Path $dir ("protheo-{0}.dump" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
docker exec protheo-postgres pg_dump -U protheo -d protheo -Fc -f /tmp/protheo.dump
if ($LASTEXITCODE -ne 0) { Write-Error 'pg_dump falló.'; exit 1 }
docker cp protheo-postgres:/tmp/protheo.dump $file | Out-Null
$tables = (docker exec protheo-postgres pg_restore -l /tmp/protheo.dump | Select-String 'TABLE DATA').Count
docker exec protheo-postgres rm -f /tmp/protheo.dump | Out-Null

if (-not (Test-Path $file) -or $tables -lt 1) { Write-Error 'El respaldo no es válido.'; exit 1 }
Write-Output ("Respaldo: {0} ({1} KB, {2} tablas)" -f $file, [math]::Round((Get-Item $file).Length / 1KB), $tables)
