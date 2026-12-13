#Requires -RunAsAdministrator
param([switch]$RemoveData)
$dir = $PSScriptRoot
foreach ($s in "OpenMeet-Web", "OpenMeet-Media") {
  if (Test-Path "$dir\services\$s.exe") { & "$dir\services\$s.exe" uninstall }
}
Get-NetFirewallRule -DisplayName "OpenMeet*" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
foreach ($d in "bin", "server", "web", "services") { Remove-Item "$dir\$d" -Recurse -Force -ErrorAction SilentlyContinue }
if ($RemoveData) { Remove-Item "$dir\config", "$dir\data", "$dir\logs" -Recurse -Force -ErrorAction SilentlyContinue }
Write-Host "OpenMeet removed. Data kept in $dir\data unless -RemoveData was used."
