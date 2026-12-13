<#
.SYNOPSIS
  OpenMeet - server installer for Windows Server 2025 (also works on 2019/2022).
.DESCRIPTION
  Installs the OpenMeet web/API server and the LiveKit media server as Windows services,
  generates secrets, creates or imports the HTTPS certificate, opens firewall ports and
  creates the first administrator. Safe to re-run for upgrades: config and data are kept.
.EXAMPLE
  .\install.ps1 -HostName meet.example.local -PfxPath C:\certs\meet.pfx -PfxPassword 'xxx' -AdminPassword 'S3cure!Pass'
#>
#Requires -RunAsAdministrator
param(
  [string]$InstallDir = "C:\OpenMeet",
  [string]$HostName = "",
  [string]$ServerIP = "",
  [string]$PfxPath = "",
  [string]$PfxPassword = "",
  [string]$AdminUser = "admin",
  [string]$AdminPassword = "",
  [int]$HttpsPort = 443,
  [switch]$NoFirewall
)
$ErrorActionPreference = "Stop"
if (-not $AdminPassword -and $env:OM_ADMIN_PASSWORD) { $AdminPassword = $env:OM_ADMIN_PASSWORD }
if (-not $PfxPassword -and $env:OM_PFX_PASSWORD) { $PfxPassword = $env:OM_PFX_PASSWORD }
$src = Join-Path $PSScriptRoot "payload"
function Say($m) { Write-Host "==> $m" -ForegroundColor Cyan }
function RandHex([int]$bytes) { $b = New-Object byte[] $bytes; [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ($b | ForEach-Object { $_.ToString("x2") }) -join "" }

if (-not (Test-Path (Join-Path $src "bin\node.exe"))) { throw "payload folder not found next to install.ps1" }

# ---------- detect host / IP
if (-not $ServerIP) {
  $ServerIP = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notmatch '^(127\.|169\.254\.)' -and $_.PrefixOrigin -in 'Manual','Dhcp' } | Sort-Object InterfaceMetric | Select-Object -First 1).IPAddress
}
if (-not $HostName) { $HostName = ([System.Net.Dns]::GetHostEntry($env:COMPUTERNAME)).HostName.ToLower() }
Say "Host name: $HostName   Server IP: $ServerIP   Install dir: $InstallDir"

# ---------- stop services when upgrading
foreach ($s in "OpenMeet-Web", "OpenMeet-Media") {
  if (Get-Service $s -ErrorAction SilentlyContinue) { Say "Stopping $s"; Stop-Service $s -Force -ErrorAction SilentlyContinue }
}
Start-Sleep -Seconds 2

# ---------- copy program files (config\ data\ logs\ are never overwritten)
Say "Copying files"
New-Item -ItemType Directory -Force -Path $InstallDir, "$InstallDir\config", "$InstallDir\data", "$InstallDir\logs" | Out-Null
foreach ($d in "bin", "server", "web", "services") {
  robocopy (Join-Path $src $d) (Join-Path $InstallDir $d) /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "robocopy failed for $d ($LASTEXITCODE)" }
}
Copy-Item (Join-Path $PSScriptRoot "uninstall.ps1"), (Join-Path $PSScriptRoot "create-admin.ps1"), (Join-Path $PSScriptRoot "backup.ps1") $InstallDir -Force

# ---------- restrict ACL on config/data (Administrators + SYSTEM only)
foreach ($d in "$InstallDir\config", "$InstallDir\data") {
  icacls $d /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" | Out-Null
}

# ---------- certificate
$cfgDir = "$InstallDir\config"
$pfxTarget = "$cfgDir\server.pfx"
if ($PfxPath) {
  Copy-Item $PfxPath $pfxTarget -Force
} elseif (-not (Test-Path $pfxTarget)) {
  Say "No certificate supplied - creating a self-signed certificate (replace it with one from your internal CA)"
  $cert = New-SelfSignedCertificate -DnsName $HostName, $ServerIP -CertStoreLocation Cert:\LocalMachine\My -FriendlyName "OpenMeet" -NotAfter (Get-Date).AddYears(3) -KeyExportPolicy Exportable -KeyLength 2048
  $PfxPassword = RandHex 16
  Export-PfxCertificate -Cert $cert -FilePath $pfxTarget -Password (ConvertTo-SecureString $PfxPassword -AsPlainText -Force) | Out-Null
  Export-Certificate -Cert $cert -FilePath "$InstallDir\OpenMeet-RootToTrust.cer" | Out-Null
  Write-Warning "Distribute $InstallDir\OpenMeet-RootToTrust.cer to clients via Group Policy (Trusted Root CAs), otherwise browsers will show a certificate warning and camera/microphone may be blocked."
}

# ---------- config.json
$cfgPath = "$cfgDir\config.json"
if (Test-Path $cfgPath) {
  Say "Keeping existing config.json"
  $cfg = Get-Content $cfgPath -Raw | ConvertFrom-Json
  if ($PfxPath) { $cfg.https.pfxPath = $pfxTarget.Replace('\', '/'); $cfg.https.pfxPassphrase = $PfxPassword; $cfg | ConvertTo-Json -Depth 10 | Set-Content $cfgPath -Encoding UTF8 }
} else {
  Say "Generating config.json"
  $cfg = Get-Content "$InstallDir\server\config.example.json" -Raw | ConvertFrom-Json
  $cfg.publicUrl = if ($HttpsPort -eq 443) { "https://$HostName" } else { "https://${HostName}:$HttpsPort" }
  $cfg.https.enabled = $true
  $cfg.https.port = $HttpsPort
  $cfg.https.pfxPath = $pfxTarget.Replace('\', '/')
  $cfg.https.pfxPassphrase = $PfxPassword
  $cfg.jwtSecret = RandHex 32
  $cfg.livekit.apiKey = "OM" + (RandHex 6)
  $cfg.livekit.apiSecret = RandHex 32
  $cfg | ConvertTo-Json -Depth 10 | Set-Content $cfgPath -Encoding UTF8
}

# ---------- livekit.yaml (regenerated from config each install so keys always match)
$lkPath = "$cfgDir\livekit.yaml"
@"
port: 7880
rtc:
  tcp_port: 7881
  port_range_start: 50000
  port_range_end: 60000
  use_external_ip: false
  node_ip: $ServerIP
turn:
  enabled: true
  udp_port: 3478
  relay_range_start: 30000
  relay_range_end: 40000
room:
  auto_create: true
  empty_timeout: 300
  departure_timeout: 20
  max_participants: $($cfg.meetings.maxParticipantsPerRoom)
keys:
  $($cfg.livekit.apiKey): $($cfg.livekit.apiSecret)
logging:
  level: info
"@ | Set-Content $lkPath -Encoding ASCII

# ---------- services
Say "Registering Windows services"
$svcDir = "$InstallDir\services"
Copy-Item "$svcDir\openmeet-service.exe" "$svcDir\OpenMeet-Media.exe" -Force
Copy-Item "$svcDir\openmeet-service.exe" "$svcDir\OpenMeet-Web.exe" -Force
@{ name = "OpenMeet-Media"; displayName = "OpenMeet Media Server"; description = "OpenMeet audio/video SFU (LiveKit)";
   exec = "$InstallDir\bin\livekit-server.exe"; args = @("--config", $lkPath); workDir = $InstallDir; logFile = "$InstallDir\logs\media.log" } |
  ConvertTo-Json | Set-Content "$svcDir\OpenMeet-Media.json" -Encoding ASCII
@{ name = "OpenMeet-Web"; displayName = "OpenMeet Web Server"; description = "OpenMeet web client, API, chat and scheduling";
   exec = "$InstallDir\bin\node.exe"; args = @("--no-warnings", "$InstallDir\server\src\index.js"); workDir = "$InstallDir\server"; logFile = "$InstallDir\logs\web.log";
   env = @{ OM_CONFIG = $cfgPath; OM_DATA = "$InstallDir\data"; OM_WEB = "$InstallDir\web"; NODE_ENV = "production" }; dependsOn = @("OpenMeet-Media") } |
  ConvertTo-Json | Set-Content "$svcDir\OpenMeet-Web.json" -Encoding ASCII
foreach ($s in "OpenMeet-Media", "OpenMeet-Web") {
  if (-not (Get-Service $s -ErrorAction SilentlyContinue)) { & "$svcDir\$s.exe" install }
}

# ---------- firewall
if (-not $NoFirewall) {
  Say "Configuring Windows Firewall"
  Get-NetFirewallRule -DisplayName "OpenMeet*" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -DisplayName "OpenMeet HTTPS" -Direction Inbound -Protocol TCP -LocalPort $HttpsPort, 80 -Action Allow | Out-Null
  New-NetFirewallRule -DisplayName "OpenMeet Media TCP" -Direction Inbound -Protocol TCP -LocalPort 7881 -Action Allow | Out-Null
  New-NetFirewallRule -DisplayName "OpenMeet Media UDP" -Direction Inbound -Protocol UDP -LocalPort "50000-60000" -Action Allow | Out-Null
  New-NetFirewallRule -DisplayName "OpenMeet TURN UDP" -Direction Inbound -Protocol UDP -LocalPort 3478, "30000-40000" -Action Allow | Out-Null
}

# ---------- first administrator
if ($AdminPassword) {
  Say "Creating administrator '$AdminUser'"
  $env:OM_CONFIG = $cfgPath; $env:OM_DATA = "$InstallDir\data"
  & "$InstallDir\bin\node.exe" --no-warnings "$InstallDir\server\src\cli.js" create-admin $AdminUser $AdminPassword "Administrator"
}

Say "Starting services"
Start-Service OpenMeet-Media
Start-Sleep -Seconds 2
Start-Service OpenMeet-Web
Start-Sleep -Seconds 3
try {
  [System.Net.ServicePointManager]::ServerCertificateValidationCallback = { $true }
  $r = Invoke-WebRequest -UseBasicParsing "https://127.0.0.1:$HttpsPort/api/health" -TimeoutSec 10
  Say "Health check OK: $($r.Content)"
} catch { Write-Warning "Health check failed - see $InstallDir\logs\web.log" }

Write-Host ""
Write-Host "OpenMeet is installed." -ForegroundColor Green
Write-Host "  Web address : $($cfg.publicUrl)"
Write-Host "  Config      : $cfgPath   (LDAP / SMTP settings - restart OpenMeet-Web after editing)"
Write-Host "  Logs        : $InstallDir\logs"
if (-not $AdminPassword) { Write-Host "  Create the first admin:  $InstallDir\create-admin.ps1 -User admin -Password '<password>'" -ForegroundColor Yellow }
