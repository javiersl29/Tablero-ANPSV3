$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$atlasPython = Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
if (-not (Test-Path -LiteralPath $atlasPython)) { throw 'Falta el entorno Python. Sigue ADMINISTRACION.md para instalarlo.' }
Write-Host 'Atlas local: http://127.0.0.1:8000'
Write-Host 'Administración: http://127.0.0.1:8000/admin'
& $atlasPython app.py
