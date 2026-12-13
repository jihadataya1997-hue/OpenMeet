#Requires -RunAsAdministrator
# Online backup of the OpenMeet database, uploads and config. Schedule it daily with Task Scheduler.
param([string]$InstallDir = "C:\OpenMeet", [string]$Target = "D:\Backups\OpenMeet", [int]$KeepDays = 30)
$stamp = Get-Date -Format "yyyyMMdd-HHmm"
$dest = Join-Path $Target $stamp
New-Item -ItemType Directory -Force -Path $dest | Out-Null
$env:OM_CONFIG = "$InstallDir\config\config.json"; $env:OM_DATA = "$InstallDir\data"
& "$InstallDir\bin\node.exe" --no-warnings "$InstallDir\server\src\backup.js" "$dest"
robocopy "$InstallDir\data\uploads" "$dest\uploads" /E /NFL /NDL /NJH /NJS | Out-Null
Copy-Item "$InstallDir\config" "$dest\config" -Recurse
Get-ChildItem $Target -Directory | Where-Object { $_.CreationTime -lt (Get-Date).AddDays(-$KeepDays) } | Remove-Item -Recurse -Force
Write-Host "Backup written to $dest"
