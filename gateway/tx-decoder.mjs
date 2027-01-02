// Calldata -> structured plan decoder for the local EIP-1193 bridge (and dApp integrations).
// Pure (no I/O): converts an EIP-1193 eth_sendTransaction object into the exact
// plan schema accepted by gateway/transactions.mjs buildRequest(). Anything that
// is not an explicitly allowlisted operation is rejected with
// UnsupportedTransactionError so an untrusted dApp cannot smuggle calldata.
import {Interface, getAddress, ZeroAddress} from 'ethers';
import {NETWORKS, ABI, buildRequest} from './transactions.mjs';
import {findAllowlistedPool} from './robinhood.mjs';

export class UnsupportedTransactionError extends Error {
  constructor(message, code = 'UNSUPPORTED_TRANSACTION', details = undefined) {
    super(message);
    this.name = 'UnsupportedTransactionError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}
const fail = (message, code, details) => { throw new UnsupportedTransactionError(message, code, details); };

const UINT64 = (1n << 64n) - 1n;
export const MAX_UINT256 = (1n << 256n) - 1n;
const UINT128_MAX = (1n << 128n) - 1n;
export const DEADLINE_WINDOW = 600n;
export const CLAMP_DEADLINE_WINDOW = 540n;
export const DEFAULT_DEADLINE_OFFSET = 300n;
export const SUPPORTED_CHAINS = Object.freeze(['11155111', '84532', '8453', '42161', '56', '137', '4663']);

const ROUTER = new Interface([
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)',
  'function multicall(uint256 deadline,bytes[] data) payable returns (bytes[])',
  'function multicall(bytes[] data) payable returns (bytes[])'
]);
const MANAGER = new Interface([
  'function mint((address token0,address token1,uint24 fee,int24 tickLower,int24 tickUpper,uint256 amount0Desired,uint256 amount1Desired,uint256 amount0Min,uint256 amount1Min,address recipient,uint256 deadline)) payable returns (uint256,uint128,uint256,uint256)',
  'function increaseLiquidity((uint256 tokenId,uint256 amount0Desired,uint256 amount1Desired,uint256 amount0Min,uint256 amount1Min,uint256 deadline)) payable returns (uint128,uint256,uint256)',
  'function decreaseLiquidity((uint256 tokenId,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline)) payable returns (uint256,uint256)',
  'function collect((uint256 tokenId,address recipient,uint128 amount0Max,uint128 amount1Max)) payable returns (uint256,uint256)',
  'function burn(uint256) payable',
  'function multicall(bytes[] data) payable returns (bytes[])'
]);
const AAVE_POOL = new Interface([
  'function multicall(bytes[] data) returns (bytes[])',
  'function setUserEMode(uint8 categoryId)',
  'function setUserUseReserveAsCollateral(address asset, bool useAsCollateral)'
]);
const sel = (iface, name) => iface.getFunction(name).selector;
const SELECTORS = {
  approve: sel(ABI.erc20, 'approve'),
  transfer: sel(ABI.erc20, 'transfer'),
  wethDeposit: sel(ABI.weth9, 'deposit'),
  wethWithdraw: sel(ABI.weth9, 'withdraw'),
  aave_supply: sel(ABI.aave, 'supply'),
  aave_withdraw: sel(ABI.aave, 'withdraw'),
  aave_borrow: sel(ABI.aave, 'borrow'),
  aave_repay: sel(ABI.aave, 'repay'),
  aave_multicall: sel(AAVE_POOL, 'multicall'),
  aave_setUserEMode: sel(AAVE_POOL, 'setUserEMode'),
  aave_setCollateral: sel(AAVE_POOL, 'setUserUseReserveAsCollateral'),
  exactInputSingle: sel(ROUTER, 'exactInputSingle'),
  routerMulticallDeadline: sel(ROUTER, 'multicall(uint256,bytes[])'),
  routerMulticall: sel(ROUTER, 'multicall(bytes[])'),
  mint: sel(MANAGER, 'mint'),
  increaseLiquidity: sel(MANAGER, 'increaseLiquidity'),
  decreaseLiquidity: sel(MANAGER, 'decreaseLiquidity'),
  collect: sel(MANAGER, 'collect'),
  burn: sel(MANAGER, 'burn'),
  managerMulticall: sel(MANAGER, 'multicall(bytes[])'),
  acrossDeposit: sel(ABI.across, 'deposit'),
  acrossDepositNative: sel(ABI.acrossPeriphery, 'depositNative')
};

const lower = a => a.toLowerCase();
function addr(v, name) {
  if (typeof v !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(v)) fail(name + ' must be a 20-byte hex address', 'INVALID_ADDRESS');
  return getAddress(lower(v));
}
function quantity(v, name, fallback = 0n) {
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v === 'bigint') { if (v < 0n) fail(name + ' must be non-negative', 'INVALID_QUANTITY'); return v; }
  if (typeof v === 'number') { if (!Number.isSafeInteger(v) || v < 0) fail(name + ' must be a non-negative safe integer', 'INVALID_QUANTITY'); return BigInt(v); }
  if (typeof v === 'string') {
    if (/^0x[0-9a-fA-F]+$/.test(v)) return BigInt(v);
    if (/^(0|[1-9][0-9]*)$/.test(v)) return BigInt(v);
  }
  fail(name + ' must be a hex or decimal quantity', 'INVALID_QUANTITY');
}
function hexData(v) {
  if (v === undefined || v === null || v === '' || v === '0x') return '0x';
  if (typeof v !== 'string' || !/^0x([0-9a-fA-F]{2})*$/.test(v)) fail('data must be 0x-prefixed even-length hex', 'INVALID_DATA');
  return v.toLowerCase();
}
function planUint(v, name) {
  const n = BigInt(v);
  if (n > UINT64) fail(name + ' exceeds the uint64 range supported by the signer plan', 'AMOUNT_OUT_OF_RANGE');
  return n.toString();
}
function symbolOf(n, tokenAddr) {
  for (const [sym, a] of Object.entries(n.tokens)) if (lower(a) === lower(tokenAddr)) return sym;
  return null;
}
function requireWallet(a, wallet, what) {
  if (lower(a) !== lower(wallet)) fail(what + ' must be the agent wallet ' + wallet + ' (got ' + getAddress(lower(a)) + ')', 'RECIPIENT_MISMATCH');
}
function decodeWith(iface, name, data, label) {
  let parsed;
  try { parsed = iface.decodeFunctionData(name, data); }
  catch (e) { fail('Malformed ' + label + ' calldata: ' + (e.shortMessage ?? e.message), 'MALFORMED_CALLDATA'); }
  // Reject non-canonical encodings (trailing bytes / dirty padding) by re-encoding.
  let reencoded;
  try { reencoded = iface.encodeFunctionData(name, Array.from(parsed)); } catch { reencoded = null; }
  if (!reencoded || reencoded.toLowerCase() !== data.toLowerCase()) fail('Non-canonical ' + label + ' calldata encoding', 'MALFORMED_CALLDATA');
  return parsed;
}

function normalizeBlockTime(blockTime) {
  if (blockTime === undefined || blockTime === null) return null;
  return quantity(blockTime, 'blockTime');
}
// Deadlines: the firmware only accepts [block_time, block_time + 600].
// - within window (or block time unknown): kept as-is
// - expired: rejected
// - further than 600 s ahead: clamped to block_time + 600 when clampDeadlines, otherwise rejected
function checkDeadline(d, blockTime, clampDeadlines, notes) {
  d = BigInt(d);
  if (d > UINT64) fail('Deadline exceeds uint64 range', 'DEADLINE_OUT_OF_RANGE');
  if (blockTime === null) { notes.push('deadline not checked against block time (latest block timestamp unavailable)'); return d; }
  if (d < blockTime) fail('Deadline ' + d + ' is before the latest block time ' + blockTime, 'DEADLINE_EXPIRED');
  if (d > blockTime + CLAMP_DEADLINE_WINDOW) {
    if (!clampDeadlines) {
      if (d > blockTime + DEADLINE_WINDOW) fail('Deadline ' + d + ' is more than 600 s after the latest block time ' + blockTime, 'DEADLINE_TOO_FAR');
      return d;
    }
    notes.push('deadline ' + d + ' clamped to ' + (blockTime + CLAMP_DEADLINE_WINDOW) + ' (latest block + 540 s, 60 s clock-skew margin below signer 600 s limit)');
    return blockTime + CLAMP_DEADLINE_WINDOW;
  }
  return d;
}
function synthesizeDeadline(blockTime, notes, why) {
  if (blockTime === null) fail('Calldata carries no deadline (' + why + ') and the latest block timestamp is unavailable to synthesize one', 'BLOCK_TIME_REQUIRED');
  const d = blockTime + DEFAULT_DEADLINE_OFFSET;
  notes.push('deadline ' + d + ' synthesized (latest block + 300 s) because ' + why);
  return d;
}

export function normalizeChainId(chainId) {
  if (typeof chainId === 'number' && Number.isSafeInteger(chainId)) return String(chainId);
  if (typeof chainId === 'bigint') return chainId.toString();
  if (typeof chainId === 'string') {
    let s = chainId.trim();
    if (s.startsWith('eip155:')) s = s.slice(7);
    if (/^0x[0-9a-fA-F]+$/.test(s)) return BigInt(s).toString();
    if (/^[0-9]+$/.test(s)) return BigInt(s).toString();
  }
  fail('Unsupported chainId: ' + String(chainId), 'UNSUPPORTED_CHAIN');
}

// Ops whose plan needs token/token_out/fee that are not present in the calldata
// (they live in the NFPM position). Returns the position id or null.
export function positionLookupId(tx) {
  const data = typeof tx?.data === 'string' ? tx.data.toLowerCase() : (typeof tx?.input === 'string' ? tx.input.toLowerCase() : '0x');
  if (data.length < 10) return null;
  let selector = data.slice(0, 10), body = data;
  if (selector === SELECTORS.managerMulticall) {
    try {
      const [calls] = MANAGER.decodeFunctionData('multicall(bytes[])', data);
      if (calls.length !== 1) return null;
      body = calls[0].toLowerCase(); selector = body.slice(0, 10);
    } catch { return null; }
  }
  if (selector === SELECTORS.burn) {
    try { return MANAGER.decodeFunctionData('burn', body)[0].toString(); } catch { return null; }
  }
  const names = {[SELECTORS.increaseLiquidity]: 'increaseLiquidity', [SELECTORS.decreaseLiquidity]: 'decreaseLiquidity', [SELECTORS.collect]: 'collect'};
  const name = names[selector];
  if (!name) return null;
  try { return MANAGER.decodeFunctionData(name, body)[0].tokenId.toString(); } catch { return null; }
}

/**
 * Decode an EIP-1193 eth_sendTransaction params object into a signer plan.
 * @param {object} tx {from, to, data|input, value, chainId?}
 * @param {string|number} chainId 11155111 | 84532 (or eip155:...)
 * @param {object} opts
 * @param {string} opts.wallet agent wallet address (required)
 * @param {string|number|bigint} [opts.blockTime] latest block timestamp
 * @param {boolean} [opts.clampDeadlines=true]
 * @param {object} [opts.position] {position_id, token0, token1, fee, owner?} for increase/decrease/collect
 * @param {boolean} [opts.autonomous] set plan.autonomous
 * @param {bigint|string} [opts.resolvedMaxAmount] bounded amount substituted when an Aave
 *   withdraw/repay carries MaxUint256 (MAX), or when an ERC-20 approve carries MaxUint256
 *   (capped to the wallet token balance); resolved on-chain by the bridge beforehand
 * @returns {{plan: object, notes: string[], decoded: object}}
 */
export function decodeTransaction(tx, chainId, opts = {}) {
  if (!tx || typeof tx !== 'object' || Array.isArray(tx)) fail('Transaction params must be an object', 'INVALID_PARAMS');
  const chain = normalizeChainId(chainId);
  const n = NETWORKS[chain];
  if (!n || !SUPPORTED_CHAINS.includes(chain)) fail('Unsupported chainId: ' + chain + ' (supported: ' + SUPPORTED_CHAINS.join(', ') + ')', 'UNSUPPORTED_CHAIN');
  if (tx.chainId !== undefined && tx.chainId !== null && normalizeChainId(tx.chainId) !== chain)
    fail('Transaction chainId ' + tx.chainId + ' differs from session chain ' + chain, 'CHAIN_MISMATCH');
  if (!opts.wallet) fail('Wallet address is required to decode', 'WALLET_REQUIRED');
  const wallet = addr(opts.wallet, 'wallet');
  if (tx.from !== undefined && tx.from !== null) {
    if (lower(addr(tx.from, 'from')) !== lower(wallet)) fail('Transaction from ' + tx.from + ' is not the agent wallet ' + wallet, 'FROM_MISMATCH');
  }
  if (tx.to === undefined || tx.to === null || tx.to === '') fail('Contract creation is not supported', 'CONTRACT_CREATION');
  const to = addr(tx.to, 'to');
  const data = hexData(tx.data ?? tx.input);
  const value = quantity(tx.value, 'value');
  const blockTime = normalizeBlockTime(opts.blockTime);
  const clampDeadlines = opts.clampDeadlines !== false;
  const notes = [];
  let plan, decoded = {};

  if (data === '0x') {
    if (value === 0n) fail('Empty calldata with zero value is not a supported operation', 'UNSUPPORTED_SELECTOR');
    if (lower(to) === lower(wallet)) notes.push('native transfer to self');
    plan = {op: 'native_transfer', chain_id: chain, recipient: to, amount: planUint(value, 'amount')};
    decoded = {kind: 'native_transfer'};
  } else {
    if (data.length < 10) fail('Calldata shorter than a 4-byte selector', 'UNSUPPORTED_SELECTOR');
    const selector = data.slice(0, 10);
    const isWethDeposit = chain === '11155111' && n.tokens.WETH && lower(to) === lower(n.tokens.WETH) && selector === SELECTORS.wethDeposit;
    const isAcrossDepositNative = chain === '42161' && n.acrossPeriphery && lower(to) === lower(n.acrossPeriphery) && selector === SELECTORS.acrossDepositNative;
    if (value !== 0n && !isWethDeposit && !isAcrossDepositNative) fail('Non-zero value is only allowed for native ETH transfers, WETH deposit(), and Across depositNative()', 'UNEXPECTED_VALUE');
    const tokens = Object.values(n.tokens).map(lower);

    if (isWethDeposit) {
      if (data !== SELECTORS.wethDeposit) fail('Malformed WETH9 deposit() calldata (unexpected trailing bytes)', 'MALFORMED_CALLDATA');
      if (value === 0n) fail('WETH9 deposit() requires a positive ETH value', 'UNSUPPORTED_ARGUMENT');
      plan = {op: 'weth_wrap', chain_id: chain, amount: planUint(value, 'amount')};
      decoded = {kind: 'weth_wrap'};
    } else if (chain === '11155111' && n.tokens.WETH && lower(to) === lower(n.tokens.WETH) && selector === SELECTORS.wethWithdraw) {
      const [amount] = decodeWith(ABI.weth9, 'withdraw', data, 'withdraw');
      if (amount === 0n) fail('WETH9 withdraw() requires a positive WETH amount', 'UNSUPPORTED_ARGUMENT');
      plan = {op: 'weth_unwrap', chain_id: chain, amount: planUint(amount, 'amount')};
      decoded = {kind: 'weth_unwrap'};
    } else if (tokens.includes(lower(to))) {
      if (selector === SELECTORS.transfer) {
        const [recipient, amount] = decodeWith(ABI.erc20, 'transfer', data, 'transfer');
        if (lower(recipient) === '0x0000000000000000000000000000000000000000') fail('ERC-20 transfer recipient cannot be the zero address', 'INVALID_ADDRESS');
        if (amount === 0n) fail('ERC-20 transfer requires a positive amount', 'UNSUPPORTED_ARGUMENT');
        if (lower(recipient) === lower(wallet)) notes.push('erc20 transfer to self');
        const recip = getAddress(lower(recipient));
        const token = symbolOf(n, to);
        plan = {op: 'erc20_transfer', chain_id: chain, token, recipient: recip, amount: planUint(amount, 'amount')};
        decoded = {kind: 'erc20_transfer', token, recipient: recip};
      } else if (selector === SELECTORS.approve) {
      const [spender, amount] = decodeWith(ABI.erc20, 'approve', data, 'approve');
      let fee = null;
      if (n.aave && lower(spender) === lower(n.aave)) fee = 1;
      else if (n.manager && lower(spender) === lower(n.manager)) fee = 2;
      else if (n.router && lower(spender) === lower(n.router)) fee = 3;
      else if (n.acrossSpokePool && lower(spender) === lower(n.acrossSpokePool)) fee = 4;
      if (fee === null) fail('Approve spender ' + getAddress(lower(spender)) + ' is not allowlisted on ' + n.name, 'SPENDER_NOT_ALLOWLISTED');
      let approveAmount = amount;
      if (chain === '4663' || fee === 4) {
        if (amount === 0n) fail('Exact approval amount must be > 0', 'UNSUPPORTED_ARGUMENT');
        if (amount === MAX_UINT256) fail('Unlimited ERC-20 approval (MaxUint256) is forbidden on ' + n.name + ' / Across; use exact amount', 'UNLIMITED_APPROVAL_BLOCKED');
      }
      if (amount === MAX_UINT256) {
        // Unlimited approvals are never signed as MaxUint256. The bridge resolves the wallet's
        // current token balance on-chain and passes it as opts.resolvedMaxAmount (bounded cap).
        if (opts.resolvedMaxAmount === undefined || opts.resolvedMaxAmount === null)
          fail('Unlimited ERC-20 approval (MaxUint256) must be capped to the wallet token balance before signing', 'MAX_RESOLUTION_REQUIRED');
        const resolved = quantity(opts.resolvedMaxAmount, 'resolvedMaxAmount');
        if (resolved === 0n) fail('No token balance available to approve', 'ZERO_BALANCE');
        if (resolved >= MAX_UINT256) fail('Resolved approval cap must be a bounded amount, not MaxUint256', 'UNLIMITED_APPROVAL_BLOCKED');
        approveAmount = resolved;
        notes.push('Unlimited ERC-20 approval (MaxUint256) capped on-chain to wallet balance ' + resolved.toString());
      }
      plan = {op: 'approve', chain_id: chain, token: symbolOf(n, to), amount: planUint(approveAmount, 'amount'), fee};
      decoded = {kind: 'approve', spender: getAddress(lower(spender))};
      } else {
        fail('Unsupported ERC-20 selector ' + selector + ' (only approve and transfer are supported)', 'UNSUPPORTED_SELECTOR');
      }
    } else if (n.aave && lower(to) === lower(n.aave)) {
      if (selector === SELECTORS.aave_multicall) plan = decodeAaveMulticall(data, n, chain, wallet, decoded = {}, opts, notes);
      else plan = decodeAave(selector, data, n, chain, wallet, decoded = {}, opts);
    } else if (n.router && lower(to) === lower(n.router)) {
      plan = decodeRouter(selector, data, n, chain, wallet, blockTime, clampDeadlines, notes, decoded = {});
    } else if (n.manager && lower(to) === lower(n.manager)) {
      plan = decodeManager(selector, data, n, chain, wallet, blockTime, clampDeadlines, notes, opts.position, decoded = {});
    } else if (n.acrossSpokePool && lower(to) === lower(n.acrossSpokePool)) {
      plan = decodeAcrossDeposit(selector, data, n, chain, wallet, blockTime, notes, decoded = {});
    } else if (isAcrossDepositNative) {
      plan = decodeAcrossDepositNative(selector, data, value, n, chain, wallet, blockTime, notes, decoded = {});
    } else {
      fail('Target contract ' + to + ' is not allowlisted on ' + n.name, 'TARGET_NOT_ALLOWLISTED');
    }
  }
  if (opts.autonomous !== undefined) {
    if (typeof opts.autonomous !== 'boolean') fail('autonomous must be boolean', 'INVALID_PARAMS');
    plan.autonomous = opts.autonomous;
  }
  // Final guard: the reconstructed plan must be accepted by the existing pipeline.
  const tf = {nonce: '0', gas_limit: '100000', max_fee_per_gas: '2', max_priority_fee_per_gas: '1'};
  if (blockTime !== null) tf.block_time = blockTime.toString();
  else if (plan.deadline !== undefined) tf.block_time = plan.deadline;
  try { buildRequest(plan, wallet, tf); }
  catch (e) { fail('Decoded plan rejected by signer policy: ' + e.message, 'POLICY_REJECTED', {plan}); }
  return {plan, notes, decoded};
}

function aaveToken(n, a, allowed, what) {
  const sym = symbolOf(n, a);
  if (!sym || !allowed.includes(sym)) fail('Aave ' + what + ' asset ' + getAddress(lower(a)) + ' is not allowed (' + allowed.join('/') + ')', 'TOKEN_NOT_ALLOWLISTED');
  return sym;
}
// Aave MAX (MaxUint256) means "everything". The signer plan only carries uint64 amounts, so the
// bridge resolves the bounded amount on-chain and passes it as opts.resolvedMaxAmount.
function aaveAmount(amount, opts, kind) {
  if (amount !== MAX_UINT256) return planUint(amount, 'amount');
  if (opts.resolvedMaxAmount === undefined || opts.resolvedMaxAmount === null)
    fail('Aave ' + kind + ' MAX (MaxUint256) must be resolved to a bounded on-chain amount before signing', 'MAX_RESOLUTION_REQUIRED');
  const resolved = quantity(opts.resolvedMaxAmount, 'resolvedMaxAmount');
  if (resolved === 0n) {
    if (kind === 'withdraw') fail('No supplied balance available to withdraw', 'NOTHING_TO_WITHDRAW');
    fail('No token balance available to repay the variable debt', 'NOTHING_TO_REPAY');
  }
  return planUint(resolved, 'amount');
}
function decodeAave(selector, data, n, chain, wallet, decoded, opts = {}) {
  if (selector === SELECTORS.aave_supply) {
    const [asset, amount, onBehalfOf, referral] = decodeWith(ABI.aave, 'supply', data, 'Aave supply');
    requireWallet(onBehalfOf, wallet, 'Aave supply onBehalfOf');
    if (referral !== 0n) fail('Aave referral code must be 0', 'UNSUPPORTED_ARGUMENT');
    decoded.kind = 'aave_supply';
    return {op: 'aave_supply', chain_id: chain, token: aaveToken(n, asset, chain === '56' ? ['USDC', 'USDT'] : ['USDC'], 'supply'), amount: planUint(amount, 'amount')};
  }
  if (selector === SELECTORS.aave_withdraw) {
    const [asset, amount, to] = decodeWith(ABI.aave, 'withdraw', data, 'Aave withdraw');
    requireWallet(to, wallet, 'Aave withdraw recipient');
    decoded.kind = 'aave_withdraw';
    return {op: 'aave_withdraw', chain_id: chain, token: aaveToken(n, asset, chain === '56' ? ['USDC', 'USDT'] : ['USDC'], 'withdraw'), amount: aaveAmount(amount, opts, 'withdraw')};
  }
  if (selector === SELECTORS.aave_borrow) {
    const [asset, amount, mode, referral, onBehalfOf] = decodeWith(ABI.aave, 'borrow', data, 'Aave borrow');
    requireWallet(onBehalfOf, wallet, 'Aave borrow onBehalfOf');
    if (mode !== 2n) fail('Aave borrow must use variable interest rate mode (2)', 'UNSUPPORTED_ARGUMENT');
    if (referral !== 0n) fail('Aave referral code must be 0', 'UNSUPPORTED_ARGUMENT');
    decoded.kind = 'aave_borrow';
    return {op: 'aave_borrow', chain_id: chain, token: aaveToken(n, asset, ['LINK'], 'borrow'), amount: planUint(amount, 'amount')};
  }
  if (selector === SELECTORS.aave_repay) {
    const [asset, amount, mode, onBehalfOf] = decodeWith(ABI.aave, 'repay', data, 'Aave repay');
    requireWallet(onBehalfOf, wallet, 'Aave repay onBehalfOf');
    if (mode !== 2n) fail('Aave repay must use variable interest rate mode (2)', 'UNSUPPORTED_ARGUMENT');
    decoded.kind = 'aave_repay';
    return {op: 'aave_repay', chain_id: chain, token: aaveToken(n, asset, ['LINK'], 'repay'), amount: aaveAmount(amount, opts, 'repay')};
  }
  fail('Unsupported Aave Pool selector ' + selector, 'UNSUPPORTED_SELECTOR');
}

function swapPlan(p, n, chain, wallet, deadline) {
  requireWallet(p.recipient, wallet, 'Swap recipient');
  if (p.sqrtPriceLimitX96 !== 0n) fail('Swap sqrtPriceLimitX96 must be 0', 'UNSUPPORTED_ARGUMENT');
  const a = symbolOf(n, p.tokenIn), b = symbolOf(n, p.tokenOut);
  if (!a || !b) fail('Swap token is not allowlisted on ' + n.name, 'TOKEN_NOT_ALLOWLISTED');
  if (a === b) fail('Swap tokens must differ', 'UNSUPPORTED_ARGUMENT');
  const fee = Number(p.fee);
  if (![100, 500, 3000, 10000].includes(fee)) fail('Unsupported pool fee ' + fee, 'UNSUPPORTED_ARGUMENT');
  if (p.amountIn === 0n) fail('Swap amountIn must be > 0', 'UNSUPPORTED_ARGUMENT');
  if (p.amountOutMinimum === 0n) fail('Swap amountOutMinimum must be > 0', 'UNSUPPORTED_ARGUMENT');
  if (chain === '4663' && !findAllowlistedPool(a, b, fee)) fail('Swap pool ' + a + '/' + b + ' fee ' + fee + ' is not allowlisted on Robinhood Chain', 'POOL_NOT_ALLOWLISTED');
  return {op: 'uni_swap', chain_id: chain, token: a, token_out: b, amount: planUint(p.amountIn, 'amount'), min_amount: planUint(p.amountOutMinimum, 'min_amount'), fee, deadline: deadline.toString()};
}
function singleCall(calls, label) {
  if (calls.length !== 1) fail(label + ' must contain exactly one inner call (got ' + calls.length + ')', 'UNSUPPORTED_MULTICALL');
  const inner = calls[0].toLowerCase();
  if (inner.length < 10) fail(label + ' inner call is shorter than a selector', 'UNSUPPORTED_SELECTOR');
  return inner;
}
function decodeRouter(selector, data, n, chain, wallet, blockTime, clampDeadlines, notes, decoded) {
  let inner = data, deadline = null, wrapper = 'direct';
  if (selector === SELECTORS.routerMulticallDeadline) {
    const [d, calls] = decodeWith(ROUTER, 'multicall(uint256,bytes[])', data, 'SwapRouter02 multicall');
    inner = singleCall(calls, 'SwapRouter02 multicall'); deadline = d; wrapper = 'multicall(uint256,bytes[])';
  } else if (chain === '4663') {
    fail('Robinhood Chain swaps must use SwapRouter02 multicall(uint256,bytes[]) with explicit deadline', 'UNSUPPORTED_SELECTOR');
  } else if (selector === SELECTORS.routerMulticall) {
    const [calls] = decodeWith(ROUTER, 'multicall(bytes[])', data, 'SwapRouter02 multicall');
    inner = singleCall(calls, 'SwapRouter02 multicall'); wrapper = 'multicall(bytes[])';
  } else if (selector !== SELECTORS.exactInputSingle) {
    fail('Unsupported SwapRouter02 selector ' + selector, 'UNSUPPORTED_SELECTOR');
  }
  if (inner.slice(0, 10) !== SELECTORS.exactInputSingle) fail('Unsupported SwapRouter02 inner selector ' + inner.slice(0, 10) + ' (only exactInputSingle)', 'UNSUPPORTED_SELECTOR');
  const [p] = decodeWith(ROUTER, 'exactInputSingle', inner, 'exactInputSingle');
  if (chain === '4663') {
    if (blockTime !== null) {
      if (deadline < blockTime) fail('Swap deadline is in the past', 'DEADLINE_EXPIRED');
      if (deadline > blockTime + 300n) fail('Robinhood Chain swap deadline must be <= 5 minutes (300s)', 'DEADLINE_TOO_FAR');
    }
    decoded.forcePhysical = true;
  } else {
    if (deadline !== null) deadline = checkDeadline(deadline, blockTime, clampDeadlines, notes);
    else deadline = synthesizeDeadline(blockTime, notes, wrapper === 'direct' ? 'direct exactInputSingle' : 'multicall(bytes[]) has no deadline');
  }
  decoded.kind = 'uni_swap'; decoded.wrapper = wrapper;
  return swapPlan(p, n, chain, wallet, deadline);
}

function sortedPair(n) { return [n.tokens.USDC, n.tokens.WETH].sort((x, y) => (BigInt(x) < BigInt(y) ? -1 : 1)); }
function poolFee(f) {
  const fee = Number(f);
  if (![100, 500, 3000, 10000].includes(fee)) fail('Unsupported pool fee ' + fee, 'UNSUPPORTED_ARGUMENT');
  return fee;
}
function positionTokens(n, chain, position, tokenId, wallet) {
  if (!position) fail('Position #' + tokenId + ' metadata (token0, token1, fee) is required to rebuild the plan', 'POSITION_LOOKUP_REQUIRED');
  if (position.position_id !== undefined && String(position.position_id) !== String(tokenId)) fail('Position metadata id mismatch', 'POSITION_MISMATCH');
  if (position.owner !== undefined && position.owner !== null) requireWallet(position.owner, wallet, 'Position owner');
  const fee = poolFee(position.fee);
  if (chain === '4663') {
    const sym0 = symbolOf(n, position.token0), sym1 = symbolOf(n, position.token1);
    if (!sym0 || !sym1 || BigInt(position.token0) >= BigInt(position.token1) || !findAllowlistedPool(sym0, sym1, fee))
      fail('Position #' + tokenId + ' pool is not allowlisted on Robinhood Chain', 'POOL_NOT_ALLOWLISTED');
    return {token: sym0, token_out: sym1, fee};
  }
  const [s0, s1] = sortedPair(n);
  if (lower(position.token0) !== lower(s0) || lower(position.token1) !== lower(s1)) fail('Position #' + tokenId + ' token pair is outside policy', 'POSITION_MISMATCH');
  return {token: symbolOf(n, s0), token_out: symbolOf(n, s1), fee};
}
function decodeManager(selector, data, n, chain, wallet, blockTime, clampDeadlines, notes, position, decoded) {
  let body = data, wrapper = 'direct';
  if (selector === SELECTORS.managerMulticall) {
    const [calls] = decodeWith(MANAGER, 'multicall(bytes[])', data, 'NFPM multicall');
    body = singleCall(calls, 'NFPM multicall'); wrapper = 'multicall(bytes[])';
  }
  const s = body.slice(0, 10);
  decoded.wrapper = wrapper;
  if (s === SELECTORS.mint) {
    const [p] = decodeWith(MANAGER, 'mint', body, 'mint');
    requireWallet(p.recipient, wallet, 'Mint recipient');
    const fee = poolFee(p.fee);
    let sym0, sym1;
    if (chain === '4663') {
      sym0 = symbolOf(n, p.token0); sym1 = symbolOf(n, p.token1);
      if (!sym0 || !sym1 || BigInt(p.token0) >= BigInt(p.token1) || !findAllowlistedPool(sym0, sym1, fee))
        fail('Mint pool ' + (sym0 ?? p.token0) + '/' + (sym1 ?? p.token1) + ' fee ' + fee + ' is not allowlisted on Robinhood Chain', 'POOL_NOT_ALLOWLISTED');
    } else {
      const [s0, s1] = sortedPair(n);
      if (lower(p.token0) !== lower(s0) || lower(p.token1) !== lower(s1)) fail('Mint token pair must be the allowlisted USDC/WETH pair sorted by address', 'TOKEN_NOT_ALLOWLISTED');
      sym0 = symbolOf(n, s0); sym1 = symbolOf(n, s1);
    }
    const lo = Number(p.tickLower), hi = Number(p.tickUpper);
    if (lo >= hi) fail('Invalid tick range', 'UNSUPPORTED_ARGUMENT');
    const dl = checkDeadline(p.deadline, blockTime, clampDeadlines, notes);
    if (chain === '4663' && blockTime !== undefined && blockTime !== null && dl > BigInt(blockTime) + 300n)
      fail('Robinhood Chain LP deadline must be <= 5 minutes (300s)', 'DEADLINE_TOO_FAR');
    decoded.kind = 'uni_mint';
    return {op: 'uni_mint', chain_id: chain, token: sym0, token_out: sym1, fee, tick_lower: lo, tick_upper: hi,
      amount: planUint(p.amount0Desired, 'amount'), amount2: planUint(p.amount1Desired, 'amount2'),
      min_amount: planUint(p.amount0Min, 'min_amount'), min_amount2: planUint(p.amount1Min, 'min_amount2'),
      deadline: dl.toString()};
  }
  if (s === SELECTORS.increaseLiquidity) {
    const [p] = decodeWith(MANAGER, 'increaseLiquidity', body, 'increaseLiquidity');
    const id = planUint(p.tokenId, 'position_id');
    decoded.kind = 'uni_increase';
    return {op: 'uni_increase', chain_id: chain, ...positionTokens(n, chain, position, id, wallet), position_id: id,
      amount: planUint(p.amount0Desired, 'amount'), amount2: planUint(p.amount1Desired, 'amount2'),
      min_amount: planUint(p.amount0Min, 'min_amount'), min_amount2: planUint(p.amount1Min, 'min_amount2'),
      deadline: checkDeadline(p.deadline, blockTime, clampDeadlines, notes).toString()};
  }
  if (s === SELECTORS.decreaseLiquidity) {
    const [p] = decodeWith(MANAGER, 'decreaseLiquidity', body, 'decreaseLiquidity');
    const id = planUint(p.tokenId, 'position_id');
    decoded.kind = 'uni_decrease';
    return {op: 'uni_decrease', chain_id: chain, ...positionTokens(n, chain, position, id, wallet), position_id: id,
      liquidity: planUint(p.liquidity, 'liquidity'),
      min_amount: planUint(p.amount0Min, 'min_amount'), min_amount2: planUint(p.amount1Min, 'min_amount2'),
      deadline: checkDeadline(p.deadline, blockTime, clampDeadlines, notes).toString()};
  }
  if (s === SELECTORS.collect) {
    const [p] = decodeWith(MANAGER, 'collect', body, 'collect');
    requireWallet(p.recipient, wallet, 'Collect recipient');
    if (p.amount0Max !== UINT128_MAX || p.amount1Max !== UINT128_MAX) fail('Collect must request the maximum amount0Max/amount1Max (uint128 max)', 'UNSUPPORTED_ARGUMENT');
    const id = planUint(p.tokenId, 'position_id');
    decoded.kind = 'uni_collect';
    const dl = chain === '4663' && blockTime !== undefined && blockTime !== null ? (BigInt(blockTime) + 240n) : synthesizeDeadline(blockTime, notes, 'collect carries no deadline');
    return {op: 'uni_collect', chain_id: chain, ...positionTokens(n, chain, position, id, wallet), position_id: id,
      deadline: dl.toString()};
  }
  if (s === SELECTORS.burn) {
    const [tokenId] = decodeWith(MANAGER, 'burn', body, 'burn');
    const id = planUint(tokenId, 'position_id');
    const dl = chain === '4663' && blockTime !== undefined && blockTime !== null ? (BigInt(blockTime) + 240n) : synthesizeDeadline(blockTime, notes, 'burn carries no deadline');
    decoded.kind = 'uni_burn';
    return {op: 'uni_burn', chain_id: chain, ...positionTokens(n, chain, position, id, wallet), position_id: id,
      deadline: dl.toString()};
  }
  fail('Unsupported NonfungiblePositionManager selector ' + s, 'UNSUPPORTED_SELECTOR');
}


// Aave v3.4+ Pool multicall(bytes[]). The flashed firmware builds the calldata itself from a
// single-op plan and only knows the existing op names, so a validated bundle is mapped onto the
// ONE value-moving Aave op it contains (supply/withdraw/borrow/repay). Harmless config calls
// (setUserEMode, setUserUseReserveAsCollateral) are decoded and checked and listed in the
// notes/summary, but cannot be carried in the signed calldata. The bridge forces every
// multicall to physical T-Display button confirmation (decoded.forcePhysical).
export const MAX_AAVE_MULTICALL_CALLS = 4;
function tokenDecimals(sym) { return sym === 'USDC' || sym === 'USDT' ? 6 : 18; }
function humanAmount(raw, sym) {
  const d = tokenDecimals(sym), v = BigInt(raw), base = 10n ** BigInt(d);
  const frac = (v % base).toString().padStart(d, '0').replace(/0+$/, '');
  return (v / base).toString() + (frac ? '.' + frac : '');
}
function decodeAaveMulticall(data, n, chain, wallet, decoded, opts, notes) {
  const [calls] = decodeWith(AAVE_POOL, 'multicall', data, 'Aave Pool multicall');
  if (calls.length === 0) fail('Aave Pool multicall is empty', 'UNSUPPORTED_ARGUMENT');
  if (calls.length > MAX_AAVE_MULTICALL_CALLS) fail('Aave Pool multicall has ' + calls.length + ' calls (max ' + MAX_AAVE_MULTICALL_CALLS + ')', 'UNSUPPORTED_ARGUMENT');
  const primary = [];
  const summary = [];
  const inner = [];
  calls.forEach((raw, i) => {
    const c = raw.toLowerCase();
    const label = 'Aave Pool multicall item #' + (i + 1);
    if (c.length < 10) fail(label + ' is shorter than a selector', 'UNSUPPORTED_SELECTOR');
    const s = c.slice(0, 10);
    if (s === SELECTORS.aave_multicall) fail(label + ' is a nested multicall, which is not supported', 'UNSUPPORTED_SELECTOR');
    if ([SELECTORS.aave_supply, SELECTORS.aave_withdraw, SELECTORS.aave_borrow, SELECTORS.aave_repay].includes(s)) {
      const sub = {};
      const plan = decodeAave(s, c, n, chain, wallet, sub, opts);
      primary.push(plan);
      inner.push({kind: sub.kind, plan});
      summary.push(plan.op.replace('aave_', '') + ' ' + humanAmount(plan.amount, plan.token) + ' ' + plan.token);
      return;
    }
    if (s === SELECTORS.aave_setUserEMode) {
      const [category] = decodeWith(AAVE_POOL, 'setUserEMode', c, label + ' setUserEMode');
      inner.push({kind: 'setUserEMode', categoryId: Number(category)});
      summary.push('setEMode ' + category.toString());
      return;
    }
    if (s === SELECTORS.aave_setCollateral) {
      const [asset, use] = decodeWith(AAVE_POOL, 'setUserUseReserveAsCollateral', c, label + ' setUserUseReserveAsCollateral');
      const sym = aaveToken(n, asset, chain === '56' ? ['USDC', 'USDT'] : ['USDC'], 'collateral');
      inner.push({kind: 'setUserUseReserveAsCollateral', token: sym, useAsCollateral: use});
      summary.push('setCollateral ' + sym + ' ' + (use ? 'on' : 'off'));
      return;
    }
    fail('Unsupported Aave Pool multicall inner selector ' + s + ' in item #' + (i + 1), 'UNSUPPORTED_SELECTOR');
  });
  if (primary.length !== 1)
    fail('Aave Pool multicall must contain exactly one supply/withdraw/borrow/repay call (found ' + primary.length + '); the signer can only sign a single Aave operation', 'UNSUPPORTED_ARGUMENT');
  const plan = primary[0];
  const text = summary.join(' + ');
  decoded.kind = 'aave_multicall';
  decoded.forcePhysical = true;
  decoded.summary = text;
  decoded.inner = inner;
  decoded.signedOp = plan.op;
  notes.push('Aave Pool multicall decoded: ' + text);
  const configs = inner.filter(x => x.kind === 'setUserEMode' || x.kind === 'setUserUseReserveAsCollateral');
  if (configs.length) notes.push('Signer firmware can only encode a single ' + plan.op + '; the bundled config call(s) ' + configs.map(x => x.kind === 'setUserEMode' ? 'setUserEMode(' + x.categoryId + ')' : 'setUserUseReserveAsCollateral(' + x.token + ', ' + x.useAsCollateral + ')').join(', ') + ' are checked but NOT included in the signed transaction');
  notes.push('Aave Pool multicall always requires physical T-Display button confirmation');
  return plan;
}

// Detects an Aave withdraw/repay whose amount is MaxUint256 (the dApp MAX button) so the
// bridge can resolve a bounded amount on-chain before decoding. Pure; returns null when the
// transaction is not such a MAX request (the decoder then validates/rejects it normally).
export function aaveMaxAmountRequest(tx, chainId) {
  try {
    const chain = normalizeChainId(chainId);
    const n = NETWORKS[chain];
    if (!n || !n.aave || !tx || typeof tx !== 'object') return null;
    if (typeof tx.to !== 'string' || lower(tx.to) !== lower(n.aave)) return null;
    const data = hexData(tx.data ?? tx.input);
    if (data.length < 10) return null;
    const selector = data.slice(0, 10);
    if (selector === SELECTORS.aave_withdraw) {
      const [asset, amount] = decodeWith(ABI.aave, 'withdraw', data, 'Aave withdraw');
      return amount === MAX_UINT256 ? {op: 'aave_withdraw', asset: getAddress(lower(asset))} : null;
    }
    if (selector === SELECTORS.aave_repay) {
      const [asset, amount] = decodeWith(ABI.aave, 'repay', data, 'Aave repay');
      return amount === MAX_UINT256 ? {op: 'aave_repay', asset: getAddress(lower(asset))} : null;
    }
    return null;
  } catch { return null; }
}

// Detects an ERC-20 approve(spender, MaxUint256) on an allowlisted token for an allowlisted
// spender (Aave Pool / NFPM / SwapRouter) so the bridge can cap it to the wallet balance
// on-chain before decoding. Pure; returns null otherwise (the decoder then validates/rejects).
export function erc20UnlimitedApproveRequest(tx, chainId) {
  try {
    const chain = normalizeChainId(chainId);
    if (chain === '4663') return null; // Robinhood Chain forbids MaxUint256 approvals (exact amounts only)
    const n = NETWORKS[chain];
    if (!n || !tx || typeof tx !== 'object' || typeof tx.to !== 'string') return null;
    const symbol = symbolOf(n, tx.to);
    if (!symbol) return null;
    const data = hexData(tx.data ?? tx.input);
    if (data.length < 10 || data.slice(0, 10) !== SELECTORS.approve) return null;
    const [spender, amount] = decodeWith(ABI.erc20, 'approve', data, 'approve');
    if (amount !== MAX_UINT256) return null;
    const s = lower(spender);
    const allowlisted = (n.aave && s === lower(n.aave)) || (n.manager && s === lower(n.manager)) || (n.router && s === lower(n.router));
    if (!allowlisted) return null;
    return {token: getAddress(lower(tx.to)), spender: getAddress(s), symbol};
  } catch { return null; }
}

// Firmware autonomous sessions only cover these operations. approve is autonomous when the
// spender is the Aave Pool (fee === 1, policy op aave_approve) or the Uniswap V3
// NonfungiblePositionManager / SwapRouter02 (fee === 2 / 3, policy op uni_approve), provided
// that op is armed. native_transfer, aave_borrow, erc20_transfer and approves to any other
// spender always require physical T-Display button confirmation.
export const AUTONOMOUS_OPS = Object.freeze(['aave_supply', 'aave_withdraw', 'aave_repay', 'uni_swap', 'uni_mint', 'uni_increase', 'uni_decrease', 'uni_collect', 'weth_wrap', 'weth_unwrap']);
export function isAutonomousEligible(plan) {
  if (String(plan?.chain_id) === '4663') return false;
  if (!plan || typeof plan !== 'object') return false;
  if (plan.op === 'approve') return plan.fee === 1 || plan.fee === 2 || plan.fee === 3;
  return AUTONOMOUS_OPS.includes(plan.op);
}

function bytes32ToAddress(b32, label) {
  if (typeof b32 !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(b32)) fail(label + ' must be bytes32', 'MALFORMED_CALLDATA');
  if (!/^0x0{24}[0-9a-fA-F]{40}$/.test(b32)) fail(label + ' is not a zero-padded EVM address', 'INVALID_ADDRESS');
  return getAddress('0x' + b32.slice(26).toLowerCase());
}
function stripAcrossIntegratorTag(data, canonicalBytes, notes) {
  const bytes = (data.length - 2) / 2;
  if (bytes === canonicalBytes) return data;
  if (bytes === canonicalBytes + 3) {
    notes.push('Across calldata carries 3-byte integrator tag 0x' + data.slice(-6) + ' (stripped to canonical ABI bytes for device signing)');
    return data.slice(0, 2 + canonicalBytes * 2);
  }
  return data;
}
function decodeAcrossDeposit(selector, data, n, chain, wallet, blockTime, notes, decoded) {
  if (selector !== SELECTORS.acrossDeposit) fail('Unsupported Across SpokePool selector ' + selector + ' (only deposit 0xad5425c6)', 'UNSUPPORTED_SELECTOR');
  const clean = stripAcrossIntegratorTag(data, 420, notes);
  const [depositorB32, recipientB32, inTokB32, outTokB32, inputAmount, outputAmount, destChainId, exclusiveRelayerB32, quoteTimestamp, fillDeadline, exclusivityParameter, message] =
    decodeWith(ABI.across, 'deposit', clean, 'Across deposit');
  const depositor = bytes32ToAddress(depositorB32, 'depositor');
  const recipient = bytes32ToAddress(recipientB32, 'recipient');
  requireWallet(depositor, wallet, 'Across depositor');
  requireWallet(recipient, wallet, 'Across recipient');
  if (message !== '0x') fail('Across deposit message must be empty (0x)', 'UNSUPPORTED_ARGUMENT');
  const destChain = destChainId.toString();
  const dn = NETWORKS[destChain];
  if (!dn) fail('Across destination chain ' + destChain + ' is not allowlisted', 'UNSUPPORTED_CHAIN');
  const inAddr = bytes32ToAddress(inTokB32, 'inputToken');
  const outAddr = bytes32ToAddress(outTokB32, 'outputToken');
  const inSym = symbolOf(n, inAddr);
  const outSym = symbolOf(dn, outAddr);
  if (!inSym || !outSym) fail('Across token is not allowlisted', 'TOKEN_NOT_ALLOWLISTED');
  const okRoute = (chain === '42161' && destChain === '4663' && inSym === 'USDC' && outSym === 'USDG')
    || (chain === '4663' && destChain === '42161' && inSym === 'USDG' && outSym === 'USDC');
  if (!okRoute) fail('Across route ' + chain + ':' + inSym + ' -> ' + destChain + ':' + outSym + ' is not allowlisted', 'ROUTE_NOT_ALLOWLISTED');
  if (inputAmount === 0n || outputAmount === 0n || outputAmount > inputAmount) fail('Invalid Across deposit amounts', 'UNSUPPORTED_ARGUMENT');
  if (inputAmount > 20000000n) fail('Across deposit amount exceeds $20 policy cap', 'AMOUNT_EXCEEDS_LIMIT');
  if (blockTime !== null && (BigInt(fillDeadline) <= blockTime || BigInt(fillDeadline) - blockTime > 21600n)) fail('Across fillDeadline out of allowed window', 'DEADLINE_TOO_FAR');
  const relayer = bytes32ToAddress(exclusiveRelayerB32, 'exclusiveRelayer');
  decoded.kind = 'across_deposit';
  decoded.forcePhysical = true;
  decoded.destChain = destChain;
  decoded.inToken = inSym;
  decoded.outToken = outSym;
  const plan = {
    op: 'across_deposit', chain_id: chain, dest_chain_id: destChain,
    token: inSym, token_out: outSym,
    amount: planUint(inputAmount, 'amount'), min_amount: planUint(outputAmount, 'min_amount'),
    quote_timestamp: quoteTimestamp.toString(), deadline: fillDeadline.toString(),
    fee: Number(exclusivityParameter)
  };
  if (relayer !== ZeroAddress) plan.recipient = relayer;
  return plan;
}
function decodeAcrossDepositNative(selector, data, value, n, chain, wallet, blockTime, notes, decoded) {
  if (selector !== SELECTORS.acrossDepositNative) fail('Unsupported Across Periphery selector ' + selector + ' (only depositNative 0x609ea081)', 'UNSUPPORTED_SELECTOR');
  const clean = stripAcrossIntegratorTag(data, 452, notes);
  const [spokePool, depositor, recipientB32, inputToken, inputAmount, outTokB32, outputAmount, destChainId, exclusiveRelayerB32, quoteTimestamp, fillDeadline, exclusivityParameter, message] =
    decodeWith(ABI.acrossPeriphery, 'depositNative', clean, 'Across depositNative');
  if (lower(spokePool) !== lower(n.acrossSpokePool)) fail('Across depositNative spokePool mismatch', 'TARGET_NOT_ALLOWLISTED');
  requireWallet(depositor, wallet, 'Across depositor');
  const recipient = bytes32ToAddress(recipientB32, 'recipient');
  requireWallet(recipient, wallet, 'Across recipient');
  if (message !== '0x') fail('Across depositNative message must be empty (0x)', 'UNSUPPORTED_ARGUMENT');
  const destChain = destChainId.toString();
  const dn = NETWORKS[destChain];
  if (chain !== '42161' || destChain !== '4663' || !dn) fail('Across depositNative only supported Arbitrum (42161) -> Robinhood Chain (4663)', 'ROUTE_NOT_ALLOWLISTED');
  const inSym = symbolOf(n, inputToken);
  const outSym = symbolOf(dn, bytes32ToAddress(outTokB32, 'outputToken'));
  if (inSym !== 'WETH' || outSym !== 'WETH') fail('Across depositNative requires WETH -> WETH', 'TOKEN_NOT_ALLOWLISTED');
  if (inputAmount === 0n || outputAmount === 0n || outputAmount > inputAmount) fail('Invalid Across depositNative amounts', 'UNSUPPORTED_ARGUMENT');
  if (value !== inputAmount) fail('Across depositNative msg.value must equal inputAmount', 'UNEXPECTED_VALUE');
  if (inputAmount > 20000000000000000n) fail('Across depositNative exceeds 0.02 ETH policy cap', 'AMOUNT_EXCEEDS_LIMIT');
  if (blockTime !== null && (BigInt(fillDeadline) <= blockTime || BigInt(fillDeadline) - blockTime > 21600n)) fail('Across fillDeadline out of allowed window', 'DEADLINE_TOO_FAR');
  const relayer = bytes32ToAddress(exclusiveRelayerB32, 'exclusiveRelayer');
  decoded.kind = 'across_deposit_native';
  decoded.forcePhysical = true;
  decoded.destChain = destChain;
  decoded.inToken = inSym;
  decoded.outToken = outSym;
  const plan = {
    op: 'across_deposit_native', chain_id: chain, dest_chain_id: destChain,
    token: inSym, token_out: outSym,
    amount: planUint(inputAmount, 'amount'), min_amount: planUint(outputAmount, 'min_amount'),
    quote_timestamp: quoteTimestamp.toString(), deadline: fillDeadline.toString(),
    fee: Number(exclusivityParameter)
  };
  if (relayer !== ZeroAddress) plan.recipient = relayer;
  return plan;
}
