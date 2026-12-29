[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('pair','connect')][string]$Action,
    [string]$Port,
    [string]$ProfilePath = (Join-Path $env:LOCALAPPDATA 'Pixro-TDisplay')
)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows DPAPI required.' }
$path = Join-Path $ProfilePath 'serial.dpapi'
if ($Action -eq 'connect' -and $ProfilePath -eq (Join-Path $env:LOCALAPPDATA 'Pixro-TDisplay') -and !(Test-Path -LiteralPath $path)) {
    $path = Join-Path $env:LOCALAPPDATA 'BotWallet-TDisplay\serial.dpapi'
}
if ($Action -eq 'pair') {
    if (!$Port) { throw 'Specify -Port COMx.' }
    & node (Join-Path $PSScriptRoot '..\gateway\pair-usb.mjs') $Port $path
    if ($LASTEXITCODE -ne 0) { throw 'USB pairing failed.' }
    return
}
if (!$Port) { throw 'Specify -Port COMx.' }
$secure = Get-Content -Raw -LiteralPath $path | ConvertTo-SecureString
try {
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $secret = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
    if ($secret -notmatch '^[0-9a-f]{64}$') { throw 'Invalid USB key.' }
    $env:WALLET_SERIAL_PSK_HEX = $secret
    $env:WALLET_SERIAL_PORT = $Port
    Write-Output "Serial connection configured on $Port."
} finally {
    $secure.Dispose()
    Remove-Variable secret -ErrorAction SilentlyContinue
}
