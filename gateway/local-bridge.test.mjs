import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {Interface, Wallet, hashMessage, hexlify, toUtf8Bytes} from 'ethers';
import {buildRequest, ABI, NETWORKS} from './transactions.mjs';
import {decodeTransaction, positionLookupId, UnsupportedTransactionError, isAutonomousEligible} from './tx-decoder.mjs';
import {createLocalBridge, createHttpServer, listen, isAllowedOrigin, isAllowedHost, bearerMatches, runCli, upstreamRpcUrl, MAINNET_CHAINS, isMainnetChain, chainSupportsTransactions} from './local-bridge.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const wallet = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const other = '0x1111111111111111111111111111111111111111';
const BLOCK = 1999999700;
const tf = {nonce: '1', gas_limit: '100000', max_fee_per_gas: '2000000000', max_priority_fee_per_gas: '1000000000', block_time: String(BLOCK)};
const ETH = NETWORKS['11155111'], BASE = NETWORKS['84532'];
const [T0, T1] = [ETH.tokens.USDC, ETH.tokens.WETH].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
const position = {position_id: '123456', token0: T0, token1: T1, fee: 500, owner: wallet};
const MAX128 = (1n << 128n) - 1n;

const ROUTER = new Interface([
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)',
  'function multicall(uint256 deadline,bytes[] data) payable returns (bytes[])',
  'function multicall(bytes[] data) payable returns (bytes[])'
]);
const MANAGER = new Interface(['function multicall(bytes[] data) payable returns (bytes[])']);

function asTx(tx, from = wallet) { return {from, to: tx.to, data: tx.data, value: '0x' + tx.value.toString(16)}; }
function assertEquivalent(plan, extra = {}) {
  const {tx} = buildRequest(plan, wallet, tf);
  const result = decodeTransaction(asTx(tx), plan.chain_id, {wallet, blockTime: BLOCK, position, ...extra});
  const rebuilt = buildRequest(result.plan, wallet, tf).tx;
  assert.equal(rebuilt.to, tx.to, 'to');
  assert.equal(rebuilt.data.toLowerCase(), tx.data.toLowerCase(), 'data');
  assert.equal(rebuilt.value, tx.value, 'value');
  assert.equal(result.plan.op, plan.op);
  return result;
}
function rejects(fn, code) {
  assert.throws(fn, e => {
    assert.ok(e instanceof UnsupportedTransactionError, 'expected UnsupportedTransactionError, got ' + e?.name + ': ' + e?.message);
    if (code) assert.equal(e.code, code, e.message);
    return true;
  });
}

const plans = {
  native_eth: {op: 'native_transfer', chain_id: '11155111', recipient: other, amount: '1000'},
  native_base: {op: 'native_transfer', chain_id: '84532', recipient: other, amount: '5'},
  approve_aave_usdc: {op: 'approve', chain_id: '84532', token: 'USDC', amount: '100', fee: 1},
  approve_aave_link: {op: 'approve', chain_id: '84532', token: 'LINK', amount: '100', fee: 1},
  approve_nfpm: {op: 'approve', chain_id: '11155111', token: 'USDC', amount: '100', fee: 2},
  approve_router: {op: 'approve', chain_id: '11155111', token: 'WETH', amount: '100', fee: 3},
  aave_supply: {op: 'aave_supply', chain_id: '84532', token: 'USDC', amount: '100'},
  aave_withdraw: {op: 'aave_withdraw', chain_id: '84532', token: 'USDC', amount: '100'},
  aave_borrow: {op: 'aave_borrow', chain_id: '84532', token: 'LINK', amount: '100'},
  aave_repay: {op: 'aave_repay', chain_id: '84532', token: 'LINK', amount: '100'},
  uni_swap: {op: 'uni_swap', chain_id: '11155111', token: 'USDC', token_out: 'WETH', amount: '100', min_amount: '90', fee: 500, deadline: String(BLOCK + 300)},
  uni_mint: {op: 'uni_mint', chain_id: '11155111', token: 'USDC', token_out: 'WETH', fee: 500, tick_lower: 168100, tick_upper: 170100, amount: '100', amount2: '10', min_amount: '1', min_amount2: '1', deadline: String(BLOCK + 300)},
  uni_increase: {op: 'uni_increase', chain_id: '11155111', token: 'USDC', token_out: 'WETH', fee: 500, position_id: '123456', amount: '100', amount2: '10', min_amount: '1', min_amount2: '1', deadline: String(BLOCK + 300)},
  uni_decrease: {op: 'uni_decrease', chain_id: '11155111', token: 'USDC', token_out: 'WETH', fee: 500, position_id: '123456', liquidity: '100', min_amount: '1', min_amount2: '1', deadline: String(BLOCK + 300)},
  uni_collect: {op: 'uni_collect', chain_id: '11155111', token: 'USDC', token_out: 'WETH', fee: 500, position_id: '123456', deadline: String(BLOCK + 300)},
  weth_wrap: {op: 'weth_wrap', chain_id: '11155111', amount: '1000000000000000'},
  weth_unwrap: {op: 'weth_unwrap', chain_id: '11155111', amount: '500000000000000'}
};

test('decoder round-trip: all 13 allowlisted ops built by transactions.mjs decode back to an equivalent plan', () => {
  const ops = new Set();
  for (const [name, plan] of Object.entries(plans)) {
    const r = assertEquivalent(plan);
    ops.add(r.plan.op);
    if (name.startsWith('approve')) assert.equal(r.plan.fee, plan.fee, name + ' spender discriminator');
  }
  assert.deepEqual([...ops].sort(), ['aave_borrow', 'aave_repay', 'aave_supply', 'aave_withdraw', 'approve', 'native_transfer', 'uni_collect', 'uni_decrease', 'uni_increase', 'uni_mint', 'uni_swap', 'weth_unwrap', 'weth_wrap']);
});

test('decoder round-trip: swap.html multicall(deadline,[exactInputSingle]) and direct/no-deadline variants', () => {
  const deadline = BigInt(BLOCK + 480);
  const inner = ROUTER.encodeFunctionData('exactInputSingle', [{tokenIn: ETH.tokens.USDC, tokenOut: ETH.tokens.WETH, fee: 500, recipient: wallet, amountIn: 2000000n, amountOutMinimum: 1900000n, sqrtPriceLimitX96: 0n}]);
  const pageData = ROUTER.encodeFunctionData('multicall(uint256,bytes[])', [deadline, [inner]]);
  const r = decodeTransaction({from: wallet, to: ETH.router, data: pageData, value: '0x0'}, '0xaa36a7', {wallet, blockTime: BLOCK});
  assert.deepEqual(r.plan, {op: 'uni_swap', chain_id: '11155111', token: 'USDC', token_out: 'WETH', amount: '2000000', min_amount: '1900000', fee: 500, deadline: deadline.toString()});
  assert.equal(buildRequest(r.plan, wallet, tf).tx.data.toLowerCase(), pageData.toLowerCase());
  for (const data of [inner, ROUTER.encodeFunctionData('multicall(bytes[])', [[inner]])]) {
    const d = decodeTransaction({to: ETH.router, data}, 11155111, {wallet, blockTime: BLOCK});
    assert.equal(d.plan.op, 'uni_swap');
    assert.equal(d.plan.deadline, String(BLOCK + 300));
  }
});

test('decoder deadline handling: expired rejected, far future clamped or rejected', () => {
  const mk = dl => ROUTER.encodeFunctionData('multicall(uint256,bytes[])', [dl, [ROUTER.encodeFunctionData('exactInputSingle', [[ETH.tokens.USDC, ETH.tokens.WETH, 500, wallet, 100n, 90n, 0n]])]]);
  rejects(() => decodeTransaction({to: ETH.router, data: mk(BLOCK - 1)}, '11155111', {wallet, blockTime: BLOCK}), 'DEADLINE_EXPIRED');
  assert.equal(decodeTransaction({to: ETH.router, data: mk(BLOCK + 3600)}, '11155111', {wallet, blockTime: BLOCK}).plan.deadline, String(BLOCK + 540));
  rejects(() => decodeTransaction({to: ETH.router, data: mk(BLOCK + 3600)}, '11155111', {wallet, blockTime: BLOCK, clampDeadlines: false}), 'DEADLINE_TOO_FAR');
});

test('decoder: NFPM single-call multicall wrappers decode to the same LP plans', () => {
  for (const name of ['uni_mint', 'uni_increase', 'uni_decrease', 'uni_collect']) {
    const {tx} = buildRequest(plans[name], wallet, tf);
    const wrapped = MANAGER.encodeFunctionData('multicall(bytes[])', [[tx.data]]);
    assert.equal(positionLookupId({data: wrapped}), name === 'uni_mint' ? null : '123456');
    const r = decodeTransaction({from: wallet, to: ETH.manager, data: wrapped}, '11155111', {wallet, blockTime: BLOCK, position});
    assert.equal(r.plan.op, name);
    assert.equal(buildRequest(r.plan, wallet, tf).tx.data.toLowerCase(), tx.data.toLowerCase());
    const two = MANAGER.encodeFunctionData('multicall(bytes[])', [[tx.data, tx.data]]);
    rejects(() => decodeTransaction({to: ETH.manager, data: two}, '11155111', {wallet, blockTime: BLOCK, position}), 'UNSUPPORTED_MULTICALL');
  }
});

test('decoder rejects non-allowlisted targets, unknown selectors, mismatched from/recipient, wrong chain', () => {
  const swap = buildRequest(plans.uni_swap, wallet, tf).tx;
  rejects(() => decodeTransaction({from: wallet, to: other, data: '0xd0e30db0', value: '0x1'}, '11155111', {wallet, blockTime: BLOCK}), 'UNEXPECTED_VALUE');
  rejects(() => decodeTransaction({from: wallet, to: other, data: '0xd0e30db0', value: '0x0'}, '11155111', {wallet, blockTime: BLOCK}), 'TARGET_NOT_ALLOWLISTED');
  rejects(() => decodeTransaction({from: wallet, to: ETH.tokens.WETH, data: '0xd0e30db0', value: '0x0'}, '11155111', {wallet, blockTime: BLOCK}), 'UNSUPPORTED_ARGUMENT');
  rejects(() => decodeTransaction({from: wallet, to: ETH.tokens.WETH, data: '0xd0e30db000', value: '0x1'}, '11155111', {wallet, blockTime: BLOCK}), 'MALFORMED_CALLDATA');
  rejects(() => decodeTransaction({from: wallet, to: ETH.tokens.WETH, data: ABI.weth9.encodeFunctionData('withdraw', [1n]), value: '0x1'}, '11155111', {wallet, blockTime: BLOCK}), 'UNEXPECTED_VALUE');
  rejects(() => decodeTransaction({from: wallet, to: ETH.tokens.WETH, data: ABI.weth9.encodeFunctionData('withdraw', [0n]), value: '0x0'}, '11155111', {wallet, blockTime: BLOCK}), 'UNSUPPORTED_ARGUMENT');
  assert.deepEqual(decodeTransaction({from: wallet, to: ETH.tokens.WETH, data: '0xd0e30db0', value: '0x2386f26fc10000'}, '11155111', {wallet, blockTime: BLOCK}).plan, {op: 'weth_wrap', chain_id: '11155111', amount: '10000000000000000'});
  assert.deepEqual(decodeTransaction({from: wallet, to: ETH.tokens.WETH, data: ABI.weth9.encodeFunctionData('withdraw', [500000000000000n]), value: '0x0'}, '11155111', {wallet, blockTime: BLOCK}).plan, {op: 'weth_unwrap', chain_id: '11155111', amount: '500000000000000'});
  rejects(() => decodeTransaction({from: wallet, to: ETH.router, data: '0xdeadbeef'}, '11155111', {wallet, blockTime: BLOCK}), 'UNSUPPORTED_SELECTOR');
  rejects(() => decodeTransaction({from: wallet, to: ETH.tokens.USDC, data: '0x23b872dd' + '0'.repeat(192)}, '11155111', {wallet, blockTime: BLOCK}), 'UNSUPPORTED_SELECTOR');
  rejects(() => decodeTransaction({from: wallet, to: ETH.tokens.USDC, data: ABI.erc20.encodeFunctionData('approve', [other, 1n])}, '11155111', {wallet, blockTime: BLOCK}), 'SPENDER_NOT_ALLOWLISTED');
  rejects(() => decodeTransaction({from: wallet, to: BASE.tokens.USDC, data: ABI.erc20.encodeFunctionData('approve', [ETH.router, 1n])}, '84532', {wallet, blockTime: BLOCK}), 'SPENDER_NOT_ALLOWLISTED');
  rejects(() => decodeTransaction({...asTx(swap), from: other}, '11155111', {wallet, blockTime: BLOCK}), 'FROM_MISMATCH');
  const foreignSwap = ROUTER.encodeFunctionData('multicall(uint256,bytes[])', [BLOCK + 100, [ROUTER.encodeFunctionData('exactInputSingle', [[ETH.tokens.USDC, ETH.tokens.WETH, 500, other, 100n, 90n, 0n]])]]);
  rejects(() => decodeTransaction({from: wallet, to: ETH.router, data: foreignSwap}, '11155111', {wallet, blockTime: BLOCK}), 'RECIPIENT_MISMATCH');
  rejects(() => decodeTransaction({from: wallet, to: ETH.router, data: ROUTER.encodeFunctionData('exactInputSingle', [[ETH.tokens.USDC, ETH.tokens.WETH, 500, wallet, 100n, 90n, 123n]])}, '11155111', {wallet, blockTime: BLOCK}), 'UNSUPPORTED_ARGUMENT');
  const multi = ROUTER.encodeFunctionData('multicall(uint256,bytes[])', [BLOCK + 100, [ROUTER.encodeFunctionData('exactInputSingle', [[ETH.tokens.USDC, ETH.tokens.WETH, 500, wallet, 100n, 90n, 0n]]), '0x49616997']]);
  rejects(() => decodeTransaction({from: wallet, to: ETH.router, data: multi}, '11155111', {wallet, blockTime: BLOCK}), 'UNSUPPORTED_MULTICALL');
  rejects(() => decodeTransaction({from: wallet, to: BASE.aave, data: ABI.aave.encodeFunctionData('supply', [BASE.tokens.USDC, 100n, other, 0])}, '84532', {wallet, blockTime: BLOCK}), 'RECIPIENT_MISMATCH');
  rejects(() => decodeTransaction({from: wallet, to: BASE.aave, data: ABI.aave.encodeFunctionData('supply', [BASE.tokens.LINK, 100n, wallet, 0])}, '84532', {wallet, blockTime: BLOCK}), 'TOKEN_NOT_ALLOWLISTED');
  const mint = buildRequest(plans.uni_mint, wallet, tf).tx;
  const [mp] = ABI.manager.decodeFunctionData('mint', mint.data);
  const foreignMint = ABI.manager.encodeFunctionData('mint', [[mp.token0, mp.token1, mp.fee, mp.tickLower, mp.tickUpper, mp.amount0Desired, mp.amount1Desired, mp.amount0Min, mp.amount1Min, other, mp.deadline]]);
  rejects(() => decodeTransaction({from: wallet, to: ETH.manager, data: foreignMint}, '11155111', {wallet, blockTime: BLOCK}), 'RECIPIENT_MISMATCH');
  rejects(() => decodeTransaction({from: wallet, to: ETH.manager, data: ABI.manager.encodeFunctionData('collect', [[123456n, other, MAX128, MAX128]])}, '11155111', {wallet, blockTime: BLOCK, position}), 'RECIPIENT_MISMATCH');
  rejects(() => decodeTransaction({from: wallet, to: ETH.manager, data: ABI.manager.encodeFunctionData('collect', [[123456n, wallet, 5n, MAX128]])}, '11155111', {wallet, blockTime: BLOCK, position}), 'UNSUPPORTED_ARGUMENT');
  const inc = buildRequest(plans.uni_increase, wallet, tf).tx;
  rejects(() => decodeTransaction({from: wallet, to: ETH.manager, data: inc.data}, '11155111', {wallet, blockTime: BLOCK, position: {...position, owner: other}}), 'RECIPIENT_MISMATCH');
  rejects(() => decodeTransaction({from: wallet, to: ETH.manager, data: inc.data}, '11155111', {wallet, blockTime: BLOCK, position: {...position, token1: other}}), 'POSITION_MISMATCH');
  rejects(() => decodeTransaction({from: wallet, to: ETH.manager, data: inc.data}, '11155111', {wallet, blockTime: BLOCK}), 'POSITION_LOOKUP_REQUIRED');
  rejects(() => decodeTransaction(asTx(swap), '84532', {wallet, blockTime: BLOCK}), 'TARGET_NOT_ALLOWLISTED');
  rejects(() => decodeTransaction(asTx(buildRequest(plans.aave_supply, wallet, tf).tx), '11155111', {wallet, blockTime: BLOCK}), 'TARGET_NOT_ALLOWLISTED');
  rejects(() => decodeTransaction(asTx(swap), '1', {wallet, blockTime: BLOCK}), 'UNSUPPORTED_CHAIN');
  rejects(() => decodeTransaction({...asTx(swap), chainId: '0x14a34'}, '11155111', {wallet, blockTime: BLOCK}), 'CHAIN_MISMATCH');
  rejects(() => decodeTransaction({...asTx(swap), value: '0x1'}, '11155111', {wallet, blockTime: BLOCK}), 'UNEXPECTED_VALUE');
  rejects(() => decodeTransaction({from: wallet, data: '0x6000'}, '11155111', {wallet, blockTime: BLOCK}), 'CONTRACT_CREATION');
  rejects(() => decodeTransaction({from: wallet, to: other, data: '0x', value: '0x0'}, '11155111', {wallet, blockTime: BLOCK}), 'UNSUPPORTED_SELECTOR');
  rejects(() => decodeTransaction({from: wallet, to: BASE.aave, data: buildRequest(plans.aave_supply, wallet, tf).tx.data + '00'}, '84532', {wallet, blockTime: BLOCK}), 'MALFORMED_CALLDATA');
  rejects(() => decodeTransaction({from: wallet, to: ETH.tokens.USDC, data: ABI.erc20.encodeFunctionData('approve', [ETH.router, (1n << 256n) - 1n])}, '11155111', {wallet, blockTime: BLOCK}), 'MAX_RESOLUTION_REQUIRED');
});

// ---------- live HTTP server on an ephemeral loopback port ----------
const HASH = '0x' + 'ab'.repeat(32);

async function startServer(opts = {}) {
  const calls = [], logs = [], proxied = [], lookups = [];
  const bridge = createLocalBridge({
    signerAddress: wallet,
    getBlockTime: async () => BLOCK,
    lookupPosition: async (chain, id) => { lookups.push({chain, id}); return {...position, position_id: String(id)}; },
    onSignAndBroadcast: async (plan, ctx) => { calls.push({plan, autonomous: ctx.autonomous}); return {hash: HASH}; },
    proxyRpc: async (chain, payload) => { proxied.push({chain, payload}); return {jsonrpc: '2.0', id: payload.id, result: chain === '84532' ? '0xbase' : '0xbdb8f8'}; },
    log: (...a) => logs.push(a.join(' ')),
    ...opts
  });
  const server = createHttpServer(bridge, {agentToken:"12".repeat(32),log: () => {}});
  const addr = await listen(server, 0);
  assert.equal(addr.address, '127.0.0.1');
  const base = 'http://127.0.0.1:' + addr.port;
  const rpc = async (method, params = [], headers = {}) => {
    const res = await fetch(base + '/rpc', {method: 'POST', headers: {'content-type': 'application/json', ...(bridge.autonomous?{authorization:'Bearer '+'12'.repeat(32)}:{}), ...headers}, body: JSON.stringify({jsonrpc: '2.0', id: 7, method, params})});
    return {status: res.status, body: res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text()};
  };
  const close = () => new Promise(r => server.close(r));
  return {bridge, base, rpc, close, calls, logs, proxied, lookups, port: addr.port};
}

test('http: GET /health reports wallet, chain and mode', async () => {
  const s = await startServer();
  try {
    const res = await fetch(s.base + '/health');
    assert.equal(res.status, 200);
    const h = await res.json();
    assert.equal(h.ok, true);
    assert.equal(h.address, wallet);
    assert.equal(h.chainId, '11155111');
    assert.equal(h.chainIdHex, '0xaa36a7');
    assert.deepEqual(h.supportedChains, [11155111, 84532, 97, 8453, 42161, 56, 137, 4663]);
    assert.equal(h.autonomous, false);
    assert.equal(h.dryRun, false);
    assert.equal((await fetch(s.base + '/nope')).status, 404);
  } finally { await s.close(); }
});

test('http: eth_requestAccounts / eth_accounts / eth_chainId / net_version', async () => {
  const s = await startServer();
  try {
    assert.deepEqual((await s.rpc('eth_requestAccounts')).body, {jsonrpc: '2.0', id: 7, result: [wallet]});
    assert.deepEqual((await s.rpc('eth_accounts')).body.result, [wallet]);
    assert.equal((await s.rpc('eth_chainId')).body.result, '0xaa36a7');
    assert.equal((await s.rpc('net_version')).body.result, '11155111');
  } finally { await s.close(); }
});

test('http: wallet_switchEthereumChain / wallet_addEthereumChain between Sepolia chains, 4902 otherwise', async () => {
  const s = await startServer();
  try {
    const sw = await s.rpc('wallet_switchEthereumChain', [{chainId: '0x14a34'}]);
    assert.equal(sw.body.result, null);
    assert.equal((await s.rpc('eth_chainId')).body.result, '0x14a34');
    assert.equal((await s.rpc('net_version')).body.result, '84532');
    assert.equal((await (await fetch(s.base + '/health')).json()).chainId, '84532');
    assert.equal((await s.rpc('wallet_switchEthereumChain', [{chainId: '0x1'}])).body.error.code, 4902);
    assert.equal((await s.rpc('eth_chainId')).body.result, '0x14a34');
    assert.equal((await s.rpc('wallet_switchEthereumChain', [{chainId: '0xaa36a7'}])).body.result, null);
    assert.equal((await s.rpc('wallet_addEthereumChain', [{chainId: '0x14a34', chainName: 'Base Sepolia'}])).body.result, null);
    assert.equal((await s.rpc('wallet_addEthereumChain', [{chainId: '0x2105'}])).body.result, null); // Base mainnet is now a bridge chain
    assert.equal((await s.rpc('wallet_addEthereumChain', [{chainId: '0xa'}])).body.error.code, 4902); // Optimism (10) is not supported
    assert.equal((await s.rpc('wallet_switchEthereumChain', [])).body.error.code, -32602);
  } finally { await s.close(); }
});

test('http: eth_sendTransaction happy path signs via mock signer and returns the tx hash', async () => {
  const s = await startServer();
  try {
    const {tx} = buildRequest(plans.uni_swap, wallet, tf);
    const r = await s.rpc('eth_sendTransaction', [asTx(tx)]);
    assert.equal(r.body.result, HASH);
    assert.equal(s.calls.length, 1);
    assert.deepEqual(s.calls[0].plan, plans.uni_swap);
    assert.equal(s.calls[0].autonomous, false);

    const inc = buildRequest(plans.uni_increase, wallet, tf).tx;
    const r2 = await s.rpc('eth_sendTransaction', [{from: wallet, to: inc.to, data: inc.data}]);
    assert.equal(r2.body.result, HASH);
    assert.deepEqual(s.calls[1].plan, plans.uni_increase);
    assert.deepEqual(s.lookups, [{chain: '11155111', id: '123456'}]);

    // switch to Base Sepolia and send an Aave supply there
    await s.rpc('wallet_switchEthereumChain', [{chainId: '0x14a34'}]);
    const sup = buildRequest(plans.aave_supply, wallet, tf).tx;
    assert.equal((await s.rpc('eth_sendTransaction', [asTx(sup)])).body.result, HASH);
    assert.deepEqual(s.calls[2].plan, plans.aave_supply);
  } finally { await s.close(); }
});

test('http: autonomous flag is forwarded into the plan', async () => {
  const s = await startServer({autonomous: true});
  try {
    await s.rpc('wallet_switchEthereumChain', [{chainId: '0x14a34'}]);
    const {tx} = buildRequest(plans.aave_supply, wallet, tf);
    assert.equal((await s.rpc('eth_sendTransaction', [asTx(tx)])).body.result, HASH);
    assert.equal(s.calls[0].plan.autonomous, true);
    assert.equal((await (await fetch(s.base + '/health')).json()).mode, 'autonomous');
  } finally { await s.close(); }
});

test('http: --dry-run decodes, never signs, returns 4001 with the plan', async () => {
  const s = await startServer({dryRun: true});
  try {
    const {tx} = buildRequest(plans.uni_swap, wallet, tf);
    const r = await s.rpc('eth_sendTransaction', [asTx(tx)]);
    assert.equal(s.calls.length, 0);
    assert.equal(r.body.result, undefined);
    assert.equal(r.body.error.code, 4001);
    assert.equal(r.body.error.data.dry_run, true);
    assert.deepEqual(r.body.error.data.plan, plans.uni_swap);
    assert.ok(s.logs.some(l => l.includes('DRY-RUN')));
    const h = await (await fetch(s.base + '/health')).json();
    assert.equal(h.dryRun, true);
    assert.equal(h.mode, 'dry-run');
  } finally { await s.close(); }
});

test('http: decoder rejection returns 4001 and never signs; invalid params return -32602', async () => {
  const s = await startServer();
  try {
    const r = await s.rpc('eth_sendTransaction', [{from: wallet, to: other, data: '0xdeadbeef'}]);
    assert.equal(r.body.error.code, 4001);
    assert.equal(r.body.error.data.reason, 'TARGET_NOT_ALLOWLISTED');
    const f = await s.rpc('eth_sendTransaction', [{from: other, to: other, value: '0x1'}]);
    assert.equal(f.body.error.data.reason, 'FROM_MISMATCH');
    assert.equal((await s.rpc('eth_sendTransaction', [])).body.error.code, -32602);
    assert.equal(s.calls.length, 0);
  } finally { await s.close(); }
});

test('http: signer failure is reported as JSON-RPC error', async () => {
  const s = await startServer({onSignAndBroadcast: async () => { throw new Error('Device rejected request: autonomy_rejected'); }});
  try {
    const {tx} = buildRequest(plans.uni_swap, wallet, tf);
    const r = await s.rpc('eth_sendTransaction', [asTx(tx)]);
    assert.equal(r.body.error.code, 4001);
    assert.match(r.body.error.message, /autonomy_rejected/);
  } finally { await s.close(); }
});

test('http: legacy eth_sign / eth_signTypedData_v1..v3 / eth_signTransaction return 4200', async () => {
  const s = await startServer();
  try {
    for (const m of ['eth_sign', 'eth_signTypedData', 'eth_signTypedData_v1', 'eth_signTypedData_v3', 'eth_signTransaction']) {
      const r = await s.rpc(m, ['0x00', wallet]);
      assert.equal(r.body.error.code, 4200, m);
    }
    assert.equal((await s.rpc('eth_sendRawTransaction', ['0x00'])).body.error.code, 4200);
    assert.equal(s.calls.length, 0);
  } finally { await s.close(); }
});

test('http: personal_sign happy path, SIWE detection, legacy arg order, dry-run, and never autonomous', async () => {
  const signer = new Wallet('0x' + '42'.repeat(32));
  const seen = [];
  const s = await startServer({
    signerAddress: signer.address,
    autonomous: true,
    onSignPersonalMessage: async (bytes, w, ctx) => {
      seen.push({bytes, w, prep: ctx.prep});
      assert.equal(ctx.prep.payload.autonomous, false);
      return {address: signer.address, signature: await signer.signMessage(bytes), digest: hashMessage(bytes)};
    }
  });
  try {
    const siwe = 'app.uniswap.org wants you to sign in with your Ethereum account:\n' + signer.address + '\n\nURI: https://app.uniswap.org\nVersion: 1\nChain ID: 11155111\nNonce: abc123';
    const r = await s.rpc('personal_sign', [hexlify(toUtf8Bytes(siwe)), signer.address]);
    assert.equal(r.body.error, undefined);
    assert.match(r.body.result, /^0x[0-9a-f]{130}$/);
    assert.equal(seen[0].prep.siwe, true);
    assert.equal(seen[0].prep.payload.autonomous, false);

    // Reversed legacy [address, message] ordering
    const r2 = await s.rpc('personal_sign', [signer.address, 'hello agent']);
    assert.equal(r2.body.error, undefined);
    assert.equal(seen[1].prep.siwe, false);

    // Wrong address rejected
    const bad = await s.rpc('personal_sign', ['0x1234', other]);
    assert.equal(bad.body.error.code, 4001);

    // Oversized message rejected
    const huge = await s.rpc('personal_sign', ['0x' + 'aa'.repeat(1537), signer.address]);
    assert.equal(huge.body.error.code, -32602);
  } finally { await s.close(); }

  const d = await startServer({signerAddress: signer.address, dryRun: true});
  try {
    const r = await d.rpc('personal_sign', ['0x6869', signer.address]);
    assert.equal(r.body.error.code, 4001);
    assert.equal(r.body.error.data.dry_run, true);
    assert.equal(r.body.error.data.method, 'personal_sign');
    assert.equal(r.body.error.data.length, 2);
  } finally { await d.close(); }
});

test('http: eth_signTypedData_v4 Permit2, unverified domain flag, dry-run, and never autonomous', async () => {
  const signer = new Wallet('0x' + '42'.repeat(32));
  const permit2 = {
    types: {
      EIP712Domain: [{name: 'name', type: 'string'}, {name: 'chainId', type: 'uint256'}, {name: 'verifyingContract', type: 'address'}],
      PermitDetails: [{name: 'token', type: 'address'}, {name: 'amount', type: 'uint160'}, {name: 'expiration', type: 'uint48'}, {name: 'nonce', type: 'uint48'}],
      PermitSingle: [{name: 'details', type: 'PermitDetails'}, {name: 'spender', type: 'address'}, {name: 'sigDeadline', type: 'uint256'}]
    },
    primaryType: 'PermitSingle',
    domain: {name: 'Permit2', chainId: 11155111, verifyingContract: '0x000000000022D473030F116dDEE9F6B43aC78BA3'},
    message: {
      details: {token: ETH.tokens.USDC, amount: '1000000', expiration: String(BLOCK + 3600), nonce: '0'},
      spender: ETH.router,
      sigDeadline: String(BLOCK + 600)
    }
  };
  const seen = [];
  const s = await startServer({
    signerAddress: signer.address,
    autonomous: true,
    onSignTypedData: async (td, w, ctx) => {
      seen.push(ctx.prep);
      assert.equal(ctx.prep.payload.autonomous, false);
      const sig = await signer.signTypedData(ctx.prep.domain, ctx.prep.types, ctx.prep.message);
      return {address: signer.address, signature: sig, digest: ctx.prep.digest};
    }
  });
  try {
    const r = await s.rpc('eth_signTypedData_v4', [signer.address, JSON.stringify(permit2)]);
    assert.equal(r.body.error, undefined);
    assert.match(r.body.result, /^0x[0-9a-f]{130}$/);
    assert.equal(seen[0].domainVerified, true);
    assert.equal(seen[0].payload.domain_name, 'Permit2');
    assert.equal(seen[0].payload.primary_type, 'PermitSingle');
    assert.equal(seen[0].payload.autonomous, false);

    // Non-standard domain key rejected by ethers TypedDataEncoder
    const extraDomain = {...permit2, domain: {...permit2.domain, extra: 'x'}};
    const rExtra = await s.rpc('eth_signTypedData_v4', [signer.address, JSON.stringify(extraDomain)]);
    assert.equal(rExtra.body.error.code, -32602);

    // Non-ASCII domain name falls back to domain_verified: false (T-Display warns DOMAIN UNVERIFIED)
    const nonAsciiDomain = {...permit2, domain: {...permit2.domain, name: 'Permit2 Café'}};
    const r2 = await s.rpc('eth_signTypedData_v4', [signer.address, JSON.stringify(nonAsciiDomain)]);
    assert.equal(r2.body.error, undefined);
    assert.equal(seen[1].domainVerified, false);
    assert.equal(seen[1].payload.domain_verified, false);

    // Wrong address rejected
    const bad = await s.rpc('eth_signTypedData_v4', [other, JSON.stringify(permit2)]);
    assert.equal(bad.body.error.code, 4001);
  } finally { await s.close(); }

  const d = await startServer({signerAddress: signer.address, dryRun: true});
  try {
    const r = await d.rpc('eth_signTypedData_v4', [signer.address, JSON.stringify(permit2)]);
    assert.equal(r.body.error.code, 4001);
    assert.equal(r.body.error.data.dry_run, true);
    assert.equal(r.body.error.data.primary_type, 'PermitSingle');
    assert.equal(r.body.error.data.domain_verified, true);
  } finally { await d.close(); }
});

test('http: eth_sendTransaction accepts WETH9 wrap and unwrap on Sepolia', async () => {
  const s = await startServer();
  try {
    const w1 = await s.rpc('eth_sendTransaction', [{from: wallet, to: ETH.tokens.WETH, data: '0xd0e30db0', value: '0x38d7ea4c68000'}]);
    assert.equal(w1.body.result, HASH);
    assert.equal(s.calls[0].plan.op, 'weth_wrap');
    assert.equal(s.calls[0].plan.amount, '1000000000000000');

    const w2 = await s.rpc('eth_sendTransaction', [{from: wallet, to: ETH.tokens.WETH, data: ABI.weth9.encodeFunctionData('withdraw', [500000000000000n]), value: '0x0'}]);
    assert.equal(w2.body.result, HASH);
    assert.equal(s.calls[1].plan.op, 'weth_unwrap');
    assert.equal(s.calls[1].plan.amount, '500000000000000');
  } finally { await s.close(); }
});

test('http: read-only methods are proxied to the active chain RPC', async () => {
  const s = await startServer();
  try {
    const r = await s.rpc('eth_blockNumber');
    assert.equal(r.body.result, '0xbdb8f8');
    assert.equal(s.proxied[0].chain, '11155111');
    assert.equal(s.proxied[0].payload.method, 'eth_blockNumber');
    await s.rpc('wallet_switchEthereumChain', [{chainId: '0x14a34'}]);
    const b = await s.rpc('eth_getBalance', [wallet, 'latest']);
    assert.equal(b.body.result, '0xbase');
    assert.equal(s.proxied[1].chain, '84532');
    assert.deepEqual(s.proxied[1].payload.params, [wallet, 'latest']);
    for (const m of ['eth_call', 'eth_getTransactionCount', 'eth_getTransactionReceipt', 'eth_getTransactionByHash', 'eth_estimateGas', 'eth_gasPrice', 'eth_feeHistory', 'eth_maxPriorityFeePerGas', 'eth_getCode', 'eth_getLogs', 'eth_getBlockByNumber', 'eth_getBlockByHash']) {
      assert.equal((await s.rpc(m, [])).body.result, '0xbase', m);
    }
  } finally { await s.close(); }
});

test('http: Origin policy allows extension/localhost/absent and rejects remote sites with 403', async () => {
  const s = await startServer();
  try {
    for (const o of ['chrome-extension://abcdefghijklmnopabcdefghijklmnop', 'extension://abcdefghijklmnopabcdefghijklmnop', 'http://localhost:8787', 'http://127.0.0.1:8787', 'http://localhost']) {
      const r = await s.rpc('eth_chainId', [], {origin: o});
      assert.equal(r.status, 200, o);
      assert.equal(r.body.result, '0xaa36a7', o);
    }
    assert.equal((await s.rpc('eth_chainId')).status, 200);
    for (const o of ['https://evil.example', 'http://evil.example', 'null', 'https://localhost:8787', 'http://localhost.evil.example']) {
      const r = await s.rpc('eth_chainId', [], {origin: o});
      assert.equal(r.status, 403, o);
      assert.equal((await fetch(s.base + '/health', {headers: {origin: o}})).status, 403, o);
    }
    assert.equal(isAllowedOrigin(undefined), true);
    // DNS rebinding: foreign Host header refused
    const rebind = await new Promise((resolve, reject) => {
      const req = http.request({host: '127.0.0.1', port: s.port, path: '/health', headers: {host: 'evil.example:' + s.port}}, res => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject); req.end();
    });
    assert.equal(rebind, 403);
    // preflight from localhost
    const pf = await fetch(s.base + '/rpc', {method: 'OPTIONS', headers: {origin: 'http://localhost:8787', 'access-control-request-method': 'POST'}});
    assert.equal(pf.status, 204);
    assert.equal(pf.headers.get('access-control-allow-origin'), 'http://localhost:8787');
  } finally { await s.close(); }
});

test('http: body size limit (256 KB) and parse errors', async () => {
  const s = await startServer();
  try {
    const big = await fetch(s.base + '/rpc', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'eth_chainId', pad: 'x'.repeat(300 * 1024)})});
    assert.equal(big.status, 413);
    const bad = await fetch(s.base + '/rpc', {method: 'POST', headers: {'content-type': 'application/json'}, body: '{not json'});
    assert.equal((await bad.json()).error.code, -32700);
    const batch = await fetch(s.base + '/rpc', {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify([{jsonrpc: '2.0', id: 1, method: 'eth_chainId'}, {jsonrpc: '2.0', id: 2, method: 'net_version'}])});
    assert.deepEqual((await batch.json()).map(x => x.result), ['0xaa36a7', '11155111']);
  } finally { await s.close(); }
});

test('CLI: --help exits 0 and lists the local bridge options', async () => {
  const out = [];
  assert.equal(await runCli(['--help'], {out: s => out.push(s), err: () => {}}), 0);
  assert.match(out.join('\n'), /--http-port/);
  const r = spawnSync(process.execPath, [path.join(here, 'local-bridge.mjs'), '--help'], {encoding: 'utf8'});
  assert.equal(r.status, 0);
  assert.match(r.stdout, /127\.0\.0\.1/);
});

test('extension: manifest.json is valid MV3 and scripts pass node --check', () => {
  const dir = path.join(root, 'extension');
  const m = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  assert.equal(m.manifest_version, 3);
  assert.equal(m.name, 'Pixro');
  assert.equal(m.action.default_title, 'Pixro');
  for (const page of ['approve.html', 'popup.html']) {
    const html = readFileSync(path.join(dir, page), 'utf8');
    assert.match(html, /lang="en-US"/);
    assert.match(html, /alt="Pixro"/);
  }
  assert.deepEqual(m.host_permissions, ['http://127.0.0.1/*', 'http://localhost/*']);
  assert.ok(Array.isArray(m.optional_host_permissions) && m.optional_host_permissions.includes('http://*/*'));
  assert.equal(m.background.service_worker, 'background.js');
  assert.equal(m.action.default_popup, 'popup.html');
  const main = m.content_scripts.find(c => c.world === 'MAIN');
  const iso = m.content_scripts.find(c => c.world === 'ISOLATED');
  assert.deepEqual(main.js, ['inpage.js']);
  assert.deepEqual(iso.js, ['content.js']);
  assert.equal(main.run_at, 'document_start');
  for (const f of ['background.js', 'content.js', 'inpage.js', 'popup.js', 'approve.js']) {
    const r = spawnSync(process.execPath, ['--check', path.join(dir, f)], {encoding: 'utf8'});
    assert.equal(r.status, 0, f + ': ' + r.stderr);
  }
  const inpage = readFileSync(path.join(dir, 'inpage.js'), 'utf8');
  assert.match(inpage, /eip6963:announceProvider/);
  assert.match(inpage, /name: "Pixro"/);
  assert.match(inpage, /isPixro: true/);
  assert.match(inpage, /eip6963:requestProvider/);
  assert.match(inpage, /local\.pixro\.wallet/);
});

test('web/swap.html: inline module passes node --check and uses EIP-6963 discovery', async () => {
  const html = readFileSync(path.join(root, 'web', 'swap.html'), 'utf8');
  const scripts = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].map(m => m[1]);
  assert.ok(scripts.length >= 1);
  const {writeFileSync, mkdtempSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const dir = mkdtempSync(path.join(tmpdir(), 'swap-check-'));
  scripts.forEach((s, i) => {
    const f = path.join(dir, 'swap-' + i + '.mjs');
    writeFileSync(f, s);
    const r = spawnSync(process.execPath, ['--check', f], {encoding: 'utf8'});
    assert.equal(r.status, 0, r.stderr);
  });
  assert.match(html, /eip6963:announceProvider/);
  assert.match(html, /eip6963:requestProvider/);
});

test('decoder: isAutonomousEligible covers Uniswap approves (fee 2/3) and Aave approve (fee 1); transfers and borrow stay physical-only', () => {
  assert.equal(isAutonomousEligible(plans.approve_nfpm), true, 'approve NFPM fee 2');
  assert.equal(isAutonomousEligible(plans.approve_router), true, 'approve SwapRouter02 fee 3');
  assert.equal(isAutonomousEligible({...plans.approve_nfpm, token: 'WETH'}), true, 'WETH approve NFPM fee 2');
  assert.equal(isAutonomousEligible({...plans.approve_router, token: 'USDC'}), true, 'USDC approve SwapRouter02 fee 3');
  assert.equal(isAutonomousEligible(plans.approve_aave_usdc), true, 'approve Aave Pool fee 1');
  for (const fee of [0, 4, undefined, '2']) {
    assert.equal(isAutonomousEligible({op: 'approve', chain_id: '11155111', token: 'USDC', amount: '100', fee}), false, 'approve unknown spender fee ' + fee);
  }
  for (const name of ['native_eth', 'native_base', 'aave_borrow']) {
    assert.equal(isAutonomousEligible(plans[name]), false, name);
  }
  assert.equal(isAutonomousEligible({op: 'erc20_transfer', chain_id: '11155111', token: 'USDC', recipient: other, amount: '100'}), false, 'erc20_transfer');
  for (const name of ['aave_supply', 'aave_withdraw', 'aave_repay', 'uni_swap', 'uni_mint', 'uni_increase', 'uni_decrease', 'uni_collect', 'weth_wrap', 'weth_unwrap']) {
    assert.equal(isAutonomousEligible(plans[name]), true, name);
  }
  assert.equal(isAutonomousEligible(null), false);
  assert.equal(isAutonomousEligible({op: 'personal_sign'}), false);
});

// ---------- Aave compatibility: autonomous fallback, MaxUint256, wallet_getCapabilities ----------
const MAX256 = (1n << 256n) - 1n;
const aaveMaxTx = (fn, asset, extra) => ({from: wallet, to: BASE.aave, data: ABI.aave.encodeFunctionData(fn, fn === 'withdraw' ? [asset, MAX256, wallet] : [asset, MAX256, 2, wallet]), value: '0x0', ...extra});

test('http: autonomous mode only marks firmware-eligible ops autonomous; borrow/native/transfer fall back to physical', async () => {
  const s = await startServer({autonomous: true, chainId: '84532'});
  try {
    const send = async plan => {
      const {tx} = buildRequest(plan, wallet, tf);
      const r = await s.rpc('eth_sendTransaction', [asTx(tx)]);
      assert.equal(r.body.result, HASH, plan.op + ': ' + JSON.stringify(r.body));
      return s.calls[s.calls.length - 1];
    };
    for (const name of ['approve_aave_usdc', 'approve_aave_link', 'aave_supply', 'aave_withdraw', 'aave_repay']) {
      const c = await send(plans[name]);
      assert.equal(c.plan.autonomous, true, name);
      assert.equal(c.autonomous, true, name + ' ctx');
    }
    for (const name of ['aave_borrow', 'native_base']) {
      const c = await send(plans[name]);
      assert.notEqual(c.plan.autonomous, true, name);
      assert.equal(c.plan.autonomous, undefined, name);
      assert.equal(c.autonomous, false, name + ' ctx');
      assert.ok(s.logs.some(l => l.includes('op ' + plans[name].op + ' requires PHYSICAL confirmation (not eligible for autonomous signing)')), name + ' log');
    }
    await s.rpc('wallet_switchEthereumChain', [{chainId: '0xaa36a7'}]);
    for (const name of ['weth_wrap', 'weth_unwrap', 'uni_swap', 'uni_mint', 'uni_increase', 'uni_decrease', 'uni_collect']) {
      const c = await send(plans[name]);
      assert.equal(c.plan.autonomous, true, name);
    }
    for (const name of ['approve_nfpm', 'approve_router']) {
      const c = await send(plans[name]);
      assert.equal(c.plan.autonomous, true, name);
      assert.equal(c.autonomous, true, name + ' ctx');
    }
    for (const name of ['native_eth']) {
      const c = await send(plans[name]);
      assert.equal(c.plan.autonomous, undefined, name);
    }
  } finally { await s.close(); }
});

test('decoder: approve(MaxUint256) without a resolved cap is rejected; with resolvedMaxAmount it is capped to the wallet balance', () => {
  for (const [token, spender, chain] of [[BASE.tokens.USDC, BASE.aave, '84532'], [BASE.tokens.LINK, BASE.aave, '84532'], [ETH.tokens.USDC, ETH.router, '11155111']]) {
    const tx = {from: wallet, to: token, data: ABI.erc20.encodeFunctionData('approve', [spender, MAX256])};
    assert.throws(() => decodeTransaction(tx, chain, {wallet, blockTime: BLOCK}), e => {
      assert.ok(e instanceof UnsupportedTransactionError);
      assert.equal(e.code, 'MAX_RESOLUTION_REQUIRED');
      assert.match(e.message, /capped to the wallet token balance/);
      return true;
    });
  }
  const usdc = {from: wallet, to: BASE.tokens.USDC, data: ABI.erc20.encodeFunctionData('approve', [BASE.aave, MAX256])};
  const capped = decodeTransaction(usdc, '84532', {wallet, resolvedMaxAmount: 1000000000n});
  assert.deepEqual(capped.plan, {op: 'approve', chain_id: '84532', token: 'USDC', amount: '1000000000', fee: 1});
  assert.ok(capped.notes.some(n => n === 'Unlimited ERC-20 approval (MaxUint256) capped on-chain to wallet balance 1000000000'), capped.notes.join(' | '));
  assert.equal(buildRequest(capped.plan, wallet, tf).tx.data.toLowerCase(), ABI.erc20.encodeFunctionData('approve', [BASE.aave, 1000000000n]).toLowerCase());
  const link = decodeTransaction({from: wallet, to: BASE.tokens.LINK, data: ABI.erc20.encodeFunctionData('approve', [BASE.aave, MAX256])}, '84532', {wallet, resolvedMaxAmount: '800000000000000000'});
  assert.deepEqual(link.plan, {op: 'approve', chain_id: '84532', token: 'LINK', amount: '800000000000000000', fee: 1});
  const router = decodeTransaction({from: wallet, to: ETH.tokens.USDC, data: ABI.erc20.encodeFunctionData('approve', [ETH.router, MAX256])}, '11155111', {wallet, resolvedMaxAmount: 5n});
  assert.deepEqual(router.plan, {op: 'approve', chain_id: '11155111', token: 'USDC', amount: '5', fee: 3});
  rejects(() => decodeTransaction(usdc, '84532', {wallet, resolvedMaxAmount: 0n}), 'ZERO_BALANCE');
  rejects(() => decodeTransaction(usdc, '84532', {wallet, resolvedMaxAmount: 1n << 64n}), 'AMOUNT_OUT_OF_RANGE');
  rejects(() => decodeTransaction(usdc, '84532', {wallet, resolvedMaxAmount: MAX256}), 'UNLIMITED_APPROVAL_BLOCKED');
  // a resolved cap never applies to a bounded approval amount
  assert.equal(decodeTransaction({from: wallet, to: BASE.tokens.USDC, data: ABI.erc20.encodeFunctionData('approve', [BASE.aave, 100n])}, '84532', {wallet, resolvedMaxAmount: 7n}).plan.amount, '100');
  // bounded approvals still decode
  assert.equal(decodeTransaction({from: wallet, to: BASE.tokens.USDC, data: ABI.erc20.encodeFunctionData('approve', [BASE.aave, 100n])}, '84532', {wallet}).plan.amount, '100');
});

test('http: approve(MaxUint256) is capped on-chain to the wallet token balance; zero balance is rejected', async () => {
  const seen = [];
  let balance = 1000000000n;
  const s = await startServer({chainId: '84532', autonomous: true, resolveApproveBalance: async req => { seen.push(req); return balance; }});
  try {
    const tx = {from: wallet, to: BASE.tokens.USDC, data: ABI.erc20.encodeFunctionData('approve', [BASE.aave, MAX256])};
    const r = await s.rpc('eth_sendTransaction', [tx]);
    assert.equal(r.body.result, HASH, JSON.stringify(r.body));
    assert.deepEqual(s.calls[0].plan, {op: 'approve', chain_id: '84532', token: 'USDC', amount: '1000000000', fee: 1, autonomous: true});
    assert.equal(buildRequest(s.calls[0].plan, wallet, tf).tx.data.toLowerCase(), ABI.erc20.encodeFunctionData('approve', [BASE.aave, 1000000000n]).toLowerCase());
    assert.equal(seen.length, 1);
    assert.equal(seen[0].token.toLowerCase(), BASE.tokens.USDC.toLowerCase());
    assert.equal(seen[0].wallet, wallet);
    assert.equal(seen[0].chainId, '84532');
    assert.ok(s.logs.some(l => l === '[bridge] capped unlimited approve (USDC) -> 1000000000'), s.logs.join(' | '));
    assert.ok(s.logs.some(l => l.includes('note: Unlimited ERC-20 approval (MaxUint256) capped on-chain to wallet balance 1000000000')), s.logs.join(' | '));

    balance = 0n;
    const z = await s.rpc('eth_sendTransaction', [tx]);
    assert.equal(z.body.error.code, 4001);
    assert.equal(z.body.error.data.reason, 'ZERO_BALANCE');
    assert.match(z.body.error.message, /No token balance available to approve/);
    assert.equal(s.calls.length, 1);
    assert.ok(s.logs.some(l => l.includes('eth_sendTransaction rejected:') && l.includes('selector=0x095ea7b3') && l.includes('code=ZERO_BALANCE')), s.logs.join(' | '));

    balance = (1n << 64n);
    const big = await s.rpc('eth_sendTransaction', [{from: wallet, to: BASE.tokens.LINK, data: ABI.erc20.encodeFunctionData('approve', [BASE.aave, MAX256])}]);
    assert.equal(big.body.error.code, 4001);
    assert.equal(big.body.error.data.reason, 'AMOUNT_OUT_OF_RANGE');
    assert.equal(s.calls.length, 1);

    // bounded approve does not read the balance
    balance = 5n;
    const before = seen.length;
    const plain = await s.rpc('eth_sendTransaction', [{from: wallet, to: BASE.tokens.USDC, data: ABI.erc20.encodeFunctionData('approve', [BASE.aave, 100n])}]);
    assert.equal(plain.body.result, HASH);
    assert.equal(s.calls[1].plan.amount, '100');
    assert.equal(seen.length, before);

    // non-allowlisted spender is still rejected by policy and never reads the balance
    const bad = await s.rpc('eth_sendTransaction', [{from: wallet, to: BASE.tokens.USDC, data: ABI.erc20.encodeFunctionData('approve', [other, MAX256])}]);
    assert.equal(bad.body.error.code, 4001);
    assert.equal(bad.body.error.data.reason, 'SPENDER_NOT_ALLOWLISTED');
    assert.equal(seen.length, before);
  } finally { await s.close(); }
});

test('decoder: Aave withdraw/repay MAX needs a resolved bounded amount', () => {
  rejects(() => decodeTransaction(aaveMaxTx('withdraw', BASE.tokens.USDC), '84532', {wallet}), 'MAX_RESOLUTION_REQUIRED');
  rejects(() => decodeTransaction(aaveMaxTx('repay', BASE.tokens.LINK), '84532', {wallet}), 'MAX_RESOLUTION_REQUIRED');
  const w = decodeTransaction(aaveMaxTx('withdraw', BASE.tokens.USDC), '84532', {wallet, resolvedMaxAmount: 1000000378n});
  assert.deepEqual(w.plan, {op: 'aave_withdraw', chain_id: '84532', token: 'USDC', amount: '1000000378'});
  assert.equal(buildRequest(w.plan, wallet, tf).tx.data.toLowerCase(), ABI.aave.encodeFunctionData('withdraw', [BASE.tokens.USDC, 1000000378n, wallet]).toLowerCase());
  rejects(() => decodeTransaction(aaveMaxTx('withdraw', BASE.tokens.USDC), '84532', {wallet, resolvedMaxAmount: 0n}), 'NOTHING_TO_WITHDRAW');
  rejects(() => decodeTransaction(aaveMaxTx('withdraw', BASE.tokens.USDC), '84532', {wallet, resolvedMaxAmount: 1n << 64n}), 'AMOUNT_OUT_OF_RANGE');
});

test('http: Aave withdraw MAX resolves to the on-chain aToken balance', async () => {
  const seen = [];
  let supplied = 1000000378n;
  const s = await startServer({chainId: '84532', autonomous: true, resolveAaveMax: async req => { seen.push(req); return {aTokenBalance: supplied}; }});
  try {
    const r = await s.rpc('eth_sendTransaction', [aaveMaxTx('withdraw', BASE.tokens.USDC)]);
    assert.equal(r.body.result, HASH, JSON.stringify(r.body));
    assert.deepEqual(s.calls[0].plan, {op: 'aave_withdraw', chain_id: '84532', token: 'USDC', amount: '1000000378', autonomous: true});
    assert.equal(seen[0].op, 'aave_withdraw');
    assert.equal(seen[0].asset.toLowerCase(), BASE.tokens.USDC.toLowerCase());
    assert.equal(seen[0].wallet, wallet);
    assert.ok(s.logs.some(l => l === '[bridge] resolved Aave withdraw MAX -> 1000000378'), s.logs.join('\n'));

    supplied = 0n;
    const z = await s.rpc('eth_sendTransaction', [aaveMaxTx('withdraw', BASE.tokens.USDC)]);
    assert.equal(z.body.error.code, 4001);
    assert.match(z.body.error.message, /No supplied balance available to withdraw/);
    assert.equal(s.calls.length, 1);
  } finally { await s.close(); }
});

test('http: Aave repay MAX resolves to debt + 0.1% buffer, capped at the wallet LINK balance', async () => {
  let state = {variableDebt: 800005038175402790n, walletBalance: 800000000000000000n};
  const s = await startServer({chainId: '84532', autonomous: true, resolveAaveMax: async () => state});
  try {
    // wallet balance (0.8 LINK) is below debt -> capped at wallet balance
    let r = await s.rpc('eth_sendTransaction', [aaveMaxTx('repay', BASE.tokens.LINK)]);
    assert.equal(r.body.result, HASH, JSON.stringify(r.body));
    assert.deepEqual(s.calls[0].plan, {op: 'aave_repay', chain_id: '84532', token: 'LINK', amount: '800000000000000000', autonomous: true});

    // enough balance -> debt + debt/1000 + 1
    state = {variableDebt: 800005038175402790n, walletBalance: 5n * 10n ** 18n};
    const expected = 800005038175402790n + 800005038175402790n / 1000n + 1n;
    r = await s.rpc('eth_sendTransaction', [aaveMaxTx('repay', BASE.tokens.LINK)]);
    assert.equal(r.body.result, HASH, JSON.stringify(r.body));
    assert.equal(s.calls[1].plan.amount, expected.toString());
    assert.equal(buildRequest(s.calls[1].plan, wallet, tf).tx.data.toLowerCase(), ABI.aave.encodeFunctionData('repay', [BASE.tokens.LINK, expected, 2, wallet]).toLowerCase());
    assert.ok(s.logs.some(l => l === '[bridge] resolved Aave repay MAX -> ' + expected), s.logs.join('\n'));

    state = {variableDebt: 0n, walletBalance: 5n * 10n ** 18n};
    const z = await s.rpc('eth_sendTransaction', [aaveMaxTx('repay', BASE.tokens.LINK)]);
    assert.equal(z.body.error.code, 4001);
    assert.match(z.body.error.message, /No variable debt to repay/);

    state = {variableDebt: 10n ** 18n, walletBalance: 0n};
    const nb = await s.rpc('eth_sendTransaction', [aaveMaxTx('repay', BASE.tokens.LINK)]);
    assert.equal(nb.body.error.code, 4001);
    assert.equal(s.calls.length, 2);

    // non-MAX repay does not trigger resolution
    const plain = buildRequest(plans.aave_repay, wallet, tf).tx;
    state = null;
    assert.equal((await s.rpc('eth_sendTransaction', [asTx(plain)])).body.result, HASH);
    assert.equal(s.calls[2].plan.amount, '100');
  } finally { await s.close(); }
});

test('http: wallet_getCapabilities (EIP-5792) returns {}', async () => {
  const s = await startServer();
  try {
    const r = await s.rpc('wallet_getCapabilities', [wallet]);
    assert.equal(r.body.error, undefined);
    assert.deepEqual(r.body, {jsonrpc: '2.0', id: 7, result: {}});
  } finally { await s.close(); }
});

test('http: BNB Chain Testnet (97 / 0x61) can be switched to and added; health lists it; unknown chains still 4902', async () => {
  const s = await startServer();
  try {
    assert.deepEqual((await (await fetch(s.base + '/health')).json()).supportedChains, [11155111, 84532, 97, 8453, 42161, 56, 137, 4663]);
    assert.deepEqual((await (await fetch(s.base + '/health')).json()).transactionChains, [11155111, 84532, 8453, 42161, 56, 137, 4663]);
    assert.equal((await s.rpc('wallet_switchEthereumChain', [{chainId: '0x61'}])).body.result, null);
    assert.equal((await s.rpc('eth_chainId')).body.result, '0x61');
    assert.equal((await s.rpc('net_version')).body.result, '97');
    const h = await (await fetch(s.base + '/health')).json();
    assert.equal(h.chainId, '97');
    assert.equal(h.chainIdHex, '0x61');
    assert.equal((await s.rpc('wallet_addEthereumChain', [{chainId: '0x61', chainName: 'BNB Chain Testnet'}])).body.result, null);
    assert.equal((await s.rpc('wallet_switchEthereumChain', [{chainId: '97'}])).body.result, null);
    assert.equal((await s.rpc('wallet_switchEthereumChain', [{chainId: '0x38'}])).body.result, null); // BSC mainnet (56)
    assert.equal((await s.rpc('eth_chainId')).body.result, '0x38');
    assert.equal((await s.rpc('wallet_switchEthereumChain', [{chainId: '0x61'}])).body.result, null);
    assert.equal((await s.rpc('eth_chainId')).body.result, '0x61');
    assert.equal((await s.rpc('wallet_switchEthereumChain', [{chainId: '0x2ca'}])).body.error.code, 4902); // 714 is an off-chain EIP-712 domain id, not a wallet chain
    const b = await s.rpc('eth_getBalance', [wallet, 'latest']);
    assert.equal(b.body.error, undefined);
    assert.equal(s.proxied.at(-1).chain, '97');
    assert.equal((await s.rpc('wallet_switchEthereumChain', [{chainId: '0xaa36a7'}])).body.result, null);
    assert.equal((await s.rpc('eth_chainId')).body.result, '0xaa36a7');
  } finally { await s.close(); }
});

test('http: on BNB Chain Testnet, eth_sendTransaction is rejected before signing; personal_sign and Aster EIP-712 still reach the signer', async () => {
  const signer = new Wallet('0x' + '42'.repeat(32));
  const typed = [];
  const personal = [];
  const s = await startServer({
    signerAddress: signer.address,
    autonomous: true,
    onSignTypedData: async (td, w, ctx) => {
      typed.push(ctx.prep);
      assert.equal(ctx.prep.payload.autonomous, false);
      return {signature: await signer.signTypedData(ctx.prep.domain, ctx.prep.types, ctx.prep.message)};
    },
    onSignPersonalMessage: async (bytes, w, ctx) => {
      personal.push(ctx.prep);
      assert.equal(ctx.prep.payload.autonomous, false);
      return {signature: await signer.signMessage(bytes)};
    }
  });
  try {
    assert.equal((await s.rpc('wallet_switchEthereumChain', [{chainId: '0x61'}])).body.result, null);
    const tx = await s.rpc('eth_sendTransaction', [{from: signer.address, to: other, value: '0x1'}]);
    assert.equal(tx.body.error.code, 4001);
    assert.equal(tx.body.error.data.reason, 'UNSUPPORTED_CHAIN');
    assert.equal(s.calls.length, 0);

    // Aster login: "<address>_You are signing into Aster DEX <nonce>" via personal_sign
    const login = signer.address + '_You are signing into Aster DEX 1798305038891';
    const lp = await s.rpc('personal_sign', [hexlify(toUtf8Bytes(login)), signer.address]);
    assert.equal(lp.body.error, undefined);
    assert.match(lp.body.result, /^0x[0-9a-f]{130}$/);
    assert.equal(personal.length, 1);

    const domainTypes = [{name: 'name', type: 'string'}, {name: 'version', type: 'string'}, {name: 'chainId', type: 'uint256'}, {name: 'verifyingContract', type: 'address'}];
    const zero = '0x0000000000000000000000000000000000000000';
    // Aster API wallet (Pro API) approveAgentV3 as sent by asterdex-testnet.com: domain chainId = wallet chainId (97)
    const approveV3 = {
      types: {EIP712Domain: domainTypes, ApproveAgentArgV3: [
        {name: 'User', type: 'string'}, {name: 'AgentAddress', type: 'string'}, {name: 'AgentName', type: 'string'},
        {name: 'AsterChain', type: 'string'}, {name: 'IpWhitelist', type: 'string'}, {name: 'Expired', type: 'uint256'},
        {name: 'CanRead', type: 'bool'}, {name: 'CanSpotTrade', type: 'bool'}, {name: 'CanPerpTrade', type: 'bool'},
        {name: 'CanWithdraw', type: 'bool'}, {name: 'Nonce', type: 'uint256'}]},
      primaryType: 'ApproveAgentArgV3',
      domain: {name: 'AsterSignTransaction', version: '1', chainId: 97, verifyingContract: zero},
      message: {User: signer.address, AgentAddress: other, AgentName: 'agent', AsterChain: 'Testnet', IpWhitelist: '',
        Expired: '1806081038891', CanRead: true, CanSpotTrade: true, CanPerpTrade: true, CanWithdraw: false, Nonce: '1798305038891000'}
    };
    const a = await s.rpc('eth_signTypedData_v4', [signer.address, JSON.stringify(approveV3)]);
    assert.equal(a.body.error, undefined);
    assert.match(a.body.result, /^0x[0-9a-f]{130}$/);
    assert.equal(typed[0].payload.chain_id, '97');
    assert.equal(typed[0].payload.primary_type, 'ApproveAgentArgV3');
    assert.equal(typed[0].domainVerified, true);

    // Enable Trading derived agent: domain "Aster", primaryType ApproveAgent, chainId = wallet chain
    const derived = {
      types: {ApproveAgent: [{name: 'AsterChain', type: 'string'}, {name: 'AgentAddress', type: 'address'}, {name: 'AgentName', type: 'string'}, {name: 'Nonce', type: 'uint256'}, {name: 'Expired', type: 'uint256'}]},
      primaryType: 'ApproveAgent',
      domain: {name: 'Aster', version: '1', chainId: 97, verifyingContract: zero},
      message: {AsterChain: 'Testnet', AgentAddress: other, AgentName: '', Nonce: '1798305038891', Expired: '1806081038891'}
    };
    const d = await s.rpc('eth_signTypedData_v4', [signer.address, derived]);
    assert.equal(d.body.error, undefined);
    assert.equal(typed[1].payload.chain_id, '97');

    // Aster faucet claim: domain "Aster", primaryType ClaimTestnetToken, chainId = wallet chain
    const faucet = {
      types: {ClaimTestnetToken: [{name: 'AsterChain', type: 'string'}, {name: 'AsterAmount', type: 'string'}, {name: 'USDTAmount', type: 'string'}, {name: 'Nonce', type: 'uint256'}]},
      primaryType: 'ClaimTestnetToken',
      domain: {name: 'Aster', version: '1', chainId: 97, verifyingContract: zero},
      message: {AsterChain: 'Testnet', AsterAmount: '1000', USDTAmount: '1000', Nonce: '1798305038891'}
    };
    const f = await s.rpc('eth_signTypedData_v4', [signer.address, faucet]);
    assert.equal(f.body.error, undefined);
    assert.equal(typed[2].payload.primary_type, 'ClaimTestnetToken');

    // Off-chain Aster domain id 714 (agent-signed API requests) is accepted as a domain field while the wallet chain is 97;
    // the bridge does not require domain.chainId to equal the active chain, and signing stays physical.
    const offchain = {...approveV3, domain: {...approveV3.domain, chainId: 714}};
    const o = await s.rpc('eth_signTypedData_v4', [signer.address, JSON.stringify(offchain)]);
    assert.equal(o.body.error, undefined);
    assert.equal(typed[3].payload.chain_id, '714');
    assert.equal(typed[3].domainVerified, true);
    assert.notEqual(typed[3].digest, typed[0].digest);
    assert.equal((await s.rpc('eth_chainId')).body.result, '0x61');
    assert.equal(s.calls.length, 0);
  } finally { await s.close(); }
});

test('decoder: chain 97 is not a transaction chain', () => {
  rejects(() => decodeTransaction({from: wallet, to: other, data: '0x', value: '0x1'}, '97', {wallet, blockTime: BLOCK}), 'UNSUPPORTED_CHAIN');
});

// ---------- mainnets: Base (8453), Arbitrum One (42161), BNB Smart Chain (56), Polygon PoS (137) ----------
const MAINNETS = [
  {id: '8453', hex: '0x2105', name: 'Base', symbol: 'ETH', rpc: 'BASE_RPC_URL', url: 'https://base-rpc.publicnode.com'},
  {id: '42161', hex: '0xa4b1', name: 'Arbitrum One', symbol: 'ETH', rpc: 'ARBITRUM_RPC_URL', url: 'https://arbitrum-one-rpc.publicnode.com'},
  {id: '56', hex: '0x38', name: 'BNB Smart Chain', symbol: 'BNB', rpc: 'BSC_RPC_URL', url: 'https://bsc-rpc.publicnode.com'},
  {id: '137', hex: '0x89', name: 'Polygon PoS', symbol: 'POL', rpc: 'POLYGON_RPC_URL', url: 'https://polygon.drpc.org'}
];

test('mainnets: metadata (hex id, name, native currency, explorer, RPC) and mainnet flags', () => {
  assert.deepEqual([...MAINNET_CHAINS], ['8453', '42161', '56', '137', '4663']);
  for (const m of MAINNETS) {
    const n = NETWORKS[m.id];
    assert.ok(n, m.id);
    assert.equal(n.name, m.name);
    assert.equal(n.chainIdHex, m.hex);
    assert.equal(BigInt(m.hex), BigInt(m.id));
    assert.equal(n.isMainnet, true);
    assert.equal(n.supportsTransactions, true);
    assert.equal(n.nativeCurrency.symbol, m.symbol);
    assert.equal(n.nativeCurrency.decimals, 18);
    assert.match(n.explorer, /^https:\/\//);
    assert.equal(n.rpc, m.rpc);
    assert.equal(n.defaultRpc, m.url);
    assert.ok(n.tokens.USDC, m.id + ' USDC');
    assert.ok(n.aave, m.id + ' Aave Pool');
    if (m.id === '56') assert.ok(n.tokens.USDT, 'BSC USDT');
    assert.equal(isMainnetChain(m.id), true);
    assert.equal(chainSupportsTransactions(m.id), true);
  }
  for (const t of ['11155111', '84532', '97']) {
    assert.equal(isMainnetChain(t), false);
    assert.notEqual(NETWORKS[t].isMainnet, true);
  }
  assert.equal(chainSupportsTransactions('11155111'), true);
  assert.equal(chainSupportsTransactions('84532'), true);
  assert.equal(chainSupportsTransactions('97'), false);
});

test('mainnets: upstream RPC resolves env override first, then the verified default RPC', () => {
  for (const m of MAINNETS) {
    const saved = process.env[m.rpc];
    try {
      delete process.env[m.rpc];
      assert.equal(upstreamRpcUrl(m.id), m.id === '42161' ? 'https://arb1.arbitrum.io/rpc' : m.url);
      process.env[m.rpc] = 'https://example.invalid/rpc';
      assert.equal(upstreamRpcUrl(m.id), 'https://example.invalid/rpc');
    } finally {
      if (saved === undefined) delete process.env[m.rpc]; else process.env[m.rpc] = saved;
    }
  }
});

test('http: mainnets can be switched to / added; health lists them separately from transaction chains', async () => {
  const s = await startServer();
  try {
    const h0 = await (await fetch(s.base + '/health')).json();
    assert.deepEqual(h0.supportedChains, [11155111, 84532, 97, 8453, 42161, 56, 137, 4663]);
    assert.deepEqual(h0.transactionChains, [11155111, 84532, 8453, 42161, 56, 137, 4663]);
    assert.deepEqual(h0.mainnetChains, [8453, 42161, 56, 137, 4663]);
    assert.equal(h0.activeChainIsMainnet, false);
    assert.equal(h0.allowMainnetAutonomous, false);
    for (const m of MAINNETS) {
      const meta = h0.chains.find(c => c.chainId === Number(m.id));
      assert.deepEqual(meta, {chainId: Number(m.id), chainIdHex: m.hex, name: m.name, isMainnet: true, supportsTransactions: true, nativeCurrency: m.symbol, explorer: NETWORKS[m.id].explorer});
      assert.equal((await s.rpc('wallet_switchEthereumChain', [{chainId: m.hex}])).body.result, null, m.hex);
      assert.equal((await s.rpc('eth_chainId')).body.result, m.hex);
      assert.equal((await s.rpc('net_version')).body.result, m.id);
      const h = await (await fetch(s.base + '/health')).json();
      assert.equal(h.chainId, m.id);
      assert.equal(h.chainIdHex, m.hex);
      assert.equal(h.activeChainIsMainnet, true);
      assert.equal((await s.rpc('wallet_addEthereumChain', [{chainId: m.hex, chainName: m.name}])).body.result, null);
      assert.equal((await s.rpc('wallet_switchEthereumChain', [{chainId: m.id}])).body.result, null);
      const b = await s.rpc('eth_getBalance', [wallet, 'latest']);
      assert.equal(b.body.error, undefined);
      assert.equal(s.proxied.at(-1).chain, m.id);
    }
    // Unknown mainnets stay rejected and do not change the active chain.
    assert.equal((await s.rpc('wallet_switchEthereumChain', [{chainId: '0x1'}])).body.error.code, 4902);
    assert.equal((await s.rpc('wallet_switchEthereumChain', [{chainId: '0xa'}])).body.error.code, 4902);
    assert.equal((await s.rpc('eth_chainId')).body.result, '0x89');
    assert.equal((await s.rpc('wallet_switchEthereumChain', [{chainId: '0xaa36a7'}])).body.result, null);
    assert.equal((await (await fetch(s.base + '/health')).json()).activeChainIsMainnet, false);
  } finally { await s.close(); }
});

test('http: mainnets stay physical under -Autonomous WITHOUT --allow-mainnet-autonomous; personal_sign / EIP-712 stay physical', async () => {
  const signer = new Wallet('0x' + '42'.repeat(32));
  const typed = [], personal = [];
  const s = await startServer({
    signerAddress: signer.address,
    autonomous: true,
    onSignTypedData: async (td, w, ctx) => {
      typed.push(ctx.prep);
      assert.equal(ctx.prep.payload.autonomous, false);
      return {signature: await signer.signTypedData(ctx.prep.domain, ctx.prep.types, ctx.prep.message)};
    },
    onSignPersonalMessage: async (bytes, w, ctx) => {
      personal.push(ctx.prep);
      assert.equal(ctx.prep.payload.autonomous, false);
      return {signature: await signer.signMessage(bytes)};
    }
  });
  try {
    assert.equal(s.bridge.autonomous, true);
    assert.equal(s.bridge.allowMainnetAutonomous, false);
    for (const m of MAINNETS) {
      const n = NETWORKS[m.id];
      assert.equal((await s.rpc('wallet_switchEthereumChain', [{chainId: m.hex}])).body.result, null);
      const supply = {from: signer.address, to: n.aave, value: '0x0', data: ABI.aave.encodeFunctionData('supply', [n.tokens.USDC, 1000000n, signer.address, 0])};
      const r = await s.rpc('eth_sendTransaction', [supply]);
      assert.equal(r.body.error, undefined, m.id);
      assert.equal(s.calls.at(-1).autonomous, false, m.id + ' forced physical without --allow-mainnet-autonomous');
      assert.equal(s.calls.at(-1).plan.autonomous, undefined);
      const lp = await s.rpc('personal_sign', [hexlify(toUtf8Bytes('login on ' + m.name)), signer.address]);
      assert.equal(lp.body.error, undefined, m.id);
      assert.match(lp.body.result, /^0x[0-9a-f]{130}$/);
      const typedMail = {
        types: {EIP712Domain: [{name: 'name', type: 'string'}, {name: 'version', type: 'string'}, {name: 'chainId', type: 'uint256'}, {name: 'verifyingContract', type: 'address'}],
          Mail: [{name: 'contents', type: 'string'}]},
        primaryType: 'Mail',
        domain: {name: 'Mainnet dApp', version: '1', chainId: Number(m.id), verifyingContract: other},
        message: {contents: 'hello ' + m.name}
      };
      const t = await s.rpc('eth_signTypedData_v4', [signer.address, JSON.stringify(typedMail)]);
      assert.equal(t.body.error, undefined, m.id);
      assert.match(t.body.result, /^0x[0-9a-f]{130}$/);
      assert.equal(typed.at(-1).payload.chain_id, m.id);
    }
    assert.equal(personal.length, MAINNETS.length);
    assert.equal(typed.length, MAINNETS.length);
    assert.equal(s.calls.length, MAINNETS.length);
  } finally { await s.close(); }
});

test('http: mainnets allow autonomous ONLY for eligible ops when --allow-mainnet-autonomous is explicitly set', async () => {
  const s = await startServer({autonomous: true, allowMainnetAutonomous: true});
  try {
    const h = await (await fetch(s.base + '/health')).json();
    assert.equal(h.allowMainnetAutonomous, true);
    for (const m of MAINNETS) {
      const n = NETWORKS[m.id];
      assert.equal((await s.rpc('wallet_switchEthereumChain', [{chainId: m.hex}])).body.result, null);
      const supply = {from: wallet, to: n.aave, value: '0x0', data: ABI.aave.encodeFunctionData('supply', [n.tokens.USDC, 1000000n, wallet, 0])};
      const r1 = await s.rpc('eth_sendTransaction', [supply]);
      assert.equal(r1.body.error, undefined, m.id);
      assert.equal(s.calls.at(-1).autonomous, true, m.id + ' eligible Aave supply requests autonomous');
      assert.equal(s.calls.at(-1).plan.autonomous, true);
      const transfer = {from: wallet, to: other, value: '0x1'};
      const r2 = await s.rpc('eth_sendTransaction', [transfer]);
      assert.equal(r2.body.error, undefined, m.id);
      assert.equal(s.calls.at(-1).autonomous, false, m.id + ' native transfer stays physical');
    }
  } finally { await s.close(); }
});

test('decoder: mainnets decode allowlisted native/Aave ops and enforce BSC 18-dec cap', () => {
  for (const m of MAINNETS) {
    const n = NETWORKS[m.id];
    const nat = decodeTransaction({from: wallet, to: other, data: '0x', value: '0x1'}, m.id, {wallet, blockTime: BLOCK});
    assert.equal(nat.plan.op, 'native_transfer');
    assert.equal(nat.plan.chain_id, m.id);
    const sup = decodeTransaction({from: wallet, to: n.aave, data: ABI.aave.encodeFunctionData('supply', [n.tokens.USDC, 1000000n, wallet, 0]), value: '0x0'}, m.hex, {wallet, blockTime: BLOCK});
    assert.equal(sup.plan.op, 'aave_supply');
    assert.equal(sup.plan.chain_id, m.id);
    rejects(() => decodeTransaction({from: wallet, to: other, data: ABI.erc20.encodeFunctionData('approve', [wallet, 1n]), value: '0x0'}, m.id, {wallet, blockTime: BLOCK}), 'TARGET_NOT_ALLOWLISTED');
  }
  const bsc = NETWORKS['56'];
  const usdt = decodeTransaction({from: wallet, to: bsc.aave, data: ABI.aave.encodeFunctionData('supply', [bsc.tokens.USDT, 1000000000000000000n, wallet, 0]), value: '0x0'}, '56', {wallet, blockTime: BLOCK});
  assert.equal(usdt.plan.token, 'USDT');
  rejects(() => decodeTransaction({from: wallet, to: bsc.aave, data: ABI.aave.encodeFunctionData('supply', [bsc.tokens.USDT, 10000000000000000001n, wallet, 0]), value: '0x0'}, '56', {wallet, blockTime: BLOCK}), 'POLICY_REJECTED');
});

test('http: concurrent signing requests serialize cleanly', async () => {
  let active = 0, maxActive = 0;
  const s = await startServer({
    onSignAndBroadcast: async () => {
      active++; maxActive = Math.max(maxActive, active);
      await new Promise(r => setTimeout(r, 25));
      active--;
      return '0x' + 'aa'.repeat(32);
    }
  });
  try {
    const [r1, r2] = await Promise.all([
      s.rpc('eth_sendTransaction', [{from: wallet, to: other, value: '0x1'}]),
      s.rpc('eth_sendTransaction', [{from: wallet, to: other, value: '0x2'}])
    ]);
    assert.equal(r1.body.error, undefined);
    assert.equal(r2.body.error, undefined);
    assert.equal(maxActive, 1, 'signing calls must never overlap');
  } finally { await s.close(); }
});

test('CLI: --chain accepts the mainnets and rejects unknown chains; help lists mainnet RPC options', async () => {
  const out = [];
  assert.equal(await runCli(['--help'], {out: x => out.push(x), err: () => {}}), 0);
  for (const flag of ['--allow-mainnet-autonomous', '--rpc-base-mainnet', '--rpc-arbitrum', '--rpc-bsc', '--rpc-polygon', '8453', '42161']) assert.ok(out.join('\n').includes(flag), flag);
  for (const m of MAINNETS) {
    const errs = [];
    // Invalid --address stops the CLI right after chain validation, before any serial access.
    assert.equal(await runCli(['--chain', m.id, '--address', 'nope'], {out: () => {}, err: x => errs.push(x)}), 1);
    assert.match(errs.join('\n'), /--address must be/);
  }
  const errs = [];
  assert.equal(await runCli(['--chain', '10', '--address', 'nope'], {out: () => {}, err: x => errs.push(x)}), 1);
  assert.match(errs.join('\n'), /--chain must be one of 11155111, 84532, 97, 8453, 42161, 56, 137, 4663/);
});

test('extension popup: Testnet / Mainnet switch lists testnets and mainnets separately', () => {
  const html = readFileSync(path.join(root, 'extension', 'popup.html'), 'utf8');
  const js = readFileSync(path.join(root, 'extension', 'popup.js'), 'utf8');
  assert.match(html, /id="tabTestnet"/);
  assert.match(html, /id="tabMainnet"/);
  const testBlock = html.slice(html.indexOf('id="netsTestnet"'), html.indexOf('id="netsMainnet"'));
  const mainBlock = html.slice(html.indexOf('id="netsMainnet"'));
  assert.ok(html.indexOf('id="netsTestnet"') > 0 && html.indexOf('id="netsMainnet"') > html.indexOf('id="netsTestnet"'));
  for (const hex of ['0xaa36a7', '0x14a34', '0x61']) assert.ok(testBlock.includes('data-chain="' + hex + '"'), hex);
  for (const m of MAINNETS) {
    assert.ok(mainBlock.includes('data-chain="' + m.hex + '"'), m.hex);
    assert.ok(!testBlock.includes('data-chain="' + m.hex + '"'), m.hex + ' not in testnet list');
    assert.ok(js.includes('"' + m.hex + '"'), 'popup.js names ' + m.hex);
  }
  assert.match(html, /id="netsMainnet"[^>]*hidden/);
  assert.match(js, /activeChainIsMainnet/);
  assert.match(js, /MAINNET/);
  assert.match(js, /tabMainnet/);
});

// ---------- extension: per-origin permissions ----------
function loadExtensionBackground({ mainnet = false } = {}) {
  const local = {};
  const session = {};
  const mkArea = (store) => ({
    async get(key) {
      if (key === undefined || key === null) return { ...store };
      const keys = Array.isArray(key) ? key : [key];
      const out = {};
      for (const k of keys) if (k in store) out[k] = structuredClone(store[k]);
      return out;
    },
    async set(obj) { for (const [k, v] of Object.entries(obj)) store[k] = structuredClone(v); },
    async remove(key) { for (const k of [].concat(key)) delete store[k]; }
  });
  const messageListeners = [];
  const windowRemoved = [];
  const windows = new Map();
  const createdWindows = [];
  const tabMessages = [];
  const rpcCalls = [];
  let nextWin = 100;
  const chrome = {
    storage: { local: mkArea(local), session: mkArea(session) },
    runtime: {
      id: 'extid',
      getURL: (p) => 'chrome-extension://extid/' + p,
      onMessage: { addListener: (fn) => messageListeners.push(fn) }
    },
    tabs: {
      onRemoved: { addListener() {} },
      async sendMessage(tabId, msg) { tabMessages.push({ tabId, msg }); }
    },
    windows: {
      onRemoved: { addListener: (fn) => windowRemoved.push(fn) },
      async create(opts) { const id = nextWin++; windows.set(id, opts); createdWindows.push({ id, ...opts }); return { id }; },
      async get(id) { if (!windows.has(id)) throw new Error('No window'); return { id }; },
      async update(id) { if (!windows.has(id)) throw new Error('No window'); return { id }; },
      async remove(id) { if (windows.delete(id)) for (const fn of windowRemoved) fn(id); }
    }
  };
  const fetchMock = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/health')) {
      const body = { ok: true, chainIdHex: mainnet ? '0x2105' : '0x14a34', activeChainIsMainnet: mainnet, address: wallet };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    }
    const payload = JSON.parse(init.body);
    rpcCalls.push(payload);
    let result = null;
    if (payload.method === 'eth_requestAccounts' || payload.method === 'eth_accounts') result = [wallet];
    else if (payload.method === 'wallet_getPermissions' || payload.method === 'wallet_requestPermissions') result = [{ parentCapability: 'eth_accounts' }];
    else if (payload.method === 'eth_chainId') result = mainnet ? '0x2105' : '0x14a34';
    else if (payload.method === 'eth_sendTransaction') result = '0x' + 'ab'.repeat(32);
    else if (payload.method === 'personal_sign') result = '0x' + 'cd'.repeat(65);
    return { ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: payload.id, result }) };
  };
  const src = readFileSync(path.join(root, 'extension', 'background.js'), 'utf8');
  const fn = new Function('chrome', 'fetch', 'setInterval', src);
  fn(chrome, fetchMock, () => 0);
  const dispatch = (msg, sender) => new Promise((resolve, reject) => {
    let done = false;
    const sendResponse = (r) => { if (!done) { done = true; resolve(r); } };
    try {
      const ret = messageListeners[0](msg, sender, sendResponse);
      if (ret !== true) setTimeout(() => { if (!done) { done = true; resolve(undefined); } }, 20);
    } catch (e) { reject(e); }
    setTimeout(() => { if (!done) { done = true; reject(new Error('no response for ' + JSON.stringify(msg))); } }, 3000).unref?.();
  });
  let tabSeq = 1;
  const pageSender = (origin, tabId) => ({ id: 'extid', origin, url: origin === 'null' ? 'about:blank' : origin + '/dapp', tab: { id: tabId } });
  const page = (origin, method, params = [], tabId = 1) => dispatch({ type: 'RPC_REQUEST', payload: { id: 7, method, params } }, pageSender(origin, tabId));
  const ext = (msg) => dispatch(msg, { id: 'extid', url: 'chrome-extension://extid/popup.html' });
  const tick = () => new Promise((r) => setTimeout(r, 30));
  const closeWindowByUser = (id) => { windows.delete(id); for (const fn of windowRemoved) fn(id); };
  return { local, session, page, ext, dispatch, tick, createdWindows, windows, tabMessages, rpcCalls, closeWindowByUser, pageSender, tabSeq };
}

test('extension origins: unapproved eth_accounts returns [] without calling the bridge; reads stay public', async () => {
  const b = loadExtensionBackground();
  const r = await b.page('https://app.aave.com', 'eth_accounts');
  assert.deepEqual(r.result, []);
  assert.equal(b.rpcCalls.length, 0);
  const p = await b.page('https://app.aave.com', 'wallet_getPermissions');
  assert.deepEqual(p.result, []);
  assert.equal(b.rpcCalls.length, 0);
  for (const m of ['eth_chainId', 'net_version', 'eth_blockNumber', 'eth_call', 'eth_getBalance']) {
    const x = await b.page('https://random.example', m);
    assert.ok(!x.error, m);
  }
  assert.equal(b.rpcCalls.length, 5);
  assert.equal(b.createdWindows.length, 0);
});

test('extension origins: privileged methods from unapproved origins are rejected with 4100 and never forwarded', async () => {
  const b = loadExtensionBackground();
  for (const m of ['eth_sendTransaction', 'personal_sign', 'eth_signTypedData_v4', 'eth_signTypedData', 'wallet_switchEthereumChain', 'wallet_addEthereumChain', 'wallet_watchAsset', 'eth_sign', 'unknown_method']) {
    const r = await b.page('https://evil.example', m, [{}]);
    assert.equal(r.error && r.error.code, 4100, m);
    assert.match(r.error.message, /origin not connected/);
  }
  assert.equal(b.rpcCalls.length, 0);
  assert.equal(b.createdWindows.length, 0);
  // opaque / file origins cannot be approved and are rejected for privileged calls
  const o = await b.page('null', 'eth_sendTransaction', [{}]);
  assert.equal(o.error.code, 4100);
  const f = await b.dispatch({ type: 'RPC_REQUEST', payload: { id: 1, method: 'personal_sign', params: [] } }, { id: 'extid', url: 'file:///C:/x.html', tab: { id: 3 } });
  assert.equal(f.error.code, 4100);
  const c = await b.page('null', 'eth_requestAccounts');
  assert.equal(c.error.code, 4100);
  assert.equal(b.createdWindows.length, 0);
  assert.equal(b.rpcCalls.length, 0);
});

test('extension origins: approval popup persists the origin, dedups prompts, then forwards', async () => {
  const b = loadExtensionBackground({ mainnet: true });
  const first = b.page('https://app.aave.com', 'eth_requestAccounts');
  const second = b.page('https://app.aave.com', 'wallet_requestPermissions', [{ eth_accounts: {} }]);
  await b.tick();
  assert.equal(b.createdWindows.length, 1, 'concurrent requests for the same origin share one popup');
  const w = b.createdWindows[0];
  assert.equal(w.type, 'popup');
  assert.match(w.url, /^chrome-extension:\/\/extid\/approve\.html\?id=/);
  const id = new URL(w.url).searchParams.get('id');
  const info = await b.ext({ type: 'GET_PENDING_APPROVAL', id });
  assert.equal(info.ok, true);
  assert.equal(info.origin, 'https://app.aave.com');
  assert.equal(info.mainnet, true);
  assert.equal(b.rpcCalls.length, 0, 'nothing forwarded before approval');
  // spoofed origin in payload is ignored: origin comes from sender
  const res = await b.ext({ type: 'RESOLVE_APPROVAL', id, approved: true });
  assert.equal(res.ok, true);
  const [r1, r2] = await Promise.all([first, second]);
  assert.deepEqual(r1.result, [wallet]);
  assert.deepEqual(r2.result, [{ parentCapability: 'eth_accounts' }]);
  assert.ok(b.local.allowedOrigins['https://app.aave.com']);
  assert.equal(b.windows.size, 0, 'approval window closed after decision');
  const acc = await b.page('https://app.aave.com', 'eth_accounts');
  assert.deepEqual(acc.result, [wallet]);
  const tx = await b.page('https://app.aave.com', 'eth_sendTransaction', [{}]);
  assert.ok(!tx.error);
  // a different origin (even same site, different scheme/port) is still unapproved
  const otherPort = await b.page('https://app.aave.com:8443', 'eth_sendTransaction', [{}]);
  assert.equal(otherPort.error.code, 4100);
  const again = await b.page('https://app.aave.com', 'eth_requestAccounts');
  assert.deepEqual(again.result, [wallet]);
  assert.equal(b.createdWindows.length, 1, 'already approved origin does not prompt again');
  const perms = await b.page('https://app.aave.com', 'wallet_getPermissions');
  assert.deepEqual(perms.result, [{ parentCapability: 'eth_accounts' }]);
});

test('extension origins: rejection and window close reject with 4001 and do not persist', async () => {
  const b = loadExtensionBackground();
  const p1 = b.page('https://evil.example', 'eth_requestAccounts');
  await b.tick();
  const id1 = new URL(b.createdWindows[0].url).searchParams.get('id');
  await b.ext({ type: 'RESOLVE_APPROVAL', id: id1, approved: false });
  const r1 = await p1;
  assert.equal(r1.error.code, 4001);
  assert.equal(r1.error.message, 'User rejected the request');

  const p2 = b.page('https://other.example', 'wallet_requestPermissions');
  await b.tick();
  const w2 = b.createdWindows[1];
  b.closeWindowByUser(w2.id);
  const r2 = await p2;
  assert.equal(r2.error.code, 4001);
  assert.deepEqual(b.local.allowedOrigins || {}, {});
  assert.equal(b.rpcCalls.length, 0);
  const tx = await b.page('https://evil.example', 'personal_sign', ['0x00', wallet]);
  assert.equal(tx.error.code, 4100);
});

test('extension origins: revoke removes origin and notifies its tabs with accountsChanged []', async () => {
  const b = loadExtensionBackground();
  for (const [origin, tab] of [['https://a.example', 11], ['https://b.example', 12]]) {
    const p = b.page(origin, 'eth_requestAccounts', [], tab);
    await b.tick();
    const w = b.createdWindows[b.createdWindows.length - 1];
    await b.ext({ type: 'RESOLVE_APPROVAL', id: new URL(w.url).searchParams.get('id'), approved: true });
    await p;
  }
  let list = await b.ext({ type: 'GET_ORIGINS' });
  assert.deepEqual(list.origins.map(o => o.origin), ['https://a.example', 'https://b.example']);
  b.tabMessages.length = 0;
  const rv = await b.ext({ type: 'REVOKE_ORIGIN', origin: 'https://a.example' });
  assert.equal(rv.ok, true);
  assert.deepEqual(rv.revoked, ['https://a.example']);
  assert.deepEqual(Object.keys(b.local.allowedOrigins), ['https://b.example']);
  const notified = b.tabMessages.filter(t => t.msg.event === 'accountsChanged');
  assert.deepEqual(notified.map(t => t.tabId), [11]);
  assert.deepEqual(notified[0].msg.data, []);
  const acc = await b.page('https://a.example', 'eth_accounts', [], 11);
  assert.deepEqual(acc.result, []);
  const tx = await b.page('https://a.example', 'eth_sendTransaction', [{}], 11);
  assert.equal(tx.error.code, 4100);

  // dApp-initiated wallet_revokePermissions
  b.tabMessages.length = 0;
  const wr = await b.page('https://b.example', 'wallet_revokePermissions', [{ eth_accounts: {} }], 12);
  assert.equal(wr.result, null);
  assert.deepEqual(b.local.allowedOrigins, {});
  assert.ok(b.tabMessages.some(t => t.tabId === 12 && t.msg.event === 'accountsChanged' && t.msg.data.length === 0));

  // revoke all
  b.local.allowedOrigins = { 'https://c.example': 1, 'https://d.example': 2 };
  const all = await b.ext({ type: 'REVOKE_ALL_ORIGINS' });
  assert.equal(all.ok, true);
  assert.deepEqual(b.local.allowedOrigins, {});
});

test('extension origins: approval window tab can load and resolve the pending origin', async () => {
  const b = loadExtensionBackground({ mainnet: true });
  const pending = b.page('https://app.aave.com', 'eth_requestAccounts');
  await b.tick();
  assert.equal(b.createdWindows.length, 1);
  const id = new URL(b.createdWindows[0].url).searchParams.get('id');
  // chrome.windows.create({ type: 'popup' }) hosts approve.html in a tab.
  const approvalSender = {
    id: 'extid',
    origin: 'chrome-extension://extid',
    url: 'chrome-extension://extid/approve.html?id=' + encodeURIComponent(id),
    tab: { id: 77 }
  };
  const info = await b.dispatch({ type: 'GET_PENDING_APPROVAL', id }, approvalSender);
  assert.equal(info.ok, true, info && info.error);
  assert.equal(info.origin, 'https://app.aave.com');
  const res = await b.dispatch({ type: 'RESOLVE_APPROVAL', id, approved: true }, approvalSender);
  assert.equal(res.ok, true, res && res.error);
  const r = await pending;
  assert.deepEqual(r.result, [wallet]);
  assert.ok(b.local.allowedOrigins['https://app.aave.com']);

  // A web page tab must still be unable to approve itself.
  const evil = b.page('https://evil.example', 'eth_requestAccounts');
  await b.tick();
  const evilId = new URL(b.createdWindows[b.createdWindows.length - 1].url).searchParams.get('id');
  const spoof = await b.dispatch({ type: 'RESOLVE_APPROVAL', id: evilId, approved: true }, b.pageSender('https://evil.example', 5));
  assert.equal(spoof && spoof.ok, false);
  const foreign = await b.dispatch({ type: 'RESOLVE_APPROVAL', id: evilId, approved: true }, {
    id: 'otherext',
    url: 'chrome-extension://otherext/approve.html?id=' + evilId,
    tab: { id: 78 }
  });
  assert.notEqual(foreign && foreign.ok, true);
  assert.equal(b.local.allowedOrigins['https://evil.example'], undefined);
  b.closeWindowByUser(b.createdWindows[b.createdWindows.length - 1].id);
  const rejected = await evil;
  assert.equal(rejected.error.code, 4001);
});
test('extension origins: web tabs cannot call extension-only messages; popup RPC still works', async () => {
  const b = loadExtensionBackground();
  b.local.allowedOrigins = { 'https://a.example': 1 };
  const tabSender = b.pageSender('https://evil.example', 5);
  for (const msg of [
    { type: 'REVOKE_ORIGIN', origin: 'https://a.example' },
    { type: 'REVOKE_ALL_ORIGINS' },
    { type: 'RESOLVE_APPROVAL', id: 'x', approved: true },
    { type: 'GET_PENDING_APPROVAL', id: 'x' },
    { type: 'GET_ORIGINS' },
    { type: 'SET_PORT', port: 9999 },
    { type: 'SWITCH_CHAIN', chainId: '0x2105' },
    { type: 'GET_HEALTH' }
  ]) {
    const r = await b.dispatch(msg, tabSender);
    assert.equal(r && r.ok, false, msg.type);
  }
  assert.deepEqual(Object.keys(b.local.allowedOrigins), ['https://a.example']);
  assert.equal(b.local.bridgePort, undefined);
  // the popup (no sender.tab) can switch chains through RPC_REQUEST
  const sw = await b.ext({ type: 'RPC_REQUEST', payload: { id: 1, method: 'wallet_switchEthereumChain', params: [{ chainId: '0x14a34' }] } });
  assert.ok(!sw.error);
  const h = await b.ext({ type: 'GET_HEALTH' });
  assert.equal(h.online, true);
});

test('extension origins: approve UI, popup revoke UI and content.js target origin', () => {
  const dir = path.join(root, 'extension');
  const approveHtml = readFileSync(path.join(dir, 'approve.html'), 'utf8');
  const approveJs = readFileSync(path.join(dir, 'approve.js'), 'utf8');
  assert.match(approveHtml, /<script src="approve\.js"><\/script>/);
  assert.doesNotMatch(approveHtml, /<script>[\s\S]*?<\/script>/);
  assert.doesNotMatch(approveHtml, /\son[a-z]+=/i);
  assert.match(approveHtml, /Allow/);
  assert.match(approveHtml, /Reject/);
  assert.match(approveHtml, /MAINNET/);
  assert.match(approveJs, /textContent/);
  assert.doesNotMatch(approveJs, /innerHTML/);
  const popupHtml = readFileSync(path.join(dir, 'popup.html'), 'utf8');
  const popupJs = readFileSync(path.join(dir, 'popup.js'), 'utf8');
  assert.match(popupHtml, /Connected sites/);
  assert.match(popupHtml, /id="revokeAll"/);
  assert.match(popupJs, /REVOKE_ORIGIN/);
  assert.match(popupJs, /REVOKE_ALL_ORIGINS/);
  const content = readFileSync(path.join(dir, 'content.js'), 'utf8');
  assert.match(content, /window\.location\.origin/);
  assert.doesNotMatch(content, /postMessage\([^;]*,\s*"\*"\)/);
  const bg = readFileSync(path.join(dir, 'background.js'), 'utf8');
  assert.match(bg, /allowedOrigins/);
  assert.match(bg, /sender\.origin/);
});

test('decoder + bridge: erc20_transfer decodes cleanly on Arbitrum and always forces physical T-Display confirmation', async () => {
  const arbUsdc = NETWORKS['42161'].tokens.USDC;
  const hlBridge2 = '0x2Df1c51E09aECF9cacB7bc98cB1742757f163dF7';
  const data = ABI.erc20.encodeFunctionData('transfer', [hlBridge2, 100000000n]);
  const res = decodeTransaction({from: wallet, to: arbUsdc, data}, '42161', {wallet, blockTime: BLOCK});
  assert.deepEqual(res.plan, {op: 'erc20_transfer', chain_id: '42161', token: 'USDC', recipient: hlBridge2, amount: '100000000'});
  assert.equal(isAutonomousEligible(res.plan), false);
  rejects(() => decodeTransaction({from: wallet, to: arbUsdc, data: ABI.erc20.encodeFunctionData('transfer', [hlBridge2, 0n])}, '42161', {wallet, blockTime: BLOCK}), 'UNSUPPORTED_ARGUMENT');
  rejects(() => decodeTransaction({from: wallet, to: arbUsdc, data: ABI.erc20.encodeFunctionData('transfer', ['0x0000000000000000000000000000000000000000', 1n])}, '42161', {wallet, blockTime: BLOCK}), 'INVALID_ADDRESS');
  const s = await startServer({chainId: '42161', autonomous: true, allowMainnetAutonomous: true});
  try {
    const r = await s.rpc('eth_sendTransaction', [{from: wallet, to: arbUsdc, data}]);
    assert.equal(r.body.error, undefined);
    assert.equal(s.calls.at(-1).plan.op, 'erc20_transfer');
    assert.equal(s.calls.at(-1).autonomous, false, 'erc20_transfer must never be autonomous');
  } finally {
    await s.close();
  }
});

const AAVE_MC = new Interface([
  'function multicall(bytes[] data) returns (bytes[])',
  'function setUserEMode(uint8 categoryId)',
  'function setUserUseReserveAsCollateral(address asset, bool useAsCollateral)',
  'function supply(address asset,uint256 amount,address onBehalfOf,uint16 referralCode)',
  'function withdraw(address asset,uint256 amount,address to) returns (uint256)'
]);
const ARB = NETWORKS['42161'];
function aaveMulticall(inner) { return AAVE_MC.encodeFunctionData('multicall', [inner]); }
const supplyInner = (amount = 13806656n, onBehalf = wallet, asset = ARB.tokens.USDC) => AAVE_MC.encodeFunctionData('supply', [asset, amount, onBehalf, 0]);
const eModeInner = (c = 0) => AAVE_MC.encodeFunctionData('setUserEMode', [c]);

test('decoder: Aave Pool multicall with a single supply maps to aave_supply and forces physical confirmation', () => {
  const data = aaveMulticall([supplyInner()]);
  const res = decodeTransaction({from: wallet, to: ARB.aave, data, value: '0x0'}, '42161', {wallet, blockTime: BLOCK});
  assert.deepEqual(res.plan, {op: 'aave_supply', chain_id: '42161', token: 'USDC', amount: '13806656'});
  assert.equal(res.decoded.kind, 'aave_multicall');
  assert.equal(res.decoded.forcePhysical, true);
  assert.equal(res.decoded.summary, 'supply 13.806656 USDC');
});

test('decoder: Aave Pool multicall setUserEMode(0) + supply maps to aave_supply, summary lists both, physical only', async () => {
  const data = aaveMulticall([eModeInner(0), supplyInner()]);
  const res = decodeTransaction({from: wallet, to: ARB.aave, data, value: '0x0'}, '42161', {wallet, blockTime: BLOCK});
  assert.deepEqual(res.plan, {op: 'aave_supply', chain_id: '42161', token: 'USDC', amount: '13806656'});
  assert.equal(res.decoded.summary, 'setEMode 0 + supply 13.806656 USDC');
  assert.equal(res.decoded.forcePhysical, true);
  assert.ok(res.notes.some(n => n.includes('setEMode 0 + supply 13.806656 USDC')));
  const s = await startServer({chainId: '42161', autonomous: true, allowMainnetAutonomous: true});
  try {
    const r = await s.rpc('eth_sendTransaction', [{from: wallet, to: ARB.aave, data}]);
    assert.equal(r.body.error, undefined, JSON.stringify(r.body));
    assert.equal(s.calls.at(-1).plan.op, 'aave_supply');
    assert.equal(s.calls.at(-1).autonomous, false, 'multicall must never be autonomous');
    assert.equal(s.calls.at(-1).plan.autonomous, undefined);
  } finally { await s.close(); }
});

test('decoder: Aave Pool multicall rejects unknown inner selector, foreign onBehalfOf, empty, nested, too many, and non-Aave target', () => {
  const unknown = aaveMulticall([supplyInner(), '0xdeadbeef']);
  rejects(() => decodeTransaction({from: wallet, to: ARB.aave, data: unknown}, '42161', {wallet, blockTime: BLOCK}), 'UNSUPPORTED_SELECTOR');
  const foreign = aaveMulticall([eModeInner(0), supplyInner(13806656n, other)]);
  rejects(() => decodeTransaction({from: wallet, to: ARB.aave, data: foreign}, '42161', {wallet, blockTime: BLOCK}), 'RECIPIENT_MISMATCH');
  const empty = aaveMulticall([]);
  rejects(() => decodeTransaction({from: wallet, to: ARB.aave, data: empty}, '42161', {wallet, blockTime: BLOCK}), 'UNSUPPORTED_ARGUMENT');
  const nested = aaveMulticall([aaveMulticall([supplyInner()])]);
  rejects(() => decodeTransaction({from: wallet, to: ARB.aave, data: nested}, '42161', {wallet, blockTime: BLOCK}), 'UNSUPPORTED_SELECTOR');
  const many = aaveMulticall([supplyInner(), eModeInner(0), eModeInner(1), eModeInner(0), eModeInner(1)]);
  rejects(() => decodeTransaction({from: wallet, to: ARB.aave, data: many}, '42161', {wallet, blockTime: BLOCK}), 'UNSUPPORTED_ARGUMENT');
  const ok = aaveMulticall([supplyInner()]);
  rejects(() => decodeTransaction({from: wallet, to: ARB.tokens.USDC, data: ok}, '42161', {wallet, blockTime: BLOCK}), 'UNSUPPORTED_SELECTOR');
  rejects(() => decodeTransaction({from: wallet, to: other, data: ok}, '42161', {wallet, blockTime: BLOCK}), 'TARGET_NOT_ALLOWLISTED');
  const configOnly = aaveMulticall([eModeInner(0)]);
  rejects(() => decodeTransaction({from: wallet, to: ARB.aave, data: configOnly}, '42161', {wallet, blockTime: BLOCK}), 'UNSUPPORTED_ARGUMENT');
});

test('rpc fallback: Arbitrum proxy retries arb1 after publicnode 403, keeps env override first, and falls back on network errors', async () => {
  const {defaultProxyRpc, upstreamRpcUrls} = await import('./local-bridge.mjs');
  const saved = process.env.ARBITRUM_RPC_URL;
  const realFetch = globalThis.fetch;
  try {
    delete process.env.ARBITRUM_RPC_URL;
    assert.deepEqual(upstreamRpcUrls('42161'), ['https://arb1.arbitrum.io/rpc', 'https://arbitrum-one-rpc.publicnode.com']);
    process.env.ARBITRUM_RPC_URL = 'https://arbitrum-one-rpc.publicnode.com';
    assert.deepEqual(upstreamRpcUrls('42161'), ['https://arbitrum-one-rpc.publicnode.com', 'https://arb1.arbitrum.io/rpc']);
    const seen = [];
    globalThis.fetch = async (url) => {
      seen.push(String(url));
      if (String(url).includes('publicnode')) return new Response('forbidden', {status: 403});
      return new Response(JSON.stringify({jsonrpc: '2.0', id: 1, result: '0xabc'}), {status: 200, headers: {'content-type': 'application/json'}});
    };
    const out = await defaultProxyRpc('42161', {jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: []});
    assert.equal(out.result, '0xabc');
    assert.deepEqual(seen, ['https://arbitrum-one-rpc.publicnode.com', 'https://arb1.arbitrum.io/rpc']);

    delete process.env.ARBITRUM_RPC_URL;
    const seen2 = [];
    globalThis.fetch = async (url) => {
      seen2.push(String(url));
      if (String(url).includes('arb1.arbitrum.io')) throw new TypeError('fetch failed');
      return new Response(JSON.stringify({jsonrpc: '2.0', id: 1, result: '0xdef'}), {status: 200});
    };
    const out2 = await defaultProxyRpc('42161', {jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: []});
    assert.equal(out2.result, '0xdef');
    assert.deepEqual(seen2, ['https://arb1.arbitrum.io/rpc', 'https://arbitrum-one-rpc.publicnode.com']);
  } finally {
    globalThis.fetch = realFetch;
    if (saved === undefined) delete process.env.ARBITRUM_RPC_URL; else process.env.ARBITRUM_RPC_URL = saved;
  }
});


test('Robinhood requires physical approval even for otherwise eligible operations', () => {
  for (const chain_id of ['4663', 4663]) {
    assert.equal(isAutonomousEligible({chain_id, op:'uni_swap'}), false);
    assert.equal(isAutonomousEligible({chain_id, op:'approve', fee:3}), false);
  }
});

test('autonomous HTTP requires a private native client and fails closed without provisioning', async()=>{
  assert.throws(()=>createHttpServer(createLocalBridge({autonomous:true})),/agent token/);
  const s=await startServer({autonomous:true});
  try {
    assert.equal((await fetch(s.base+'/rpc',{method:'POST'})).status,401);
    assert.equal((await s.rpc('eth_chainId',[],{authorization:'Bearer invalid'})).status,401);
    assert.equal((await s.rpc('eth_chainId',[],{origin:'http://localhost:3000'})).status,401);
    assert.equal((await s.rpc('eth_chainId')).status,200);
    assert.equal(s.calls.length,0);
  } finally { await s.close(); }
});

test('remote bind requires bridge bearer token; unauthenticated /health is liveness-only', async () => {
  const bridgeToken = 'ab'.repeat(32);
  assert.throws(
    () => createHttpServer(createLocalBridge({signerAddress: wallet}), {bindHost: '0.0.0.0'}),
    /PIXRO_BRIDGE_TOKEN/
  );
  const bridge = createLocalBridge({
    signerAddress: wallet,
    getBlockTime: async () => BLOCK,
    onSignAndBroadcast: async () => ({hash: HASH}),
    proxyRpc: async (_c, payload) => ({jsonrpc: '2.0', id: payload.id, result: '0xaa36a7'}),
    log: () => {}
  });
  const server = createHttpServer(bridge, {bindHost: '0.0.0.0', bridgeToken, log: () => {}});
  const addr = await listen(server, 0, '127.0.0.1'); // listen locally; auth policy still uses bindHost
  const base = 'http://127.0.0.1:' + addr.port;
  try {
    assert.equal(isAllowedHost('100.93.136.8:8788', {bindHost: '0.0.0.0'}), true);
    assert.equal(isAllowedHost('evil.example', {bindHost: '127.0.0.1'}), false);
    assert.equal(bearerMatches('Bearer ' + bridgeToken, bridgeToken), true);
    assert.equal(bearerMatches('Bearer nope', bridgeToken), false);

    const live = await fetch(base + '/health', {headers: {host: '100.93.136.8:' + addr.port}});
    assert.equal(live.status, 200);
    assert.deepEqual(await live.json(), {ok: true});

    const denied = await fetch(base + '/rpc', {
      method: 'POST',
      headers: {'content-type': 'application/json', host: '100.93.136.8:' + addr.port},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: []})
    });
    assert.equal(denied.status, 401);

    const full = await fetch(base + '/health', {
      headers: {host: '100.93.136.8:' + addr.port, authorization: 'Bearer ' + bridgeToken}
    });
    assert.equal(full.status, 200);
    const body = await full.json();
    assert.equal(body.ok, true);
    assert.equal(body.address, wallet);
    assert.equal(body.board, 'ok');

    const rpc = await fetch(base + '/rpc', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        host: '100.93.136.8:' + addr.port,
        authorization: 'Bearer ' + bridgeToken
      },
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: []})
    });
    assert.equal(rpc.status, 200);
    assert.equal((await rpc.json()).result, '0xaa36a7');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('loopback /health reports board unavailable when the wallet cannot be resolved', async () => {
  const bridge = createLocalBridge({
    getWalletAddress: async () => { throw new Error('board offline'); },
    log: () => {}
  });
  const server = createHttpServer(bridge, {log: () => {}});
  const addr = await listen(server, 0);
  try {
    const h = await (await fetch('http://127.0.0.1:' + addr.port + '/health')).json();
    assert.equal(h.ok, true);
    assert.equal(h.board, 'unavailable');
    assert.match(h.boardError, /board offline/);
  } finally {
    await new Promise((r) => server.close(r));
  }
});
