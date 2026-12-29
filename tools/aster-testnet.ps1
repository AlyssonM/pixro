[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('init','address','time','price','balance','positions','open-orders','order','cancel','cancel-all','margin-type','leverage')]
    [string]$Action,
    [switch]$Force,
    [string]$Symbol,
    [string]$Side,
    [string]$Type,
    [string]$Quantity,
    [string]$Price,
    [string]$TimeInForce,
    [string]$ReduceOnly,
    [string]$StopPrice,
    [string]$WorkingType,
    [string]$ClosePosition,
    [string]$PriceProtect,
    [string]$MarginType,
    [string]$Leverage,
    [string]$PositionSide,
    [string]$ClientOrderId,
    [string]$OrderId,
    [string]$OrigClientOrderId,
    [switch]$DryRun,
    [Parameter(Mandatory)][ValidatePattern('^0x[0-9a-fA-F]{40}$')][string]$User,
    [string]$ProfilePath
)
# Dedicated Aster Testnet agent wallet (Pro API V3). The private key lives only in
# aster-agent-testnet.dpapi (DPAPI CurrentUser, same ConvertFrom-SecureString format as owner-setup.ps1)
# and is never printed.
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'The agent profile requires Windows DPAPI.' }

$root = Split-Path -Parent $PSScriptRoot
$client = Join-Path $root 'gateway\aster-v3.mjs'
if (!$ProfilePath) {
    $ProfilePath = Join-Path $env:LOCALAPPDATA 'Pixro'
    $legacy = Join-Path $env:LOCALAPPDATA 'AgentWalletSigner'
    if (!(Test-Path -LiteralPath (Join-Path $ProfilePath 'aster-agent-testnet.json')) -and
        !(Test-Path -LiteralPath (Join-Path $ProfilePath 'aster-agent-testnet.dpapi')) -and
        ((Test-Path -LiteralPath (Join-Path $legacy 'aster-agent-testnet.json')) -or
         (Test-Path -LiteralPath (Join-Path $legacy 'aster-agent-testnet.dpapi')))) {
        $ProfilePath = $legacy
    }
}
$keyPath = Join-Path $ProfilePath 'aster-agent-testnet.dpapi'
$infoPath = Join-Path $ProfilePath 'aster-agent-testnet.json'

function Read-AgentInfo {
    if (!(Test-Path -LiteralPath $infoPath)) { throw 'Missing agent profile. Run .\tools\aster-testnet.ps1 init' }
    $profileInfo = (Get-Content -Raw -LiteralPath $infoPath) | ConvertFrom-Json
    if ($profileInfo.user -ne $User) { throw 'The selected wallet does not match the agent profile.' }
    return $profileInfo
}

function Unprotect-AgentKey {
    if (!(Test-Path -LiteralPath $keyPath)) { throw 'Missing agent key. Run .\tools\aster-testnet.ps1 init' }
    $secure = (Get-Content -Raw -LiteralPath $keyPath) | ConvertTo-SecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr); $secure.Dispose() }
}

function Get-AddressFromKey([string]$Key) {
    # Key goes through stdin, never argv; node prints only the public address.
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = (Get-Command node -ErrorAction Stop).Source
    $psi.Arguments = '"' + $client + '" derive-address'
    $psi.WorkingDirectory = $root
    $psi.UseShellExecute = $false
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $p = [System.Diagnostics.Process]::Start($psi)
    $p.StandardInput.Write($Key)
    $p.StandardInput.Close()
    $out = $p.StandardOutput.ReadToEnd().Trim()
    $null = $p.StandardError.ReadToEnd()
    $p.WaitForExit()
    if ($p.ExitCode -ne 0 -or $out -notmatch '^0x[0-9a-fA-F]{40}$') { throw 'Could not derive the agent address.' }
    return $out
}

function Invoke-Node([string[]]$NodeArgs) {
    Push-Location $root
    try {
        # Out-Host keeps node stdout out of the function's return value (otherwise exit(...) swallows it).
        & node $client @NodeArgs | Out-Host
        return $LASTEXITCODE
    }
    finally { Pop-Location }
}

switch ($Action) {
    'init' {
        $null = New-Item -ItemType Directory -Force -Path $ProfilePath
        if ((Test-Path -LiteralPath $keyPath) -and !$Force) {
            $info = Read-AgentInfo
            Write-Output "Aster testnet agent already exists (use -Force to replace). Address: $($info.address)"
            return
        }
        if ((Test-Path -LiteralPath $keyPath) -and $Force) {
            $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
            $backupDir = Join-Path $ProfilePath 'backups'
            $null = New-Item -ItemType Directory -Force -Path $backupDir
            Copy-Item -LiteralPath $keyPath -Destination (Join-Path $backupDir "aster-agent-testnet.$stamp.dpapi")
            if (Test-Path -LiteralPath $infoPath) { Copy-Item -LiteralPath $infoPath -Destination (Join-Path $backupDir "aster-agent-testnet.$stamp.json") }
        }

        $secret = $null
        $random = New-Object byte[] 32
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try {
            do {
                $rng.GetBytes($random)
                $candidate = ([BitConverter]::ToString($random)).Replace('-', '').ToLowerInvariant()
                # secp256k1 range check is done by node when deriving; zero is rejected here.
            } while ($candidate -eq ('0' * 64))
            $secret = $candidate
        } finally {
            [Array]::Clear($random, 0, $random.Length)
            $rng.Dispose()
        }

        try {
            $protected = ConvertTo-SecureString -String $secret -AsPlainText -Force | ConvertFrom-SecureString
            $address = Get-AddressFromKey $secret
            $mode = if ((Test-Path -LiteralPath $keyPath) -and $Force) { 'Create' } else { 'CreateNew' }
            $fs = [IO.File]::Open($keyPath, $mode, 'Write', 'None')
            try {
                $bytes = [Text.Encoding]::ASCII.GetBytes($protected)
                $fs.Write($bytes, 0, $bytes.Length)
            } finally { $fs.Dispose() }
        } finally {
            $secret = $null
            Remove-Variable -Name secret -ErrorAction SilentlyContinue
            Remove-Variable -Name candidate -ErrorAction SilentlyContinue
        }

        $info = [ordered]@{
            address   = $address
            user      = $User
            network   = 'testnet'
            baseUrl   = 'https://fapi.asterdex-testnet.com'
            createdAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
        }
        ($info | ConvertTo-Json) | Set-Content -LiteralPath $infoPath -Encoding ASCII
        Write-Output "Aster testnet agent created. Address: $address"
        return
    }
    'address' {
        $info = Read-AgentInfo
        Write-Output $info.address
        return
    }
    'time' { exit (Invoke-Node @('time', '--testnet')) }
    'price' {
        $a = @('price', '--testnet')
        if ($Symbol) { $a += @('--symbol', $Symbol) }
        exit (Invoke-Node $a)
    }
    default {
        $info = Read-AgentInfo
        $a = @($Action, '--testnet', '--user', [string]$info.user)
        if ($Symbol) { $a += @('--symbol', $Symbol) }
        if ($Action -eq 'order') {
            foreach ($pair in @(@('side', $Side), @('type', $Type), @('quantity', $Quantity), @('price', $Price),
                                @('time-in-force', $TimeInForce), @('reduce-only', $ReduceOnly),
                                @('position-side', $PositionSide), @('client-order-id', $ClientOrderId),
                                @('stop-price', $StopPrice), @('working-type', $WorkingType),
                                @('close-position', $ClosePosition), @('price-protect', $PriceProtect))) {
                if ($pair[1]) { $a += @("--$($pair[0])", [string]$pair[1]) }
            }
            if ($DryRun) { $a += '--dry-run' }
        }
        if ($Action -eq 'margin-type') {
            if ($MarginType) { $a += @('--margin-type', $MarginType) }
            if ($DryRun) { $a += '--dry-run' }
        }
        if ($Action -eq 'leverage') {
            if ($Leverage) { $a += @('--leverage', $Leverage) }
            if ($DryRun) { $a += '--dry-run' }
        }
        if ($Action -eq 'cancel') {
            if ($OrderId) { $a += @('--order-id', $OrderId) }
            if ($OrigClientOrderId) { $a += @('--orig-client-order-id', $OrigClientOrderId) }
        }
        $code = 1
        try {
            $env:ASTER_AGENT_PRIVATE_KEY = Unprotect-AgentKey
            $env:ASTER_AGENT_PROFILE_DIR = $ProfilePath
            $code = Invoke-Node $a
        } finally {
            Remove-Item Env:ASTER_AGENT_PRIVATE_KEY -ErrorAction SilentlyContinue
        }
        exit $code
    }
}
