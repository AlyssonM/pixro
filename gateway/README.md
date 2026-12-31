# Pixro USB gateway

Install Node.js 22.15 or newer, then run `npm ci` at the repository root. The gateway stores no wallet private keys. Set `WALLET_SERIAL_PORT` to the ESP serial port, `WALLET_SERIAL_PSK_HEX` to the separately paired 32-byte transport secret in hex, and the relevant RPC URL to `BASE_SEPOLIA_RPC_URL` or `ETH_SEPOLIA_RPC_URL`. Treat the transport secret as a credential. Avoid committing it, printing it, or putting it in shell history. Use a trusted local credential launcher or protected environment. A serial port can have only one active client.

## Owner operations

Use the [T-Display setup guide](../docs/getting-started.md) to import locally and pair the serial link.

```powershell
node gateway/owner.mjs arm
node gateway/owner.mjs disarm
node gateway/owner.mjs set_time
node gateway/owner.mjs lock
```

## Agent operations

```powershell
node gateway/cli.mjs status
node gateway/cli.mjs inspect 84532
node gateway/cli.mjs inspect 11155111 0x1111111111111111111111111111111111111111
node gateway/cli.mjs pools
node gateway/cli.mjs prepare plan.json
node gateway/cli.mjs sign plan.json > example.signed.json
node gateway/cli.mjs broadcast example.signed.json --confirm 0xTRANSACTION_HASH
node gateway/cli.mjs receipt 84532 0xTRANSACTION_HASH
npm test
```

Signing obtains fresh pending nonce and EIP-1559 fees, estimates gas with a 20% margin, and asks the device to sign. It checks the recovered signer, hash, and all transaction fields before returning a signed record. Broadcasting requires the exact hash, repeats verification, and submits the signed transaction. A signed record is executable and should be protected until broadcast. Signing and broadcasting are separate actions. RPC responses and host-side position checks are advisory; device policy and physical approval remain the security boundary. RPC URLs should be trusted. Pending nonces can change between signing and broadcasting.

Native transfers to EOAs use exactly 21,000 gas. Base gas limits and fee budgets cover L2 execution, and additional L1 data fees may apply. Deadline-based requests include the latest RPC block timestamp and must expire within ten minutes. Use the owner time command to set the device clock with physical approval. The RPC timestamp and host clock can be dishonest, so check the device display against a trusted clock.

Example Base Sepolia Aave supply plan, in token base units

```json
{"op":"aave_supply","chain_id":"84532","token":"USDC","amount":"1000000"}
```

Approve the exact amount first using `{"op":"approve","chain_id":"84532","token":"USDC","amount":"1000000","fee":1}`. Set `"autonomous":true` only for an armed, policy-eligible operation. Use `aave_withdraw` for withdrawal. Protocol recipients are always the wallet. Native and ERC-20 transfers use `recipient`, `amount`, and optionally `token` for ERC-20. Only the configured USDC and WETH tokens are supported. Amounts and IDs are decimal strings in base units.

Example Ethereum Sepolia swap plan

```json
{"op":"uni_swap","chain_id":"11155111","token":"USDC","token_out":"WETH","amount":"1000000","min_amount":"100000000000000","fee":3000,"deadline":"2000000000"}
```

Use a real deadline within ten minutes and an independently chosen minimum output. The example numbers are illustrative and may be rejected. Approve the router with selector 3 before swapping. Selector 2 approves the position manager. `pools` discovers the configured pair at supported fee tiers and reports current state.

For `uni_mint`, provide sorted `token` and `token_out`, `fee`, `tick_lower`, `tick_upper`, `amount`, `amount2`, `min_amount`, `min_amount2`, and `deadline`. For `uni_increase`, provide the sorted tokens, `fee`, `position_id`, both desired amounts and minima, and `deadline`. For `uni_decrease`, provide sorted tokens, `fee`, `position_id`, `liquidity`, both minima and `deadline`. For `uni_collect`, provide sorted tokens, `fee`, `position_id`, and `deadline`. Position operations verify owner, pair and fee on chain. Collect sends all owed tokens to the wallet and has no on-chain deadline.

## Transport

Each request opens a new mutually authenticated session. The wire format uses newline-delimited ASCII `H1 hostNonceHex`, `D1 deviceNonceHex macHex`, `H2 macHex`, and `E1 sequence ciphertextAndTagHex`. HMAC-SHA256 authenticates role-specific transcripts. HKDF-SHA256 derives separate directional AES-256-GCM keys from the paired secret and both nonces. Sequence numbers are authenticated and start at zero. See `serial.mjs` for exact encoding. The PSK authenticates access to the device, and is separate from the wallet seed.

For a Raspberry Pi / Docker gateway with the board still on a Windows PC, set `PIXRO_SERIAL_URL=tcp://<pc-tailscale-ip>:28788` and run `tools/start-serial-relay.ps1` on the PC. Relay auth uses `PIXRO_RELAY_TOKEN` (distinct from the serial PSK). On Linux, load the PSK from `WALLET_SERIAL_PSK_FILE` or `/run/secrets/wallet_serial_psk` instead of baking it into the image. See [deploy/rpi/README.md](../deploy/rpi/README.md).

## Configurable autonomous arm

`node gateway/owner.mjs arm` with no extra arguments keeps the previous default: Base Sepolia, `aave_approve`, `aave_supply` and `aave_withdraw`, 24 hours, 20 signatures, 1 USDC per operation, 5 USDC total, and 0.005 ETH of execution gas.

Optional flags, amounts in base units:

```powershell
node gateway/owner.mjs arm --preset swap
node gateway/owner.mjs arm --preset all
node gateway/owner.mjs arm --preset aave
node gateway/owner.mjs arm --ops uni_swap --chains 11155111 --hours 24 --max-sigs 20 --usdc-op 1000000 --usdc-total 5000000 --weth-op 1000000000000000 --weth-total 5000000000000000 --gas-wei 5000000000000000
node gateway/owner.mjs arm --policy policy.json
```

`--preset swap` allows `uni_swap` on Ethereum Sepolia. `--preset lp` allows `uni_mint`, `uni_increase`, `uni_decrease` and `uni_collect` on Ethereum Sepolia, with 2 USDC per operation and 10 USDC total. `--preset all` allows those LP operations plus `aave_approve`, `aave_supply`, `aave_withdraw`, `aave_repay`, `uni_swap`, `weth_wrap`, `weth_unwrap` and `uni_approve` on both testnets, with the same 2/10 USDC budgets. `--policy` reads the same fields from JSON and cannot be combined with other arm flags.

Firmware ceilings: 168 hours, 500 signatures, 0.5 ETH gas, 100,000 USDC per operation, 500,000 USDC total, 5 WETH per operation, 10 WETH total. Autonomous operations may be `aave_approve`, `aave_supply`, `aave_withdraw`, `aave_repay`, `uni_swap`, `uni_mint`, `uni_increase`, `uni_decrease`, `uni_collect`, `weth_wrap`, `weth_unwrap` and `uni_approve`. `uni_approve` covers ERC-20 `approve` to the Uniswap V3 NonfungiblePositionManager (`fee` 2) and SwapRouter02 (`fee` 3) on Ethereum Sepolia, for USDC or WETH, under the same per-operation and cumulative token budgets and gas budget as `aave_approve`; `aave_approve` still covers only `approve` to the Aave Pool (`fee` 1). `uni_mint` and `uni_increase` charge both the USDC and WETH budgets, and reject the whole charge if either budget is insufficient. `uni_decrease` and `uni_collect` do not spend those token budgets. `aave_borrow`, transfers, and LINK approval always need physical review. A grant above 24 hours, 50 signatures, 0.01 ETH gas, 100 USDC per operation, 500 USDC total, 0.005 WETH per operation, or 0.01 WETH total shows HIGH LIMITS on the T-Display and requires typing ARM_HIGH. `--hours` accepts 1 to 168. Nonces are tracked separately per chain. `uni_swap` charges the input token budget. Autonomous `aave_repay` is limited by the 10 LINK policy cap, the signature count and the gas budget. The T-Display lists the requested chains, operations, duration, signature limit and budgets before the button confirmation.

`aave_borrow` and `aave_repay` use Base Sepolia LINK. Approve LINK to the Aave pool with `{"op":"approve","chain_id":"84532","token":"LINK","amount":"1000000000000000000","fee":1}` before repaying.

## Local EIP-1193 bridge

For browser dApps, `gateway/local-bridge.mjs` serves a local EIP-1193 JSON-RPC endpoint on `http://127.0.0.1:8788`, and the Manifest V3 extension in `extension/` (Pixro) announces the wallet through EIP-6963. No WalletConnect, Reown Cloud, or other external relay is used. Start it with `.\tools\start-bridge.ps1`, which loads the serial credential from the DPAPI profile in `%LOCALAPPDATA%\Pixro-TDisplay` and removes `WALLET_SERIAL_PSK_HEX` from the environment on exit. The bridge decodes every `eth_sendTransaction` with `gateway/tx-decoder.mjs` into an allowlisted signer plan, so the device still builds the calldata and enforces policy itself.

Native agents require a separate PIXRO_AGENT_TOKEN. Browser origins are rejected in this mode. With `--autonomous`, the bridge requests autonomous signing only for plans covered by the twelve autonomous operations above: `aave_supply`, `aave_withdraw`, `aave_repay`, `uni_swap`, `uni_mint`, `uni_increase`, `uni_decrease`, `uni_collect`, `weth_wrap`, `weth_unwrap`, and `approve` to the Aave Pool (`fee` 1, `aave_approve`) or to the Uniswap V3 NonfungiblePositionManager or SwapRouter02 (`fee` 2 or 3, `uni_approve`). `aave_borrow`, `native_transfer`, and `erc20_transfer` are sent without `autonomous`, so they fall back to physical T-Display and button confirmation instead of being rejected. `personal_sign` requires physical approval. Typed signatures are disabled. Personal messages are sent with `autonomous: false`. See [docs/local-bridge.md](../docs/local-bridge.md) for setup and dApp compatibility details.
