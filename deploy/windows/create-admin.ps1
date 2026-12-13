#Requires -RunAsAdministrator
param([Parameter(Mandatory)][string]$User, [Parameter(Mandatory)][string]$Password, [string]$DisplayName = "Administrator", [string]$Email = "")
$dir = $PSScriptRoot
if (-not (Test-Path "$dir\bin\node.exe")) { $dir = Split-Path $PSScriptRoot -Parent }
$env:OM_CONFIG = "$dir\config\config.json"; $env:OM_DATA = "$dir\data"
& "$dir\bin\node.exe" --no-warnings "$dir\server\src\cli.js" create-admin $User $Password $DisplayName $Email
