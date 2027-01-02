#!/usr/bin/env node
// Local EIP-1193 JSON-RPC bridge for Pixro on LilyGO T-Display.
// Zero external services: a Chrome/Edge extension (extension/, EIP-6963) or a
// local tool talks HTTP to 127.0.0.1 and this bridge translates
// eth_sendTransaction into the existing gateway pipeline (transactions.mjs /
// rpc.mjs) over the authenticated serial link. No firmware change.
// Only calldata that tx-decoder.mjs maps onto an allowlisted signer plan is
// signed; personal_sign / EIP-712 are rejected with 4200 until the firmware
// enables them.
import {timingSafeEqual} from 'node:crypto';
import http from 'node:http';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {Interface, getAddress, verifyMessage, verifyTypedData} from 'ethers';
import {NETWORKS, ABI, buildRequest} from './transactions.mjs';
import {decodeTransaction, positionLookupId, UnsupportedTransactionError, normalizeChainId, SUPPORTED_CHAINS, aaveMaxAmountRequest, erc20UnlimitedApproveRequest, isAutonomousEligible} from './tx-decoder.mjs';
import {preparePersonalSignRequest, prepareTypedDataRequest} from './rpc.mjs';
import {getRobinhoodStatus, validateRobinhoodSwap, buildRobinhoodSwapTx, ROBINHOOD_RPC_DEFAULT} from './robinhood.mjs';
import {loadAgentToken, loadBridgeToken, loadRelayToken, loadSerialPsk, isLoopbackHost} from './secrets.mjs';

export const DEFAULT_HTTP_PORT = 8788;
export const MAX_BODY_BYTES = 256 * 1024;
export const CHAIN_HEX = Object.freeze({'11155111': '0xaa36a7', '84532': '0x14a34', '97': '0x61', '8453': '0x2105', '42161': '0xa4b1', '56': '0x38', '137': '0x89', '4663': '0x1237'});
// Chains the EIP-1193 provider can be connected to / switched to. BNB Chain Testnet (97) is for
// Aster Testnet login, faucet and ApproveAgent signatures (personal_sign / EIP-712, always physical).
// On-chain transactions remain limited to tx-decoder SUPPORTED_CHAINS (11155111, 84532).
// Mainnets Base (8453), Arbitrum One (42161), BNB Smart Chain (56) and Polygon PoS (137) are prepared the
// same way: connection, read-only RPC and physical personal_sign / EIP-712 only. The firmware rejects
// transactions on any chain other than 84532 / 11155111, and mainnets are never signed autonomously.
export const MAINNET_CHAINS = Object.freeze(['8453', '42161', '56', '137', '4663']);
export const BRIDGE_CHAINS = Object.freeze(['11155111', '84532', '97', ...MAINNET_CHAINS]);
export function isMainnetChain(chainId) {
  return MAINNET_CHAINS.includes(String(chainId)) || NETWORKS[String(chainId)]?.isMainnet === true;
}
export function chainSupportsTransactions(chainId) {
  return SUPPORTED_CHAINS.includes(String(chainId));
}
export const READ_ONLY_METHODS = Object.freeze([
  'eth_call', 'eth_getBalance', 'eth_blockNumber', 'eth_getTransactionCount', 'eth_getTransactionReceipt',
  'eth_getTransactionByHash', 'eth_estimateGas', 'eth_gasPrice', 'eth_feeHistory', 'eth_maxPriorityFeePerGas',
  'eth_getCode', 'eth_getLogs', 'eth_getBlockByNumber', 'eth_getBlockByHash',
  // harmless extras commonly requested by dApps / ethers
  'eth_chainId', 'net_version', 'eth_syncing', 'eth_getStorageAt', 'eth_getBlockTransactionCountByNumber',
  'eth_getBlockTransactionCountByHash', 'web3_clientVersion'
]);
export const UNSUPPORTED_SIGNING_METHODS = Object.freeze([
  'eth_sign', 'eth_signTypedData', 'eth_signTypedData_v1', 'eth_signTypedData_v3', 'eth_signTransaction'
]);
export const RPC_ERRORS = Object.freeze({
  PARSE: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL: -32603,
  USER_REJECTED: 4001,
  UNAUTHORIZED: 4100,
  UNSUPPORTED_METHOD: 4200,
  DISCONNECTED: 4900,
  CHAIN_DISCONNECTED: 4901,
  CHAIN_NOT_ADDED: 4902
});

const lower = a => String(a).toLowerCase();
const json = v => JSON.stringify(v, (_, x) => typeof x === 'bigint' ? x.toString() : x);

export function rpcError(code, message, data) {
  const e = {code, message};
  if (data !== undefined) e.data = data;
  return e;
}

// Origin policy: extension pages/service workers, localhost pages, or no Origin
// (CLI / curl / Node). Any remote website origin is refused so a random page
// cannot reach the signer by talking to 127.0.0.1 directly.
export function isAllowedOrigin(origin) {
  if (origin === undefined || origin === null || origin === '') return true;
  if (typeof origin !== 'string') return false;
  const o = origin.trim();
  if (/^(chrome-extension|extension|moz-extension):\/\/[a-z0-9._-]+$/i.test(o)) return true;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(o)) return true;
  return false;
}

// DNS-rebinding guard: loopback binds require a loopback Host. Non-loopback binds
// (Docker / Tailscale) accept the configured bind host or any non-empty Host when
// binding 0.0.0.0 / :: — bearer auth is mandatory in that mode.
export function isAllowedHost(host, options = {}) {
  if (typeof host !== 'string') return false;
  const raw = host.trim();
  if (/^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i.test(raw)) return true;
  const bindHost = options.bindHost;
  if (!bindHost || isLoopbackHost(bindHost)) return false;
  const hostname = raw.replace(/:\d{1,5}$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname || /\s/.test(hostname)) return false;
  if (bindHost === '0.0.0.0' || bindHost === '::') return true;
  const allowed = new Set([String(bindHost).toLowerCase(), ...((options.allowHosts ?? []).map(h => String(h).toLowerCase()))]);
  return allowed.has(hostname);
}

export function bearerMatches(headerValue, token) {
  if (typeof token !== 'string' || !token) return false;
  const expected = Buffer.from('Bearer ' + token);
  const supplied = Buffer.from(headerValue ?? '');
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

function chainFromParam(v) {
  try { return normalizeChainId(v); } catch { return null; }
}

async function defaultPositionLookup(chainId, positionId) {
  const {providerFor} = await import('./rpc.mjs');
  const n = NETWORKS[chainId];
  const p = await providerFor(chainId);
  try {
    const {ABI} = await import('./transactions.mjs');
    const [owner] = ABI.manager.decodeFunctionResult('ownerOf', await p.call({to: n.manager, data: ABI.manager.encodeFunctionData('ownerOf', [positionId])}));
    const pos = ABI.manager.decodeFunctionResult('positions', await p.call({to: n.manager, data: ABI.manager.encodeFunctionData('positions', [positionId])}));
    return {position_id: String(positionId), owner, token0: pos[2], token1: pos[3], fee: Number(pos[4])};
  } finally { p.destroy(); }
}
async function defaultBlockTime(chainId) {
  const {providerFor} = await import('./rpc.mjs');
  const p = await providerFor(chainId);
  try { const b = await p.getBlock('latest'); if (!b) throw new Error('Latest block unavailable'); return b.timestamp; }
  finally { p.destroy(); }
}
// Aave V3 ProtocolDataProvider on Base Sepolia (read-only): resolves the dApp MAX button
// (MaxUint256) of withdraw/repay into a bounded amount the uint64 signer plan can carry.
export const AAVE_DATA_PROVIDER = Object.freeze({'84532': getAddress('0xbc9f5b7e248451cdd7ca54e717a2bfe1f32b566b')});
const DATA_PROVIDER = new Interface(['function getUserReserveData(address asset,address user) view returns (uint256 currentATokenBalance,uint256 currentStableDebt,uint256 currentVariableDebt,uint256 principalStableDebt,uint256 scaledVariableDebt,uint256 stableBorrowRate,uint256 liquidityRate,uint40 stableRateLastUpdated,bool usageAsCollateralEnabled)']);
const UINT64 = (1n << 64n) - 1n;
async function defaultResolveAaveMax({op, asset, wallet, chainId}) {
  const provider = AAVE_DATA_PROVIDER[chainId];
  if (!provider) throw new UnsupportedTransactionError('Aave MAX resolution is only available on Base Sepolia', 'UNSUPPORTED_CHAIN');
  const {providerFor} = await import('./rpc.mjs');
  const p = await providerFor(chainId);
  try {
    const reserve = DATA_PROVIDER.decodeFunctionResult('getUserReserveData', await p.call({to: provider, data: DATA_PROVIDER.encodeFunctionData('getUserReserveData', [asset, wallet])}));
    if (op === 'aave_withdraw') return {aTokenBalance: reserve.currentATokenBalance};
    const [walletBalance] = ABI.erc20.decodeFunctionResult('balanceOf', await p.call({to: asset, data: ABI.erc20.encodeFunctionData('balanceOf', [wallet])}));
    return {variableDebt: reserve.currentVariableDebt, walletBalance};
  } finally { p.destroy(); }
}
// ERC-20 balanceOf(wallet) on the active chain: caps an unlimited approve(spender, MaxUint256)
// to the wallet's current token balance so no unlimited allowance is ever signed.
async function defaultResolveApproveBalance({token, wallet, chainId}) {
  const {providerFor} = await import('./rpc.mjs');
  const p = await providerFor(chainId);
  try {
    const [balance] = ABI.erc20.decodeFunctionResult('balanceOf', await p.call({to: token, data: ABI.erc20.encodeFunctionData('balanceOf', [wallet])}));
    return balance;
  } finally { p.destroy(); }
}
async function defaultWalletAddress() {
  const {walletAddress} = await import('./rpc.mjs');
  return walletAddress();
}
async function defaultSignPersonalMessage(message, wallet) {
  const {signPersonalMessage} = await import('./rpc.mjs');
  return signPersonalMessage(message, wallet);
}
async function defaultSignTypedData(typedData, wallet) {
  const {signTypedData} = await import('./rpc.mjs');
  return signTypedData(typedData, wallet);
}
// Existing pipeline: prepare (nonce/gas/fees from RPC) -> T-Display sign -> verify -> broadcast.
async function defaultSignAndBroadcast(plan, {autonomous, log}) {
  const rpc = await import('./rpc.mjs');
  log(autonomous
    ? '[bridge] signing mode: AUTONOMOUS requested (plan.autonomous=true); the device signs without button confirmation only if an armed autonomous session covers this op, otherwise it rejects or asks for review'
    : '[bridge] signing mode: PHYSICAL confirmation required - review the transaction on the T-Display and hold the lower button to confirm');
  const record = await rpc.sign(plan);
  log('[bridge] device signed tx ' + record.tx_hash + ' (op ' + plan.op + ', chain ' + plan.chain_id + ')');
  const sent = await rpc.broadcast(record, record.tx_hash);
  log('[bridge] broadcast accepted: ' + sent.hash);
  return {hash: sent.hash, signed_hash: record.tx_hash};
}
// Per-network fallback upstreams, tried in order after the env override (e.g. ARBITRUM_RPC_URL).
// publicnode started answering HTTP 403 to this PC, so Arbitrum tries the official RPC first.
export const FALLBACK_RPC_URLS = Object.freeze({
  '42161': Object.freeze(['https://arb1.arbitrum.io/rpc', 'https://arbitrum-one-rpc.publicnode.com'])
});
export function upstreamRpcUrls(chainId) {
  const n = NETWORKS[chainId];
  if (!n) throw new Error('Unsupported chain ' + chainId);
  const urls = [];
  const add = u => { if (typeof u === 'string' && u && !urls.includes(u)) urls.push(u); };
  add(process.env[n.rpc]);
  for (const u of FALLBACK_RPC_URLS[chainId] ?? []) add(u);
  add(n.defaultRpc);
  if (!urls.length) throw new Error(n.rpc + ' is not set (pass --rpc-eth / --rpc-base or set the environment variable)');
  return urls;
}
export function upstreamRpcUrl(chainId) {
  return upstreamRpcUrls(chainId)[0];
}
function retryableStatus(status) { return status === 403 || status === 429 || status >= 500; }
export async function defaultProxyRpc(chainId, payload, fetchImpl = fetch) {
  const urls = upstreamRpcUrls(chainId);
  const body = JSON.stringify(payload);
  let lastError;
  for (let i = 0; i < urls.length; i++) {
    const url = urls[i];
    let res, text;
    try {
      res = await fetchImpl(url, {method: 'POST', headers: {'content-type': 'application/json'}, body, signal: AbortSignal.timeout(30000)});
      text = await res.text();
    } catch (e) {
      lastError = e instanceof Error ? e : new Error(String(e));
      continue; // network error / timeout: try the next upstream
    }
    if (!res.ok) {
      lastError = new Error('Upstream RPC HTTP ' + res.status);
      if (retryableStatus(res.status) && i < urls.length - 1) continue;
      throw lastError;
    }
    return JSON.parse(text);
  }
  throw lastError ?? new Error('No upstream RPC available');
}

/**
 * Create the bridge core (JSON-RPC dispatcher), independent of HTTP.
 * Injectable hooks (tests): getWalletAddress, getBlockTime, lookupPosition,
 * onSignAndBroadcast, proxyRpc, resolveAaveMax, resolveApproveBalance, log.
 */
export function createLocalBridge(options = {}) {
  const log = options.log ?? ((...a) => console.error(...a));
  const autonomous = options.autonomous === true;
  const allowMainnetAutonomous = options.allowMainnetAutonomous === true;
  const dryRun = options.dryRun === true;
  let signingChain = Promise.resolve();
  const withSigningLock = fn => { const next = signingChain.then(fn, fn); signingChain = next.catch(() => {}); return next; };
  const clampDeadlines = options.clampDeadlines !== false;
  const robinhoodValidate = options.robinhoodValidate ?? validateRobinhoodSwap;
  const robinhoodStatusFn = options.robinhoodStatus ?? getRobinhoodStatus;
  const robinhoodBuildSwapFn = options.robinhoodBuildSwap ?? buildRobinhoodSwapTx;
  const lookupPosition = options.lookupPosition ?? defaultPositionLookup;
  const getBlockTime = options.getBlockTime ?? defaultBlockTime;
  const signAndBroadcast = options.onSignAndBroadcast ?? defaultSignAndBroadcast;
  const signPersonalMessageFn = options.onSignPersonalMessage ?? defaultSignPersonalMessage;
  const signTypedDataFn = options.onSignTypedData ?? defaultSignTypedData;
  const proxyRpc = options.proxyRpc ?? defaultProxyRpc;
  const resolveAaveMax = options.resolveAaveMax ?? defaultResolveAaveMax;
  const resolveApproveBalance = options.resolveApproveBalance ?? defaultResolveApproveBalance;
  let chain = normalizeChainId(options.chainId ?? '11155111');
  if (!BRIDGE_CHAINS.includes(chain)) throw new Error('Unsupported initial chain ' + chain);
  let wallet = options.signerAddress ? getAddress(lower(options.signerAddress)) : null;
  const listeners = new Set();
  const stats = {requests: 0, signed: 0, rejected: 0};

  async function resolveWallet() {
    if (!wallet) wallet = getAddress(lower(await (options.getWalletAddress ?? defaultWalletAddress)()));
    return wallet;
  }
  function emit(event, data) { for (const fn of listeners) { try { fn(event, data); } catch {} } }
  function onEvent(fn) { listeners.add(fn); return () => listeners.delete(fn); }

  function health(address, extra = {}) {
    const board = extra.board ?? ((address ?? wallet) ? 'ok' : 'unknown');
    return {ok: true, address: address ?? wallet, chainId: chain, chainIdHex: CHAIN_HEX[chain],
      supportedChains: BRIDGE_CHAINS.map(Number), autonomous, allowMainnetAutonomous, dryRun,
      transactionChains: SUPPORTED_CHAINS.map(Number),
      mainnetChains: MAINNET_CHAINS.map(Number),
      activeChainIsMainnet: isMainnetChain(chain),
      board,
      ...(extra.boardError ? {boardError: extra.boardError} : {}),
      chains: BRIDGE_CHAINS.map(c => ({chainId: Number(c), chainIdHex: CHAIN_HEX[c], name: NETWORKS[c].name,
        isMainnet: isMainnetChain(c), supportsTransactions: chainSupportsTransactions(c),
        nativeCurrency: NETWORKS[c].nativeCurrency?.symbol ?? 'ETH', explorer: NETWORKS[c].explorer ?? null})),
      mode: dryRun ? 'dry-run' : autonomous ? 'autonomous' : 'physical'};
  }

  async function proxy(method, params, id) {
    let upstream;
    try { upstream = await proxyRpc(chain, {jsonrpc: '2.0', id: id ?? 1, method, params}); }
    catch (e) { return {error: rpcError(RPC_ERRORS.INTERNAL, 'Upstream RPC error for ' + method + ': ' + (e?.message ?? e))}; }
    if (upstream && typeof upstream === 'object' && upstream.error) return {error: upstream.error};
    if (upstream && typeof upstream === 'object' && 'result' in upstream) return {result: upstream.result};
    return {error: rpcError(RPC_ERRORS.INTERNAL, 'Malformed upstream RPC response for ' + method)};
  }

  async function sendTransaction(params, id, reject) {
    const tx = Array.isArray(params) ? params[0] : undefined;
    if (!tx || typeof tx !== 'object' || Array.isArray(tx)) return reject(rpcError(RPC_ERRORS.INVALID_PARAMS, 'eth_sendTransaction requires a transaction object as params[0]'));
    let w;
    try { w = await resolveWallet(); }
    catch (e) { return reject(rpcError(RPC_ERRORS.INTERNAL, 'Could not read the wallet address from the T-Display: ' + e.message)); }
    const chainId = chain;
    if (!chainSupportsTransactions(chainId)) {
      const e = new UnsupportedTransactionError('On-chain transactions are not enabled on ' + (NETWORKS[chainId]?.name ?? chainId) + ' (' + chainId + '); this chain only supports connection, read-only RPC, personal_sign and eth_signTypedData_v4', 'UNSUPPORTED_CHAIN');
      log('[bridge] request #' + id + ' eth_sendTransaction rejected: to=' + (tx.to ?? '') + ' code=' + e.code + ' message=' + e.message);
      return reject(rpcError(RPC_ERRORS.USER_REJECTED, 'Transaction rejected by agent wallet policy: ' + e.message, {reason: e.code}));
    }
    let blockTime = null;
    try { blockTime = await getBlockTime(chainId); }
    catch (e) { log('[bridge] latest block timestamp unavailable (' + e.message + '); deadlines will not be pre-checked here'); }
    let position;
    const posId = (chainId === '11155111' || chainId === '4663') ? positionLookupId(tx) : null;
    if (posId !== null) {
      try { position = await lookupPosition(chainId, posId); }
      catch (e) { return reject(rpcError(RPC_ERRORS.INTERNAL, 'Could not read Uniswap position #' + posId + ': ' + e.message)); }
    }
    const logRejection = e => {
      const data = typeof tx.data === 'string' ? tx.data : (typeof tx.input === 'string' ? tx.input : '0x');
      const selector = data.length >= 10 ? data.slice(0, 10).toLowerCase() : (data || '0x');
      log('[bridge] request #' + id + ' eth_sendTransaction rejected: to=' + (tx.to ?? '') + ' selector=' + selector + ' value=' + (tx.value ?? '0x0') + ' code=' + (e?.code ?? e?.name ?? 'ERROR') + ' message=' + (e?.message ?? e) + ' data=' + (typeof data === 'string' ? data.slice(0, 4096) : ''));
    };
    // Aave MAX: substitute the bounded on-chain balance/debt for MaxUint256 before decoding.
    let resolvedMaxAmount;
    // Unlimited ERC-20 approve: cap MaxUint256 to the wallet's current token balance (never unlimited).
    const approveMax = erc20UnlimitedApproveRequest(tx, chainId);
    if (approveMax) {
      try {
        let balance;
        try { balance = BigInt(await resolveApproveBalance({token: approveMax.token, spender: approveMax.spender, wallet: w, chainId})); }
        catch (e) {
          if (e instanceof UnsupportedTransactionError) throw e;
          logRejection(e);
          return reject(rpcError(RPC_ERRORS.INTERNAL, 'Could not read the ' + approveMax.symbol + ' balance to cap the unlimited approval: ' + (e?.message ?? e)));
        }
        if (balance === 0n) throw new UnsupportedTransactionError('No token balance available to approve', 'ZERO_BALANCE');
        if (balance > UINT64) throw new UnsupportedTransactionError(approveMax.symbol + ' balance ' + balance + ' exceeds the uint64 range supported by the signer plan', 'AMOUNT_OUT_OF_RANGE');
        resolvedMaxAmount = balance;
      } catch (e) {
        logRejection(e);
        if (e instanceof UnsupportedTransactionError) return reject(rpcError(RPC_ERRORS.USER_REJECTED, 'Transaction rejected by agent wallet policy: ' + e.message, {reason: e.code}));
        return reject(rpcError(RPC_ERRORS.INTERNAL, 'Could not cap the unlimited approval: ' + (e?.message ?? e)));
      }
    }
    const maxReq = aaveMaxAmountRequest(tx, chainId);
    if (maxReq) {
      try {
        let balances;
        try { balances = await resolveAaveMax({...maxReq, wallet: w, chainId}); }
        catch (e) {
          if (e instanceof UnsupportedTransactionError) throw e;
          logRejection(e);
          return reject(rpcError(RPC_ERRORS.INTERNAL, 'Could not read the Aave position to resolve MAX: ' + (e?.message ?? e)));
        }
        if (maxReq.op === 'aave_withdraw') {
          const supplied = BigInt(balances.aTokenBalance);
          if (supplied === 0n) throw new UnsupportedTransactionError('No supplied balance available to withdraw', 'NOTHING_TO_WITHDRAW');
          if (supplied > UINT64) throw new UnsupportedTransactionError('Supplied balance ' + supplied + ' exceeds the uint64 range supported by the signer plan', 'AMOUNT_OUT_OF_RANGE');
          resolvedMaxAmount = supplied;
        } else {
          const debt = BigInt(balances.variableDebt), balance = BigInt(balances.walletBalance);
          if (debt === 0n) throw new UnsupportedTransactionError('No variable debt to repay', 'NOTHING_TO_REPAY');
          const target = debt + (debt / 1000n) + 1n; // 0.1% interest buffer so the full debt is cleared
          const amount = target > balance ? balance : target;
          if (amount === 0n) throw new UnsupportedTransactionError('No token balance available to repay the variable debt', 'NOTHING_TO_REPAY');
          if (amount > UINT64) throw new UnsupportedTransactionError('Repay amount ' + amount + ' exceeds the uint64 range supported by the signer plan', 'AMOUNT_OUT_OF_RANGE');
          resolvedMaxAmount = amount;
        }
      } catch (e) {
        logRejection(e);
        if (e instanceof UnsupportedTransactionError) return reject(rpcError(RPC_ERRORS.USER_REJECTED, 'Transaction rejected by agent wallet policy: ' + e.message, {reason: e.code}));
        return reject(rpcError(RPC_ERRORS.INTERNAL, 'Could not resolve Aave MAX amount: ' + (e?.message ?? e)));
      }
    }
    let decodedResult;
    try {
      decodedResult = decodeTransaction(tx, chainId, {wallet: w, blockTime: blockTime ?? undefined, clampDeadlines, position, ...(resolvedMaxAmount !== undefined ? {resolvedMaxAmount} : {})});
    } catch (e) {
      logRejection(e);
      if (e instanceof UnsupportedTransactionError) return reject(rpcError(RPC_ERRORS.USER_REJECTED, 'Transaction rejected by agent wallet policy: ' + e.message, {reason: e.code}));
      return reject(rpcError(RPC_ERRORS.INVALID_PARAMS, 'Invalid transaction: ' + e.message));
    }
    const {plan, notes, decoded} = decodedResult;
    if (resolvedMaxAmount !== undefined && approveMax) {
      log('[bridge] capped unlimited approve (' + approveMax.symbol + ') -> ' + plan.amount);
    } else if (resolvedMaxAmount !== undefined) {
      notes.push('Aave ' + (maxReq.op === 'aave_withdraw' ? 'withdraw' : 'repay') + ' MAX (MaxUint256) resolved on-chain to bounded amount ' + plan.amount);
      log('[bridge] resolved Aave ' + (maxReq.op === 'aave_withdraw' ? 'withdraw' : 'repay') + ' MAX -> ' + plan.amount);
    }
    // Only ops covered by firmware autonomous sessions are requested autonomously; the others
    // fall back to the physical T-Display button prompt instead of being rejected with autonomy_rejected.
    // Mainnet autonomous signing requires BOTH --allow-mainnet-autonomous AND an explicitly armed mainnet session on the T-Display.
    const mainnetBlocked = autonomous && isMainnetChain(chainId) && isAutonomousEligible(plan) && !allowMainnetAutonomous;
    const forcePhysical = decoded?.forcePhysical === true; // e.g. Aave Pool multicall bundles
    const planAutonomous = autonomous && !forcePhysical && isAutonomousEligible(plan) && (!isMainnetChain(chainId) || allowMainnetAutonomous);
    if (planAutonomous) plan.autonomous = true;
    else if (mainnetBlocked && !dryRun) log('[bridge] request #' + id + ' MAINNET op ' + plan.op + ' forced to PHYSICAL confirmation (pass --allow-mainnet-autonomous to opt in)');
    else if (forcePhysical && autonomous && !dryRun) log('[bridge] request #' + id + ' Aave Pool multicall (' + (decoded?.summary ?? plan.op) + ') forced to PHYSICAL confirmation');
    else if (autonomous && !dryRun) log('[bridge] request #' + id + ' op ' + plan.op + (plan.op === 'approve' ? ' (spender fee ' + plan.fee + ')' : '') + ' requires PHYSICAL confirmation (not eligible for autonomous signing)');
    log('[bridge] request #' + id + ' signing mode: ' + (dryRun ? 'DRY-RUN (no device, no broadcast)' : planAutonomous ? 'AUTONOMOUS requested (plan.autonomous=true; device enforces its armed session policy)' : 'PHYSICAL confirmation (review on T-Display and hold the lower button to confirm)'));
    log('[bridge] request #' + id + ' decoded as plan ' + json(plan));
    for (const note of notes) log('[bridge]   note: ' + note);

    if (chainId === '4663' && plan.op === 'uni_swap' && !options.skipRobinhoodPreflight) {
      try {
        const rhRpcUrl = process.env.ROBINHOOD_RPC_URL || NETWORKS['4663'].defaultRpc || ROBINHOOD_RPC_DEFAULT;
        const rhCheck = await robinhoodValidate({
          wallet: w, tokenIn: plan.token, tokenOut: plan.token_out, fee: plan.fee,
          amountIn: BigInt(plan.amount), amountOutMinimum: BigInt(plan.min_amount),
          deadline: BigInt(plan.deadline), txData: tx.data ?? tx.input, rpcUrl: rhRpcUrl,
          blockTime: blockTime !== null ? Number(blockTime) : undefined
        });
        notes.push('Robinhood preflight OK: slippage ' + Number(rhCheck.slippageBps ?? 0).toFixed(1) + ' bps, oracle dev ' + Number(rhCheck.oracleDeviationBps ?? 0).toFixed(1) + ' bps, eth_call simulated');
      } catch (e) {
        return reject(rpcError(RPC_ERRORS.USER_REJECTED, 'Robinhood preflight rejected: ' + (e?.message ?? e), {plan, code: e?.code}));
      }
    }
    if (dryRun) {
      if (blockTime !== null) {
        try { buildRequest(plan, w, {nonce: '0', gas_limit: '100000', max_fee_per_gas: '2', max_priority_fee_per_gas: '1', block_time: String(blockTime)}); }
        catch (e) { return reject(rpcError(RPC_ERRORS.USER_REJECTED, 'Dry-run: plan rejected by signer policy: ' + e.message, {plan})); }
      }
      log('[bridge] DRY-RUN: not signing on the T-Display and not broadcasting.');
      return reject(rpcError(RPC_ERRORS.USER_REJECTED, 'Dry-run: transaction decoded and validated but not signed or broadcast', {dry_run: true, plan, notes}));
    }
    let result;
    try { result = await signAndBroadcast(plan, {autonomous: planAutonomous, chainId, wallet: w, log}); }
    catch (e) {
      const msg = String(e?.message ?? e);
      const code = /reject|denied|autonomy_rejected|cancel/i.test(msg) ? RPC_ERRORS.USER_REJECTED : RPC_ERRORS.INTERNAL;
      return reject(rpcError(code, 'Signing/broadcast failed: ' + msg, {plan}));
    }
    const hash = typeof result === 'string' ? result : result?.hash;
    if (!/^0x[0-9a-fA-F]{64}$/.test(hash ?? '')) return reject(rpcError(RPC_ERRORS.INTERNAL, 'Signer pipeline returned no transaction hash'));
    stats.signed++;
    log('[bridge] request #' + id + ' completed: ' + hash);
    return {result: hash};
  }

  async function handlePersonalSign(params, id, reject) {
    if (!Array.isArray(params) || params.length < 2) {
      return reject(rpcError(RPC_ERRORS.INVALID_PARAMS, 'personal_sign requires [message, address]'));
    }
    let w;
    try { w = await resolveWallet(); }
    catch (e) { return reject(rpcError(RPC_ERRORS.INTERNAL, 'Could not read the wallet address from the T-Display: ' + e.message)); }
    let msgParam = params[0];
    let addrParam = params[1];
    // Tolerate reversed [address, message] ordering used by some legacy dApps.
    const isHexAddr = v => typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v);
    if (!isHexAddr(addrParam) && isHexAddr(msgParam) && lower(msgParam) === lower(w)) {
      log('[bridge] request #' + id + ' note: swapped legacy [address, message] personal_sign params');
      msgParam = params[1];
      addrParam = params[0];
    }
    if (!isHexAddr(addrParam)) return reject(rpcError(RPC_ERRORS.INVALID_PARAMS, 'personal_sign address must be a 20-byte hex address'));
    if (lower(addrParam) !== lower(w)) return reject(rpcError(RPC_ERRORS.USER_REJECTED, 'personal_sign address ' + addrParam + ' does not match agent wallet ' + w));
    let prep;
    try { prep = preparePersonalSignRequest(msgParam); }
    catch (e) { return reject(rpcError(RPC_ERRORS.INVALID_PARAMS, 'Invalid personal_sign message: ' + e.message)); }
    log('[bridge] request #' + id + ' personal_sign: PHYSICAL confirmation required (autonomous signing disabled for message signing), ' + prep.bytes.length + ' bytes' + (prep.siwe ? ' [SIWE]' : '') + ', digest ' + prep.digest);
    if (dryRun) {
      return reject(rpcError(RPC_ERRORS.USER_REJECTED, 'Dry-run: personal_sign validated but not signed', {
        dry_run: true, method: 'personal_sign', digest: prep.digest, length: prep.bytes.length, siwe: prep.siwe
      }));
    }
    let result;
    try { result = await signPersonalMessageFn(prep.bytes, w, {log, prep}); }
    catch (e) {
      const msg = String(e?.message ?? e);
      const code = /reject|denied|autonomy_rejected|cancel/i.test(msg) ? RPC_ERRORS.USER_REJECTED : RPC_ERRORS.INTERNAL;
      return reject(rpcError(code, 'personal_sign failed: ' + msg));
    }
    const sig = typeof result === 'string' ? result : result?.signature;
    if (typeof sig !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(sig)) {
      return reject(rpcError(RPC_ERRORS.INTERNAL, 'Signer returned invalid personal_sign signature'));
    }
    try {
      if (getAddress(verifyMessage(prep.bytes, sig)) !== w) {
        return reject(rpcError(RPC_ERRORS.INTERNAL, 'personal_sign signature recovery mismatch'));
      }
    } catch {
      return reject(rpcError(RPC_ERRORS.INTERNAL, 'personal_sign signature recovery failed'));
    }
    stats.signed++;
    log('[bridge] request #' + id + ' personal_sign completed: ' + prep.digest);
    return {result: sig};
  }

  async function handleSignTypedDataV4(params, id, reject) {
    if (!Array.isArray(params) || params.length < 2) {
      return reject(rpcError(RPC_ERRORS.INVALID_PARAMS, 'eth_signTypedData_v4 requires [address, typedData]'));
    }
    let w;
    try { w = await resolveWallet(); }
    catch (e) { return reject(rpcError(RPC_ERRORS.INTERNAL, 'Could not read the wallet address from the T-Display: ' + e.message)); }
    const addrParam = params[0];
    if (typeof addrParam !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(addrParam)) {
      return reject(rpcError(RPC_ERRORS.INVALID_PARAMS, 'eth_signTypedData_v4 address must be a 20-byte hex address'));
    }
    if (lower(addrParam) !== lower(w)) {
      return reject(rpcError(RPC_ERRORS.USER_REJECTED, 'eth_signTypedData_v4 address ' + addrParam + ' does not match agent wallet ' + w));
    }
    let prep;
    try { prep = prepareTypedDataRequest(params[1]); }
    catch (e) { return reject(rpcError(RPC_ERRORS.INVALID_PARAMS, 'Invalid EIP-712 typed data: ' + e.message)); }
    log('[bridge] request #' + id + ' eth_signTypedData_v4: PHYSICAL confirmation required (autonomous signing disabled for EIP-712), type=' + prep.primaryType + (prep.payload.domain_name ? ' domain=' + prep.payload.domain_name : '') + (prep.payload.verifying_contract ? ' contract=' + prep.payload.verifying_contract : '') + ' domain_verified=' + prep.domainVerified + ' digest=' + prep.digest);
    if (dryRun) {
      return reject(rpcError(RPC_ERRORS.USER_REJECTED, 'Dry-run: eth_signTypedData_v4 validated but not signed', {
        dry_run: true, method: 'eth_signTypedData_v4', primary_type: prep.primaryType,
        domain_name: prep.payload.domain_name, chain_id: prep.payload.chain_id,
        verifying_contract: prep.payload.verifying_contract, domain_verified: prep.domainVerified,
        domain_separator: prep.domainSeparator, struct_hash: prep.structHash, digest: prep.digest
      }));
    }
    let result;
    try { result = await signTypedDataFn(params[1], w, {log, prep}); }
    catch (e) {
      const msg = String(e?.message ?? e);
      const code = /reject|denied|autonomy_rejected|cancel|domain_mismatch/i.test(msg) ? RPC_ERRORS.USER_REJECTED : RPC_ERRORS.INTERNAL;
      return reject(rpcError(code, 'eth_signTypedData_v4 failed: ' + msg));
    }
    const sig = typeof result === 'string' ? result : result?.signature;
    if (typeof sig !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(sig)) {
      return reject(rpcError(RPC_ERRORS.INTERNAL, 'Signer returned invalid EIP-712 signature'));
    }
    try {
      if (getAddress(verifyTypedData(prep.domain, prep.types, prep.message, sig)) !== w) {
        return reject(rpcError(RPC_ERRORS.INTERNAL, 'EIP-712 signature recovery mismatch'));
      }
    } catch {
      return reject(rpcError(RPC_ERRORS.INTERNAL, 'EIP-712 signature recovery failed'));
    }
    stats.signed++;
    log('[bridge] request #' + id + ' eth_signTypedData_v4 completed: ' + prep.digest);
    return {result: sig};
  }

  function switchChain(params, reject) {
    const p = Array.isArray(params) ? params[0] : undefined;
    if (!p || typeof p !== 'object' || p.chainId === undefined) return reject(rpcError(RPC_ERRORS.INVALID_PARAMS, 'wallet_switchEthereumChain requires { chainId }'));
    const target = chainFromParam(p.chainId);
    if (!target || !BRIDGE_CHAINS.includes(target)) return reject(rpcError(RPC_ERRORS.CHAIN_NOT_ADDED, 'Unrecognized chain ID ' + String(p.chainId) + '. The ESP32 agent wallet only supports ' + BRIDGE_CHAINS.map(c => NETWORKS[c].name + ' (' + CHAIN_HEX[c] + ')').join(', ') + '.'));
    if (target !== chain) { chain = target; log('[bridge] active chain switched to ' + chain + ' (' + NETWORKS[chain].name + ')'); emit('chainChanged', CHAIN_HEX[chain]); }
    return {result: null};
  }

  /** Handle one JSON-RPC 2.0 request object; resolves to a response object. */
  async function handleRpc(req) {
    const id = req && typeof req === 'object' && !Array.isArray(req) && req.id !== undefined ? req.id : null;
    const reply = body => ({jsonrpc: '2.0', id, ...body});
    const reject = error => { stats.rejected++; log('[bridge] ' + (req?.method ?? '?') + ' rejected: ' + error.message); return reply({error}); };
    if (!req || typeof req !== 'object' || Array.isArray(req) || typeof req.method !== 'string') return reject(rpcError(RPC_ERRORS.INVALID_REQUEST, 'Invalid JSON-RPC request'));
    if (req.params !== undefined && !Array.isArray(req.params) && (typeof req.params !== 'object' || req.params === null)) return reject(rpcError(RPC_ERRORS.INVALID_REQUEST, 'params must be an array or object'));
    const method = req.method;
    const params = Array.isArray(req.params) ? req.params : [];
    stats.requests++;
    try {
      switch (method) {
        case 'eth_requestAccounts':
        case 'eth_accounts': {
          try { return reply({result: [await resolveWallet()]}); }
          catch (e) { return reject(rpcError(RPC_ERRORS.INTERNAL, 'Could not read the wallet address from the T-Display: ' + e.message)); }
        }
        case 'eth_chainId': return reply({result: CHAIN_HEX[chain]});
        case 'net_version': return reply({result: chain});
        case 'wallet_switchEthereumChain': return reply(switchChain(params, reject));
        case 'wallet_addEthereumChain': {
          const p = params[0];
          if (!p || typeof p !== 'object' || p.chainId === undefined) return reject(rpcError(RPC_ERRORS.INVALID_PARAMS, 'wallet_addEthereumChain requires { chainId }'));
          const target = chainFromParam(p.chainId);
          if (!target || !BRIDGE_CHAINS.includes(target)) return reject(rpcError(RPC_ERRORS.CHAIN_NOT_ADDED, 'Chain ' + String(p.chainId) + ' is not supported by the ESP32 agent wallet'));
          return reply({result: null});
        }
        case 'wallet_getCapabilities': return reply({result: {}});
        case 'wallet_getPermissions':
        case 'wallet_requestPermissions': return reply({result: [{parentCapability: 'eth_accounts'}]});
        case 'eth_sendTransaction': return reply(await withSigningLock(() => sendTransaction(params, id, reject)));
        case 'personal_sign': return reply(await withSigningLock(() => handlePersonalSign(params, id, reject)));
        case 'eth_signTypedData_v4': return reply(await withSigningLock(() => handleSignTypedDataV4(params, id, reject)));
        default: break;
      }
      if (UNSUPPORTED_SIGNING_METHODS.includes(method) || method.startsWith('eth_signTypedData')) {
        return reject(rpcError(RPC_ERRORS.UNSUPPORTED_METHOD, method + ' is not supported by the ESP32 agent wallet. Use eth_sendTransaction, personal_sign, or eth_signTypedData_v4.'));
      }
      if (READ_ONLY_METHODS.includes(method)) return reply(await proxy(method, params, id));
      return reject(rpcError(RPC_ERRORS.UNSUPPORTED_METHOD, 'Unsupported method: ' + method));
    } catch (e) {
      return reject(rpcError(RPC_ERRORS.INTERNAL, 'Bridge error: ' + (e?.message ?? e)));
    }
  }

  return {handleRpc, resolveWallet, health, onEvent, stats, autonomous, allowMainnetAutonomous, dryRun,
    getRobinhoodStatus: async (addr) => {
      const target = addr || await resolveWallet();
      const rhRpcUrl = process.env.ROBINHOOD_RPC_URL || NETWORKS['4663'].defaultRpc || ROBINHOOD_RPC_DEFAULT;
      return robinhoodStatusFn(target, {rpcUrl: rhRpcUrl});
    },
    buildRobinhoodSwap: async (params) => {
      const target = params?.wallet || await resolveWallet();
      const rhRpcUrl = process.env.ROBINHOOD_RPC_URL || NETWORKS['4663'].defaultRpc || ROBINHOOD_RPC_DEFAULT;
      return robinhoodBuildSwapFn({...params, wallet: target, rpcUrl: params?.rpcUrl || rhRpcUrl});
    },
    get chainId() { return chain; }, get wallet() { return wallet; }};
}

function sendJson(res, status, body, origin) {
  const headers = {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff'};
  if (origin) { headers['access-control-allow-origin'] = origin; headers['vary'] = 'Origin'; }
  res.writeHead(status, headers);
  res.end(body === undefined ? '' : JSON.stringify(body));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0; let tooBig = false;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { tooBig = true; return; }
      chunks.push(c);
    });
    req.on('end', () => tooBig ? reject(Object.assign(new Error('Request body too large'), {status: 413})) : resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** HTTP wrapper around createLocalBridge. Default bind is 127.0.0.1; non-loopback requires a bearer token. */
export function createHttpServer(bridge, options = {}) {
  const log = options.log ?? ((...a) => console.error(...a));
  const limit = options.maxBodyBytes ?? MAX_BODY_BYTES;
  const bindHost = options.bindHost ?? '127.0.0.1';
  const remoteBind = !isLoopbackHost(bindHost);
  const allowHosts = options.allowHosts ?? [];
  // Autonomous sessions are private to one provisioned agent per process.
  const agentToken = options.agentToken;
  const bridgeToken = options.bridgeToken;
  if (bridge.autonomous && !/^[a-f0-9]{64}$/.test(agentToken ?? ''))
    throw Error('Autonomous bridge requires a separate 32-byte agent token');
  if (remoteBind && !/^[a-f0-9]{64}$/.test(bridgeToken ?? '') && !(bridge.autonomous && /^[a-f0-9]{64}$/.test(agentToken ?? '')))
    throw Error('Non-loopback bind requires PIXRO_BRIDGE_TOKEN (32-byte hex)');
  // Bearer required for: autonomous (agent token), or non-loopback (bridge token; agent token when autonomous).
  const requiredToken = bridge.autonomous ? agentToken : (remoteBind ? bridgeToken : null);
  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const path = (req.url ?? '/').split('?')[0];
    const isLiveness = req.method === 'GET' && (path === '/health' || path === '/');
    if (!isAllowedHost(req.headers.host, {bindHost, allowHosts})) return sendJson(res, 403, {error: 'Forbidden host'});
    if (!isAllowedOrigin(origin)) { log('[bridge] refused Origin ' + String(origin).slice(0, 120) + ' for ' + req.method + ' ' + path); return sendJson(res, 403, {error: 'Forbidden origin'}); }
    const authed = requiredToken ? bearerMatches(req.headers.authorization, requiredToken) : true;
    if (requiredToken && !isLiveness) {
      // Autonomous mode rejects browser Origins even with a valid token.
      if (bridge.autonomous && origin) return sendJson(res, 401, {error: 'Authenticated native agent required'});
      if (!authed) return sendJson(res, 401, {error: remoteBind && !bridge.autonomous ? 'Bearer token required' : 'Authenticated native agent required'});
    }
    // Remote bind: full /health details require auth; unauthenticated /health is liveness only.
    if (isLiveness && remoteBind && !authed) {
      return sendJson(res, 200, {ok: true});
    }
    const corsOrigin = origin ? origin : null;
    if (req.method === 'OPTIONS') {
      const headers = {'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type, authorization', 'access-control-max-age': '600'};
      if (corsOrigin) { headers['access-control-allow-origin'] = corsOrigin; headers['vary'] = 'Origin'; }
      if (req.headers['access-control-request-private-network'] === 'true') headers['access-control-allow-private-network'] = 'true';
      res.writeHead(204, headers); return res.end();
    }
    if (req.method === 'GET' && (path === '/health' || path === '/')) {
      let address = bridge.wallet;
      let board = 'ok';
      let boardError;
      try { address = await bridge.resolveWallet(); }
      catch (e) {
        board = 'unavailable';
        boardError = String(e?.message ?? e);
      }
      return sendJson(res, 200, bridge.health(address, {board, boardError}), corsOrigin);
    }
    if (req.method === 'GET' && path === '/robinhood/status') {
      try {
        const u = new URL(req.url ?? '/robinhood/status', 'http://127.0.0.1');
        const qAddr = u.searchParams.get('address') || undefined;
        return sendJson(res, 200, await bridge.getRobinhoodStatus(qAddr), corsOrigin);
      } catch (e) {
        return sendJson(res, 500, {error: String(e?.message ?? e)}, corsOrigin);
      }
    }
    if (req.method === 'POST' && path === '/robinhood/build-swap') {
      let bodyText;
      try { bodyText = await readBody(req, limit); }
      catch (e) { return sendJson(res, e.status ?? 400, {error: e.message}, corsOrigin); }
      let params;
      try { params = JSON.parse(bodyText); }
      catch { return sendJson(res, 400, {error: 'Invalid JSON body'}, corsOrigin); }
      try { return sendJson(res, 200, await bridge.buildRobinhoodSwap(params), corsOrigin); }
      catch (e) { return sendJson(res, 400, {error: String(e?.message ?? e), code: e?.code}, corsOrigin); }
    }
    if (path !== '/rpc') return sendJson(res, 404, {error: 'Not found'}, corsOrigin);
    if (req.method !== 'POST') return sendJson(res, 405, {error: 'Use POST /rpc'}, corsOrigin);
    let text;
    try { text = await readBody(req, limit); }
    catch (e) { return sendJson(res, e.status ?? 400, {error: e.message}, corsOrigin); }
    let payload;
    try { payload = JSON.parse(text); }
    catch { return sendJson(res, 200, {jsonrpc: '2.0', id: null, error: rpcError(RPC_ERRORS.PARSE, 'Parse error')}, corsOrigin); }
    if (Array.isArray(payload)) {
      if (!payload.length) return sendJson(res, 200, {jsonrpc: '2.0', id: null, error: rpcError(RPC_ERRORS.INVALID_REQUEST, 'Empty batch')}, corsOrigin);
      const out = [];
      for (const item of payload) out.push(await bridge.handleRpc(item));
      return sendJson(res, 200, out, corsOrigin);
    }
    return sendJson(res, 200, await bridge.handleRpc(payload), corsOrigin);
  });
  server.headersTimeout = 15000;
  server.requestTimeout = 300000; // physical T-Display button confirmation can take a while
  return server;
}

export function listen(server, port = DEFAULT_HTTP_PORT, host = '127.0.0.1') {
  const bindHost = host ?? '127.0.0.1';
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({host: bindHost, port, exclusive: true}, () => { server.off('error', reject); resolve(server.address()); });
  });
}

export const HELP = [
  'Local EIP-1193 HTTP bridge for Pixro on LilyGO T-Display',
  '',
  'Usage:',
  '  node gateway/local-bridge.mjs --port COM5 [--http-port 8788] [--chain 11155111|84532|97|8453|42161|56|137|4663] [--autonomous] [--dry-run] [options]',
  '',
  'Options:',
  '  --port <COMx>        Serial port of the T-Display (sets WALLET_SERIAL_PORT)',
  '  --serial-url <url>   TCP serial relay URL (sets PIXRO_SERIAL_URL, e.g. tcp://100.x.x.x:28788)',
  '  --http-port <port>   HTTP port (alias --port-http; default 8788)',
  '  --bind <addr>        HTTP bind address (default 127.0.0.1; use 0.0.0.0 in Docker; non-loopback requires PIXRO_BRIDGE_TOKEN)',
  '  --address <0x...>    Wallet address (skips the serial status query at startup)',
  '  --allow-offline      Stay up if the board/relay is unreachable; /health reports board unavailable',
  '  --chain <id>         Initial active chain: 11155111 (Ethereum Sepolia, default), 84532 (Base Sepolia), 97 (BNB Chain Testnet; signatures only),',
  '                       or mainnets 8453 (Base), 42161 (Arbitrum One), 56 (BNB Smart Chain), 137 (Polygon PoS), 4663 (Robinhood Chain, manual only)',
  '  --autonomous         Native clients only. Requires PIXRO_AGENT_TOKEN and a device grant',
  '  --allow-mainnet-autonomous  Opt in to autonomous signing on mainnets (8453, 42161, 56, 137); device must also be explicitly armed for that mainnet',
  '  --dry-run            Decode + validate only; never sign on the device and never broadcast; replies with JSON-RPC 4001 containing the plan',
  '  --no-clamp-deadline  Reject deadlines > latest block + 600 s instead of clamping them',
  '  --rpc-eth <url>      Ethereum Sepolia RPC (sets ETH_SEPOLIA_RPC_URL)',
  '  --rpc-base <url>     Base Sepolia RPC (sets BASE_SEPOLIA_RPC_URL)',
  '  --rpc-bsc-testnet <url>  BNB Chain Testnet RPC (sets BSC_TESTNET_RPC_URL)',
  '  --rpc-base-mainnet <url> Base mainnet RPC (sets BASE_RPC_URL)',
  '  --rpc-arbitrum <url> Arbitrum One RPC (sets ARBITRUM_RPC_URL)',
  '  --rpc-bsc <url>      BNB Smart Chain RPC (sets BSC_RPC_URL)',
  '  --rpc-polygon <url>  Polygon PoS RPC (sets POLYGON_RPC_URL)',
  '  --rpc-robinhood <url> Robinhood Chain 4663 RPC (sets ROBINHOOD_RPC_URL)',
  '  --help               Show this help',
  '',
  'Endpoints:',
  '  GET  /health         Liveness { ok } when unauthenticated on a non-loopback bind; otherwise full status including board',
  '  POST /rpc            JSON-RPC 2.0: eth_requestAccounts, eth_accounts, eth_chainId, net_version,',
  '                       wallet_switchEthereumChain, wallet_addEthereumChain, eth_sendTransaction,',
  '                       read-only methods proxied to the active chain RPC.',
  '                       personal_sign requires device review. Typed data, raw signatures and eth_signTransaction are unsupported on Pixro.',
  '',
  'Supported transactions: native_transfer, approve, aave_supply/withdraw/borrow/repay, uni_swap,',
  'uni_mint/increase/decrease/collect (allowlisted contracts only).',
  'Serial access needs WALLET_SERIAL_PSK_HEX or WALLET_SERIAL_PSK_FILE (never printed).',
  'TCP relay access needs PIXRO_SERIAL_URL and PIXRO_RELAY_TOKEN (distinct from the serial PSK).'
].join('\n');

export function parseCliArgs(argv) {
  const {values} = parseArgs({args: argv, allowPositionals: false, strict: true, options: {
    port: {type: 'string'}, 'serial-url': {type: 'string'}, 'http-port': {type: 'string'}, 'port-http': {type: 'string'},
    bind: {type: 'string'}, address: {type: 'string'}, 'allow-offline': {type: 'boolean', default: false},
    chain: {type: 'string'},
    autonomous: {type: 'boolean', default: false}, 'allow-mainnet-autonomous': {type: 'boolean', default: false}, 'dry-run': {type: 'boolean', default: false},
    'no-clamp-deadline': {type: 'boolean', default: false}, 'rpc-eth': {type: 'string'}, 'rpc-base': {type: 'string'},
    'rpc-bsc-testnet': {type: 'string'}, 'rpc-base-mainnet': {type: 'string'}, 'rpc-arbitrum': {type: 'string'},
    'rpc-bsc': {type: 'string'}, 'rpc-polygon': {type: 'string'}, 'rpc-robinhood': {type: 'string'},
    help: {type: 'boolean', short: 'h', default: false}
  }});
  return values;
}

export async function runCli(argv = process.argv.slice(2), io = {}) {
  const out = io.out ?? (s => process.stdout.write(s + '\n'));
  const err = io.err ?? (s => process.stderr.write(s + '\n'));
  let args;
  try { args = parseCliArgs(argv); }
  catch (e) { err('Error: ' + e.message + '\n\n' + HELP); return 1; }
  if (args.help) { out(HELP); return 0; }
  if (args.port) process.env.WALLET_SERIAL_PORT = args.port;
  if (args['serial-url']) process.env.PIXRO_SERIAL_URL = args['serial-url'];
  if (args['rpc-eth']) process.env.ETH_SEPOLIA_RPC_URL = args['rpc-eth'];
  if (args['rpc-base']) process.env.BASE_SEPOLIA_RPC_URL = args['rpc-base'];
  if (args['rpc-bsc-testnet']) process.env.BSC_TESTNET_RPC_URL = args['rpc-bsc-testnet'];
  if (args['rpc-base-mainnet']) process.env.BASE_RPC_URL = args['rpc-base-mainnet'];
  if (args['rpc-arbitrum']) process.env.ARBITRUM_RPC_URL = args['rpc-arbitrum'];
  if (args['rpc-bsc']) process.env.BSC_RPC_URL = args['rpc-bsc'];
  if (args['rpc-polygon']) process.env.POLYGON_RPC_URL = args['rpc-polygon'];
  if (args['rpc-robinhood']) process.env.ROBINHOOD_RPC_URL = args['rpc-robinhood'];
  const httpPortRaw = args['http-port'] ?? args['port-http'] ?? process.env.PIXRO_HTTP_PORT ?? String(DEFAULT_HTTP_PORT);
  const httpPort = Number(httpPortRaw);
  if (!Number.isInteger(httpPort) || httpPort < 0 || httpPort > 65535) { err('Error: invalid --http-port ' + httpPortRaw); return 1; }
  const bindHost = args.bind ?? process.env.PIXRO_BIND ?? '127.0.0.1';
  const allowOffline = args['allow-offline'] === true || process.env.PIXRO_ALLOW_OFFLINE === '1' || process.env.PIXRO_ALLOW_OFFLINE === 'true';
  let chain;
  try { chain = normalizeChainId(args.chain ?? process.env.PIXRO_CHAIN ?? '11155111'); } catch { chain = null; }
  if (!chain || !BRIDGE_CHAINS.includes(chain)) { err('Error: --chain must be one of ' + BRIDGE_CHAINS.join(', ')); return 1; }
  if (args.address && !/^0x[0-9a-fA-F]{40}$/.test(args.address)) { err('Error: --address must be a 20-byte hex address'); return 1; }
  if (!args.address && !process.env.WALLET_SERIAL_PORT && !process.env.PIXRO_SERIAL_URL) {
    err('Error: --port COMx, --serial-url tcp://..., or --address 0x... is required');
    return 1;
  }

  // Load file-backed secrets into env for downstream modules without printing them.
  try {
    if (!process.env.WALLET_SERIAL_PSK_HEX && (process.env.WALLET_SERIAL_PORT || process.env.PIXRO_SERIAL_URL) && !args['dry-run']) {
      process.env.WALLET_SERIAL_PSK_HEX = await loadSerialPsk();
    }
  } catch (e) {
    if (!args.address || !allowOffline) { err('Error: ' + e.message); return 1; }
    err('[bridge] warning: serial PSK not loaded (' + e.message + '); board calls will fail until it is available');
  }
  if (process.env.PIXRO_SERIAL_URL && !process.env.PIXRO_RELAY_TOKEN) {
    try {
      const relayToken = await loadRelayToken();
      if (relayToken) process.env.PIXRO_RELAY_TOKEN = relayToken;
    } catch (e) { err('Error: ' + e.message); return 1; }
    if (!process.env.PIXRO_RELAY_TOKEN) { err('Error: PIXRO_RELAY_TOKEN is required with PIXRO_SERIAL_URL'); return 1; }
  }

  let agentToken = process.env.PIXRO_AGENT_TOKEN ?? process.env.BOTWALLET_AGENT_TOKEN;
  try {
    if (!agentToken) agentToken = await loadAgentToken();
  } catch (e) { err('Error: ' + e.message); return 1; }
  const pskLower = process.env.WALLET_SERIAL_PSK_HEX?.toLowerCase();
  if (args.autonomous && (!/^[a-f0-9]{64}$/.test(agentToken ?? '') || agentToken === pskLower)) {
    err('Set PIXRO_AGENT_TOKEN to a separate random 32-byte lowercase hex token');
    return 1;
  }

  let bridgeToken = process.env.PIXRO_BRIDGE_TOKEN;
  try {
    if (!bridgeToken) bridgeToken = await loadBridgeToken();
  } catch (e) { err('Error: ' + e.message); return 1; }
  if (!isLoopbackHost(bindHost)) {
    const remoteToken = args.autonomous ? agentToken : bridgeToken;
    if (!/^[a-f0-9]{64}$/.test(remoteToken ?? '') || remoteToken === pskLower) {
      err(args.autonomous
        ? 'Non-loopback bind with --autonomous requires PIXRO_AGENT_TOKEN'
        : 'Non-loopback bind requires PIXRO_BRIDGE_TOKEN (32-byte lowercase hex, distinct from the serial PSK)');
      return 1;
    }
    if (!args.autonomous) bridgeToken = remoteToken;
  }

  const bridge = createLocalBridge({
    signerAddress: args.address, chainId: chain, autonomous: args.autonomous, allowMainnetAutonomous: args['allow-mainnet-autonomous'], dryRun: args['dry-run'],
    clampDeadlines: !args['no-clamp-deadline'], log: err
  });
  let address = args.address ? getAddress(args.address) : null;
  try { address = await bridge.resolveWallet(); }
  catch (e) {
    if (!allowOffline) { err('Error: could not read wallet address: ' + e.message); return 1; }
    err('[bridge] warning: board unavailable at startup: ' + e.message);
  }
  let server;
  try {
    server = createHttpServer(bridge, {log: err, agentToken, bridgeToken, bindHost});
  } catch (e) { err('Error: ' + e.message); return 1; }
  try { await listen(server, httpPort, bindHost); }
  catch (e) { err('Error: cannot listen on ' + bindHost + ':' + httpPort + ' - ' + e.message); return 1; }
  const bound = server.address();
  err('[bridge] Pixro bridge listening on http://' + bound.address + ':' + bound.port + ' (POST /rpc, GET /health)' + (isLoopbackHost(bindHost) ? '' : ' [bearer auth required]'));
  if (chain === '4663') {
    const rhRpc = process.env.ROBINHOOD_RPC_URL || NETWORKS['4663'].defaultRpc;
    try {
      const r = await fetch(rhRpc, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: []})});
      const j = await r.json();
      if (Number(BigInt(j.result)) !== 4663) { err('Error: Robinhood RPC returned wrong chainId ' + j.result + ' (expected 0x1237 / 4663)'); server.close(); return 1; }
      err('[bridge] verified Robinhood Chain RPC chainId = 4663 (0x1237)');
    } catch (e) {
      err('[bridge] warning: could not verify Robinhood Chain RPC chainId on startup: ' + e.message);
    }
  }
  err('[bridge] wallet ' + (address ?? '(unknown — board offline)') + ' | active chain ' + chain + ' (' + NETWORKS[chain].name + ') | mode: ' + (args['dry-run'] ? 'DRY-RUN' : args.autonomous ? 'autonomous requested' : 'physical T-Display button confirmation'));
  for (const c of SUPPORTED_CHAINS) { const env = NETWORKS[c].rpc; if (!process.env[env]) err('[bridge] warning: ' + env + ' is not set; RPC reads/signing on ' + NETWORKS[c].name + ' will fail'); }
  const stop = () => { err('[bridge] stopping'); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1000).unref(); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().then(code => { process.exitCode = code; })
    .catch(e => { process.stderr.write('Error: ' + e.message + '\n'); process.exitCode = 1; });
}
