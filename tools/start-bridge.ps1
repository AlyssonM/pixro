[CmdletBinding()]
param(
    [string]$Port = 'COM5',
    [int]$HttpPort = 8788,
    [ValidateSet('11155111', '84532', '97', '8453', '42161', '56', '137', '4663')][string]$Chain = '11155111',
    [switch]$Autonomous,
    [switch]$AllowMainnetAutonomous,
    [switch]$DryRun,
    [switch]$NoClampDeadline,
    [string]$Address,
    [string]$EthSepoliaRpc = 'https://ethereum-sepolia-rpc.publicnode.com',
    [string]$BaseSepoliaRpc = 'https://sepolia.base.org',
    [string]$BscTestnetRpc = 'https://bsc-testnet-rpc.publicnode.com',
    [string]$BaseRpc = 'https://base-rpc.publicnode.com',
    [string]$ArbitrumRpc = 'https://arbitrum-one-rpc.publicnode.com',
    [string]$BscRpc = 'https://bsc-rpc.publicnode.com',
    [string]$PolygonRpc = 'https://polygon.drpc.org',
    [string]$RobinhoodRpc = 'https://rpc.mainnet.chain.robinhood.com',
    [string]$ProfilePath = (Join-Path $env:LOCALAPPDATA 'Pixro-TDisplay'),
    [switch]$Help
)

$ErrorActionPreference = 'Stop'

if ($Help) {
    Write-Output @"
Pixro local EIP-1193 bridge
  .\tools\start-bridge.ps1 -Port COM5 -Chain 11155111
  -HttpPort                  Loopback port (default 8788)
  -Chain                     Testnets 11155111, 84532, 97. Mainnets 8453, 42161, 56, 137, 4663.
  -DryRun                    Validate without signing or broadcasting
  -Address                   Public address for dry runs without a USB device
  -Autonomous                Native clients only. Requires PIXRO_AGENT_TOKEN and a device session.
  -AllowMainnetAutonomous    Explicit mainnet opt-in. Robinhood remains manual.
  -NoClampDeadline           Reject excessive deadlines
  -ProfilePath               Override Windows USB profile directory
  -EthSepoliaRpc -BaseSepoliaRpc -BscTestnetRpc -BaseRpc -ArbitrumRpc
  -BscRpc -PolygonRpc -RobinhoodRpc   RPC URLs used when environment overrides are absent
"@
    exit 0
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$ownerSetup = Join-Path $PSScriptRoot 'owner-setup.ps1'
$bridgeScript = Join-Path $repoRoot 'gateway\local-bridge.mjs'

if (-not (Test-Path -LiteralPath $bridgeScript)) {
    throw "Bridge not found at $bridgeScript"
}

$loadedPsk = $false
try {
    if (-not $env:ETH_SEPOLIA_RPC_URL) { $env:ETH_SEPOLIA_RPC_URL = $EthSepoliaRpc }
    if (-not $env:BASE_SEPOLIA_RPC_URL) { $env:BASE_SEPOLIA_RPC_URL = $BaseSepoliaRpc }
    if (-not $env:BSC_TESTNET_RPC_URL) { $env:BSC_TESTNET_RPC_URL = $BscTestnetRpc }
    if (-not $env:BASE_RPC_URL) { $env:BASE_RPC_URL = $BaseRpc }
    if (-not $env:ARBITRUM_RPC_URL) { $env:ARBITRUM_RPC_URL = $ArbitrumRpc }
    if (-not $env:BSC_RPC_URL) { $env:BSC_RPC_URL = $BscRpc }
    if (-not $env:POLYGON_RPC_URL) { $env:POLYGON_RPC_URL = $PolygonRpc }
    if (-not $env:ROBINHOOD_RPC_URL) { $env:ROBINHOOD_RPC_URL = $RobinhoodRpc }

    $argsList = @($bridgeScript, '--http-port', "$HttpPort", '--chain', $Chain)

    if ($DryRun -and $Address) {
        $argsList += @('--address', $Address, '--dry-run')
    } else {
        if (-not (Test-Path -LiteralPath $ownerSetup)) {
            throw "USB credential helper missing at $ownerSetup"
        }
        . $ownerSetup connect -Port $Port -ProfilePath $ProfilePath | Out-Null
        $loadedPsk = $true
        $argsList += @('--port', $Port)
        if ($Address) { $argsList += @('--address', $Address) }
        if ($DryRun) { $argsList += '--dry-run' }
    }

    if ($Autonomous) { $argsList += '--autonomous' }
    if ($AllowMainnetAutonomous) {
        Write-Host '[start-bridge] WARNING - Mainnet automation enabled. Real funds at risk. An active device policy is required.' -ForegroundColor Yellow
        $argsList += '--allow-mainnet-autonomous'
    }
    if ($NoClampDeadline) { $argsList += '--no-clamp-deadline' }

    Write-Host "[start-bridge] Starting local bridge at http://127.0.0.1:$HttpPort (chain $Chain)" -ForegroundColor Cyan
    & node @argsList
    exit $LASTEXITCODE
} finally {
    if ($loadedPsk) {
        Remove-Item Env:WALLET_SERIAL_PSK_HEX -ErrorAction SilentlyContinue
    }
}
