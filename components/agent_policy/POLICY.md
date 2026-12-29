# Transaction policy

The signer constructs calldata locally from a typed request. It accepts no
arbitrary calldata, recipient overrides for protocol operations, or mainnet
chain IDs. The display and physical approval must cover the final transaction
before signing.

## Supported networks and contracts

- Base Sepolia, chain 84532
  - Aave V3 Pool `0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27`
  - USDC `0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f`
  - LINK `0x810D46F9a9027E28F9B01F75E2bdde839dA61115` (18 decimals), only for Aave borrow, repay, and approval to the pool
- Ethereum Sepolia, chain 11155111
  - Uniswap V3 position manager `0x1238536071E1c677A632429e3655c799b22cDA52`
  - SwapRouter02 `0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E`
  - USDC `0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238`
  - WETH `0xfff9976782d46cc05630d1f6ebab18b2324d6b14` (also the WETH9 target of wrap and unwrap)

Addresses were checked against the [Aave address book](https://github.com/aave-dao/aave-address-book/blob/main/src/AaveV3BaseSepolia.sol)
and [Uniswap Ethereum deployments](https://developers.uniswap.org/docs/protocols/v3/deployments/v3-ethereum-deployments).
The Base USDC reserve and Uniswap pool relationships can be checked with
`validation/check-deployments.ps1`.

## Limits

- Native transfers are capped at 0.002 ETH.
- Each token amount is capped at 100,000 USDC or 5 WETH in raw units.
- LINK borrow, repay and approval are capped at 10 LINK. Borrow and repay use variable rate mode 2, and the debt account is the wallet. Borrow always requires physical review.
- Gas limit is at most 2,500,000, maximum fee per gas is at most 30 gwei,
  and the total maximum gas cost is at most 0.005 ETH.
- Approval is limited to the requested amount and a fixed protocol spender.
  Zero revokes the allowance. An approval needs physical review unless an armed
  autonomous session covers it: `aave_approve` for the Aave Pool on Base Sepolia
  (`fee` 1, USDC), or `uni_approve` for the Uniswap V3 NonfungiblePositionManager
  (`fee` 2) and SwapRouter02 (`fee` 3) on Ethereum Sepolia (USDC or WETH).
- Wrap sends ETH to WETH9 `deposit()` on Ethereum Sepolia, and unwrap calls
  WETH9 `withdraw(uint256)`. Both are capped at 5 WETH and may be autonomous
  when armed.
- Swaps require a nonzero minimum output and a deadline within 600 seconds.
  The router call uses deadline-enforcing multicall.
- Mint and increase require nonzero minimum amounts and a fresh deadline.
  Mint validates tick bounds and spacing for the selected fee tier.
- Decrease requires liquidity and at least one nonzero minimum. Collection
  always pays the signer. Collection's deadline is checked at signing time.

## Position review

The position manager permits anyone to add liquidity to a position. The
gateway should check the position owner, token pair and fee immediately before
requesting a change. The signer cannot independently verify chain state over
serial. The trusted display must show the position ID and require a deliberate
physical approval. Host-provided position metadata is unverified. A user must
check the ID against a position they own before approving.

## Tests

On Windows with Ubuntu WSL and GCC installed, run
`node tests/policy-abi.cjs` from the project root. The test compiles the
same C policy used on the device and compares the output for all supported
operations, including wrap and unwrap, against Ethers ABI encoding. It also exercises rejection cases and
zero-value approval.
