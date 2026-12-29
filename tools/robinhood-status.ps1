[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^0x[0-9a-fA-F]{40}$')][string]$Address,
    [string]$RpcUrl = 'https://rpc.mainnet.chain.robinhood.com',
    [switch]$Json
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$script = Join-Path $repoRoot 'gateway\robinhood.mjs'
if (-not (Test-Path -LiteralPath $script)) {
    throw "Script not found at $script"
}
$argsList = @($script, 'status', $Address, $RpcUrl)
if ($Json) { $argsList += '--json' }
& node @argsList
exit $LASTEXITCODE
