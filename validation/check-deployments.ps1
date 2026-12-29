[CmdletBinding()]
param(
    [string]$BaseRpc = 'https://sepolia.base.org',
    [string]$EthereumRpc = 'https://ethereum-sepolia-rpc.publicnode.com'
)
$ErrorActionPreference = 'Stop'
function Invoke-ChainRpc($Url, $Method, [array]$Parameters) {
    $body = @{jsonrpc='2.0'; id=1; method=$Method; params=$Parameters} | ConvertTo-Json -Depth 6 -Compress
    $response = Invoke-RestMethod -Uri $Url -Method Post -ContentType application/json -Body $body -TimeoutSec 20
    if ($response.error -or $null -eq $response.result) { throw "$Method failed: $($response.error.message)" }
    return $response.result
}
function Read-Contract($Url,$Block,$To,$Data) {
    Invoke-ChainRpc $Url 'eth_call' @(@{to=$To; data=$Data}, $Block)
}
function Get-Address($Data) {
    if ($Data -notmatch '^0x0{24}([a-fA-F0-9]{40})$' -or $Matches[1] -eq ('0' * 40)) { throw "Invalid address result $Data" }
    return ('0x' + $Matches[1])
}
function Assert-Code($Url,$Block,$Address) {
    if ((Invoke-ChainRpc $Url 'eth_getCode' @($Address,$Block)) -notmatch '^0x[0-9A-Fa-f]{2,}$') { throw "Missing bytecode at $Address" }
}
if ((Invoke-ChainRpc $BaseRpc eth_chainId @()) -ne '0x14a34' -or (Invoke-ChainRpc $EthereumRpc eth_chainId @()) -ne '0xaa36a7') { throw 'Unexpected chain ID' }
$baseBlock = Invoke-ChainRpc $BaseRpc eth_blockNumber @()
$ethBlock = Invoke-ChainRpc $EthereumRpc eth_blockNumber @()
$provider='0xE4C23309117Aa30342BFaae6c95c6478e0A4Ad00'
$baseUsdc='0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f'
$aToken='0x10F1A9D11CDf50041f3f8cB7191CBE2f31750ACC'
$pool = Get-Address (Read-Contract $BaseRpc $baseBlock $provider '0x026b1d5f')
if ($pool -ne '0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27') { throw "Aave pool changed to $pool" }
foreach($address in @($pool,$baseUsdc,$aToken)) { Assert-Code $BaseRpc $baseBlock $address }
if ((Get-Address (Read-Contract $BaseRpc $baseBlock $aToken '0xb16a19de')) -ne $baseUsdc) { throw 'Unexpected reserve underlying' }
$factory='0x0227628f3F023bb0B980b67D528571c95c6DaC1c'
$manager='0x1238536071E1c677A632429e3655c799b22cDA52'
$usdc='1c7d4b196cb0c7b01d743fbc6116a902379c7238'
$weth='fff9976782d46cc05630d1f6ebab18b2324d6b14'
if ((Get-Address (Read-Contract $EthereumRpc $ethBlock $manager '0xc45a0155')) -ne $factory) { throw 'Unexpected position manager factory' }
$getPool='0x1698ee82'+$usdc.PadLeft(64,'0')+$weth.PadLeft(64,'0')+'bb8'.PadLeft(64,'0')
$pair=Get-Address (Read-Contract $EthereumRpc $ethBlock $factory $getPool)
Assert-Code $EthereumRpc $ethBlock $pair
$slot=Read-Contract $EthereumRpc $ethBlock $pair '0x3850c7bd'
$liq=Read-Contract $EthereumRpc $ethBlock $pair '0x1a686502'
if ($slot.Length -lt 66 -or $slot.Substring(2,64) -match '^0+$') { throw 'Pool not initialized' }
[pscustomobject]@{ BaseBlock=$baseBlock; AavePool=$pool; ReserveUnderlying=$baseUsdc; EthereumBlock=$ethBlock; UniswapPool=$pair; ActiveLiquidityHex=$liq }
