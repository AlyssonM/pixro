[CmdletBinding()]
param(
    [string]$Port = 'COM8',
    [Parameter(Mandatory)][string]$Bind,
    [Parameter(Mandatory)][string]$Allowlist,
    [int]$ListenPort = 28788,
    [string]$RelayToken,
    [string]$RelayTokenFile,
    [string]$ProfilePath = (Join-Path $env:LOCALAPPDATA 'Pixro-TDisplay'),
    [switch]$RegisterLogonTask,
    [switch]$UnregisterLogonTask,
    [string]$TaskName = 'PixroSerialRelay',
    [switch]$Help
)

$ErrorActionPreference = 'Stop'

if ($Help) {
    Write-Output @"
Pixro serial relay (PC side) — holds COM exclusively and exposes it over Tailscale TCP.

  .\tools\start-serial-relay.ps1 -Port COM8 -Bind 100.x.x.x -Allowlist 100.y.y.y

  -Bind             PC Tailscale IP only (never 0.0.0.0)
  -Allowlist        Comma-separated allowed client IPs (the Pi Tailscale IP)
  -ListenPort       TCP port (default 28788)
  -RelayToken       Shared relay auth secret (or set PIXRO_RELAY_TOKEN)
  -RelayTokenFile   Path to a file containing the relay token
  -RegisterLogonTask / -UnregisterLogonTask   Optional Scheduled Task at logon

The serial PSK stays on the gateway (Pi). This relay only authenticates the TCP transport.
"@
    exit 0
}

if ($UnregisterLogonTask) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "[relay] unregistered scheduled task $TaskName"
    exit 0
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$relayScript = Join-Path $repoRoot 'gateway\serial-relay.mjs'
if (-not (Test-Path -LiteralPath $relayScript)) {
    throw "Relay script not found at $relayScript"
}

if ($Bind -eq '0.0.0.0' -or $Bind -eq '*' -or $Bind -eq '::') {
    throw 'Refusing to bind to all interfaces. Pass the PC Tailscale IP as -Bind.'
}

if ($RelayTokenFile) {
    if (-not (Test-Path -LiteralPath $RelayTokenFile)) { throw "Relay token file not found: $RelayTokenFile" }
    $env:PIXRO_RELAY_TOKEN_FILE = $RelayTokenFile
} elseif ($RelayToken) {
    $env:PIXRO_RELAY_TOKEN = $RelayToken
} elseif (-not $env:PIXRO_RELAY_TOKEN -and -not $env:PIXRO_RELAY_TOKEN_FILE) {
    $tokenPath = Join-Path $ProfilePath 'relay.token'
    if (Test-Path -LiteralPath $tokenPath) {
        $env:PIXRO_RELAY_TOKEN_FILE = $tokenPath
    } else {
        throw 'Set -RelayToken, -RelayTokenFile, PIXRO_RELAY_TOKEN, or create %LOCALAPPDATA%\Pixro-TDisplay\relay.token'
    }
}

$env:PIXRO_RELAY_BIND = $Bind
$env:PIXRO_RELAY_ALLOWLIST = $Allowlist
$env:PIXRO_RELAY_PORT = "$ListenPort"
$env:WALLET_SERIAL_PORT = $Port

if ($RegisterLogonTask) {
    $arg = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Port $Port -Bind $Bind -Allowlist `"$Allowlist`" -ListenPort $ListenPort"
    if ($RelayTokenFile) { $arg += " -RelayTokenFile `"$RelayTokenFile`"" }
    $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arg -WorkingDirectory $repoRoot
    $trigger = New-ScheduledTaskTrigger -AtLogOn
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
    Write-Host "[relay] registered logon task $TaskName"
    exit 0
}

Write-Host "[relay] starting on ${Bind}:${ListenPort} for COM $Port (allowlist $Allowlist)" -ForegroundColor Cyan
try {
    & node $relayScript --port $Port --bind $Bind --allowlist $Allowlist --listen-port $ListenPort
    exit $LASTEXITCODE
} finally {
    Remove-Item Env:PIXRO_RELAY_TOKEN -ErrorAction SilentlyContinue
}
