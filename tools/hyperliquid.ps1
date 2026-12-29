[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('init','address','status','price','meta','approve-agent','transfer-class','set-leverage','open-position','cancel','close')]
    [string]$Action,
    [Parameter(Position = 1)]
    [string]$Value,
    [switch]$Force,
    [string]$Coin,
    [string]$Side,
    [string]$Size,
    [string]$Leverage,
    [string]$Sl,
    [string]$Tp,
    [string]$Entry,
    [switch]$Market,
    [string]$Slippage,
    [string]$Oid,
    [string]$Amount,
    [switch]$ToPerp,
    [switch]$ToSpot,
    [switch]$Live,
    [switch]$DryRun,
    [Parameter(Mandatory)][ValidatePattern('^0x[0-9a-fA-F]{40}$')][string]$User,
    [string]$ProfilePath
)
# Dedicated Hyperliquid Mainnet API wallet (agent). The private key lives only in
# hyperliquid-agent-mainnet.dpapi (DPAPI CurrentUser, same ConvertFrom-SecureString format as aster-testnet.ps1)
# and is never printed. approve-agent / transfer-class are signed by the Pixro master wallet through the
# local bridge and only do so with -Live (device approval required).
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'The agent profile requires Windows DPAPI.' }

$root = Split-Path -Parent $PSScriptRoot
$client = Join-Path $root 'gateway\hyperliquid.mjs'
if (!$ProfilePath) {
    $ProfilePath = Join-Path $env:LOCALAPPDATA 'Pixro'
    $legacy = Join-Path $env:LOCALAPPDATA 'AgentWalletSigner'
    if (!(Test-Path -LiteralPath (Join-Path $ProfilePath 'hyperliquid-agent-mainnet.json')) -and
        !(Test-Path -LiteralPath (Join-Path $ProfilePath 'hyperliquid-agent-mainnet.dpapi')) -and
        ((Test-Path -LiteralPath (Join-Path $legacy 'hyperliquid-agent-mainnet.json')) -or
         (Test-Path -LiteralPath (Join-Path $legacy 'hyperliquid-agent-mainnet.dpapi')))) {
        $ProfilePath = $legacy
    }
}
$keyPath = Join-Path $ProfilePath 'hyperliquid-agent-mainnet.dpapi'
$infoPath = Join-Path $ProfilePath 'hyperliquid-agent-mainnet.json'

function Read-AgentInfo {
    if (!(Test-Path -LiteralPath $infoPath)) { throw 'Missing agent profile. Run .\tools\hyperliquid.ps1 init' }
    $profileInfo = (Get-Content -Raw -LiteralPath $infoPath) | ConvertFrom-Json
    if ($profileInfo.user -ne $User) { throw 'The selected wallet does not match the agent profile.' }
    return $profileInfo
}

function Unprotect-AgentKey {
    if (!(Test-Path -LiteralPath $keyPath)) { throw 'Missing agent key. Run .\tools\hyperliquid.ps1 init' }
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
        & node $client @NodeArgs | Out-Host
        return $LASTEXITCODE
    }
    finally { Pop-Location }
}

function Add-Opt([System.Collections.ArrayList]$List, [string]$Name, $Val) {
    if ($null -ne $Val -and "$Val" -ne '') { [void]$List.Add("--$Name"); [void]$List.Add([string]$Val) }
}

switch ($Action) {
    'init' {
        $null = New-Item -ItemType Directory -Force -Path $ProfilePath
        $keyExists = Test-Path -LiteralPath $keyPath
        if ($keyExists -and !$Force) {
            # Never overwrite an existing key unless it is corrupt (cannot be decrypted / derived).
            $ok = $false
            try {
                $existing = Unprotect-AgentKey
                $derived = Get-AddressFromKey $existing
                $ok = $true
            } catch { $ok = $false }
            finally { $existing = $null; Remove-Variable -Name existing -ErrorAction SilentlyContinue }
            if ($ok) {
                if (Test-Path -LiteralPath $infoPath) {
                    $info = Read-AgentInfo
                    if ([string]$info.agentAddress -ne $derived) { throw "Agent JSON ($($info.agentAddress)) does not match the key ($derived). Verify manually." }
                } else {
                    $info = [ordered]@{ user = $User; agentAddress = $derived; agentName = 'PixroAgent'; baseUrl = 'https://api.hyperliquid.xyz'; isMainnet = $true; createdAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ') }
                    ($info | ConvertTo-Json) | Set-Content -LiteralPath $infoPath -Encoding ASCII
                }
                Write-Output "Hyperliquid mainnet agent already exists (use -Force to replace). Address: $derived"
                return
            }
            Write-Warning 'The existing key is unreadable. A backup will be made before replacement.'
        }
        if ($keyExists) {
            $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
            $backupDir = Join-Path $ProfilePath 'backups'
            $null = New-Item -ItemType Directory -Force -Path $backupDir
            Copy-Item -LiteralPath $keyPath -Destination (Join-Path $backupDir "hyperliquid-agent-mainnet.$stamp.dpapi")
            if (Test-Path -LiteralPath $infoPath) { Copy-Item -LiteralPath $infoPath -Destination (Join-Path $backupDir "hyperliquid-agent-mainnet.$stamp.json") }
        }

        $secret = $null
        $random = New-Object byte[] 32
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try {
            do {
                $rng.GetBytes($random)
                $candidate = ([BitConverter]::ToString($random)).Replace('-', '').ToLowerInvariant()
            } while ($candidate -eq ('0' * 64))
            $secret = $candidate
        } finally {
            [Array]::Clear($random, 0, $random.Length)
            $rng.Dispose()
        }

        try {
            $protected = ConvertTo-SecureString -String $secret -AsPlainText -Force | ConvertFrom-SecureString
            $address = Get-AddressFromKey $secret
            [IO.File]::WriteAllText($keyPath, $protected, [Text.Encoding]::ASCII)
        } finally {
            $secret = $null
            Remove-Variable -Name secret -ErrorAction SilentlyContinue
            Remove-Variable -Name candidate -ErrorAction SilentlyContinue
            Remove-Variable -Name protected -ErrorAction SilentlyContinue
        }

        $info = [ordered]@{
            user         = $User
            agentAddress = $address
            agentName    = 'PixroAgent'
            baseUrl      = 'https://api.hyperliquid.xyz'
            isMainnet    = $true
            createdAt    = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
        }
        ($info | ConvertTo-Json) | Set-Content -LiteralPath $infoPath -Encoding ASCII
        Write-Output "Hyperliquid mainnet agent created. Address: $address"
        return
    }
    'address' {
        $info = Read-AgentInfo
        Write-Output $info.agentAddress
        return
    }
    'status' { exit (Invoke-Node @('status', '--user', $User)) }
    'price' {
        $a = New-Object System.Collections.ArrayList
        [void]$a.Add('price')
        if ($Coin) { Add-Opt $a 'coin' $Coin } elseif ($Value) { Add-Opt $a 'coin' $Value }
        exit (Invoke-Node $a.ToArray())
    }
    'meta' {
        $a = New-Object System.Collections.ArrayList
        [void]$a.Add('meta')
        if ($Coin) { Add-Opt $a 'coin' $Coin } elseif ($Value) { Add-Opt $a 'coin' $Value }
        exit (Invoke-Node $a.ToArray())
    }
    'approve-agent' {
        $info = Read-AgentInfo
        $a = New-Object System.Collections.ArrayList
        [void]$a.Add('approve-agent')
        Add-Opt $a 'agent-address' ([string]$info.agentAddress)
        Add-Opt $a 'user' ([string]$info.user)
        if ($Live) { [void]$a.Add('--live') }
        exit (Invoke-Node $a.ToArray())
    }
    'transfer-class' {
        $info = Read-AgentInfo
        $a = New-Object System.Collections.ArrayList
        [void]$a.Add('transfer-class')
        if ($Amount) { [void]$a.Add($Amount) } elseif ($Value) { [void]$a.Add($Value) }
        if ($ToPerp) { [void]$a.Add('--to-perp') }
        if ($ToSpot) { [void]$a.Add('--to-spot') }
        Add-Opt $a 'user' ([string]$info.user)
        if ($Live) { [void]$a.Add('--live') }
        exit (Invoke-Node $a.ToArray())
    }
    default {
        $info = Read-AgentInfo
        $a = New-Object System.Collections.ArrayList
        [void]$a.Add($Action)
        Add-Opt $a 'user' ([string]$info.user)
        $c = if ($Coin) { $Coin } elseif ($Value -and $Action -ne 'set-leverage') { $Value } else { $null }
        Add-Opt $a 'coin' $c
        if ($Action -eq 'set-leverage') {
            if ($Coin) { } elseif ($Value) { }
            if (!$Coin -and $Value) { }
            $lev = if ($Leverage) { $Leverage } else { $null }
            Add-Opt $a 'leverage' $lev
        }
        if ($Action -eq 'open-position') {
            Add-Opt $a 'side' $Side
            Add-Opt $a 'size' $Size
            Add-Opt $a 'leverage' $Leverage
            Add-Opt $a 'sl' $Sl
            Add-Opt $a 'tp' $Tp
            Add-Opt $a 'entry' $Entry
            Add-Opt $a 'slippage' $Slippage
            if ($Market) { [void]$a.Add('--market') }
        }
        if ($Action -eq 'cancel') { Add-Opt $a 'oid' $Oid }
        if ($Action -eq 'close') { Add-Opt $a 'slippage' $Slippage }
        if ($DryRun) { [void]$a.Add('--dry-run') }

        $needsKey = -not $DryRun
        $code = 1
        try {
            $env:HYPERLIQUID_AGENT_PROFILE_DIR = $ProfilePath
            if ($needsKey) { $env:HYPERLIQUID_AGENT_PRIVATE_KEY = Unprotect-AgentKey }
            $code = Invoke-Node $a.ToArray()
        } finally {
            Remove-Item Env:HYPERLIQUID_AGENT_PRIVATE_KEY -ErrorAction SilentlyContinue
        }
        exit $code
    }
}
