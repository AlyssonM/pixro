// Hyperliquid mainnet client for the dedicated agent wallet (API wallet) and the T-Display master wallet.
//
// Signing (official hyperliquid-python-sdk hyperliquid/utils/signing.py and docs "Exchange endpoint"):
//   L1 actions (order, cancel, updateLeverage):
//     action_hash = keccak256(msgpack(action) + nonce_uint64_be + 0x00 [no vault] [+ 0x00 + expiresAfter_be])
//     phantom agent { source: "a" (mainnet) | "b" (testnet), connectionId: action_hash }
//     EIP-712 domain { name: "Exchange", version: "1", chainId: 1337, verifyingContract: 0x0000...0000 }
//     primaryType "Agent" { source: string, connectionId: bytes32 }
//   User-signed actions (approveAgent, usdClassTransfer), signed by the master wallet:
//     EIP-712 domain { name: "HyperliquidSignTransaction", version: "1", chainId: int(signatureChainId),
//                      verifyingContract: 0x0000...0000 }, signatureChainId "0xa4b1" (Arbitrum One)
//
// The agent private key is only read from HYPERLIQUID_AGENT_PRIVATE_KEY (set by tools/hyperliquid.ps1 after
// decrypting the DPAPI blob) and is never printed. The master wallet key never leaves the T-Display.

import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {Wallet, TypedDataEncoder, verifyTypedData, getAddress, keccak256, Signature} from 'ethers';

export const MAINNET = Object.freeze({baseUrl: 'https://api.hyperliquid.xyz', isMainnet: true});
function defaultAgentDir(env) {
  if (!env.LOCALAPPDATA) return null;
  const current = path.join(env.LOCALAPPDATA, 'Pixro');
  const legacy = path.join(env.LOCALAPPDATA, 'AgentWalletSigner');
  const hasProfile = dir => ['json', 'dpapi'].some(ext => existsSync(path.join(dir, 'hyperliquid-agent-mainnet.' + ext)));
  return !hasProfile(current) && hasProfile(legacy) ? legacy : current;
}

export const DEFAULT_USER = process.env.PIXRO_ADDRESS;
export const AGENT_NAME = 'PixroAgent';
export const SIGNATURE_CHAIN_ID = '0xa4b1';
export const BRIDGE_URL = 'http://127.0.0.1:8788';
export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
export const MIN_ORDER_NOTIONAL_USD = 10;
export const DEFAULT_MARKET_SLIPPAGE = 0.05; // SDK Exchange.DEFAULT_SLIPPAGE
export const DEFAULT_TPSL_SLIPPAGE = 0.10; // docs: market TP/SL orders have a 10% slippage tolerance

// ---------------------------------------------------------------- msgpack (canonical, insertion order)

export function encodeMsgpack(value) {
  const out = [];
  encodeInto(value, out);
  return Buffer.concat(out);
}

function encodeInto(v, out) {
  if (v === null || v === undefined) { out.push(Buffer.from([0xc0])); return; }
  if (v === true) { out.push(Buffer.from([0xc3])); return; }
  if (v === false) { out.push(Buffer.from([0xc2])); return; }
  if (typeof v === 'bigint') { encodeUint(v, out); return; }
  if (typeof v === 'number') {
    if (!Number.isSafeInteger(v)) throw new Error('msgpack: only safe integers are supported.');
    encodeUint(BigInt(v), out);
    return;
  }
  if (typeof v === 'string') { encodeStr(v, out); return; }
  if (Array.isArray(v)) {
    const n = v.length;
    if (n < 16) out.push(Buffer.from([0x90 | n]));
    else if (n < 0x10000) { const b = Buffer.alloc(3); b[0] = 0xdc; b.writeUInt16BE(n, 1); out.push(b); }
    else { const b = Buffer.alloc(5); b[0] = 0xdd; b.writeUInt32BE(n, 1); out.push(b); }
    for (const item of v) encodeInto(item, out);
    return;
  }
  if (typeof v === 'object') {
    const keys = Object.keys(v).filter(k => v[k] !== undefined);
    const n = keys.length;
    if (n < 16) out.push(Buffer.from([0x80 | n]));
    else if (n < 0x10000) { const b = Buffer.alloc(3); b[0] = 0xde; b.writeUInt16BE(n, 1); out.push(b); }
    else { const b = Buffer.alloc(5); b[0] = 0xdf; b.writeUInt32BE(n, 1); out.push(b); }
    for (const k of keys) { encodeStr(k, out); encodeInto(v[k], out); }
    return;
  }
  throw new Error('msgpack: unsupported type ' + typeof v);
}

function encodeUint(n, out) {
  if (n >= 0n) {
    if (n < 0x80n) { out.push(Buffer.from([Number(n)])); return; }
    if (n < 0x100n) { out.push(Buffer.from([0xcc, Number(n)])); return; }
    if (n < 0x10000n) { const b = Buffer.alloc(3); b[0] = 0xcd; b.writeUInt16BE(Number(n), 1); out.push(b); return; }
    if (n < 0x100000000n) { const b = Buffer.alloc(5); b[0] = 0xce; b.writeUInt32BE(Number(n), 1); out.push(b); return; }
    if (n < (1n << 64n)) { const b = Buffer.alloc(9); b[0] = 0xcf; b.writeBigUInt64BE(n, 1); out.push(b); return; }
    throw new Error('msgpack: integer outside uint64.');
  }
  if (n >= -32n) { out.push(Buffer.from([Number(n) & 0xff])); return; }
  if (n >= -128n) { const b = Buffer.alloc(2); b[0] = 0xd0; b.writeInt8(Number(n), 1); out.push(b); return; }
  if (n >= -32768n) { const b = Buffer.alloc(3); b[0] = 0xd1; b.writeInt16BE(Number(n), 1); out.push(b); return; }
  if (n >= -2147483648n) { const b = Buffer.alloc(5); b[0] = 0xd2; b.writeInt32BE(Number(n), 1); out.push(b); return; }
  if (n >= -(1n << 63n)) { const b = Buffer.alloc(9); b[0] = 0xd3; b.writeBigInt64BE(n, 1); out.push(b); return; }
  throw new Error('msgpack: integer outside int64.');
}

function encodeStr(s, out) {
  const data = Buffer.from(s, 'utf8');
  const n = data.length;
  if (n < 32) out.push(Buffer.from([0xa0 | n]));
  else if (n < 0x100) out.push(Buffer.from([0xd9, n]));
  else if (n < 0x10000) { const b = Buffer.alloc(3); b[0] = 0xda; b.writeUInt16BE(n, 1); out.push(b); }
  else { const b = Buffer.alloc(5); b[0] = 0xdb; b.writeUInt32BE(n, 1); out.push(b); }
  out.push(data);
}

// ---------------------------------------------------------------- L1 action hashing / signing

function uint64BE(n) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(BigInt(n));
  return b;
}

export function actionHash(action, nonce, vaultAddress = null, expiresAfter = null) {
  const parts = [encodeMsgpack(action), uint64BE(nonce)];
  if (vaultAddress === null || vaultAddress === undefined) parts.push(Buffer.from([0x00]));
  else parts.push(Buffer.from([0x01]), Buffer.from(vaultAddress.replace(/^0x/, ''), 'hex'));
  if (expiresAfter !== null && expiresAfter !== undefined) parts.push(Buffer.from([0x00]), uint64BE(expiresAfter));
  return keccak256(Buffer.concat(parts));
}

export const L1_DOMAIN = Object.freeze({name: 'Exchange', version: '1', chainId: 1337, verifyingContract: ZERO_ADDRESS});
export const L1_TYPES = Object.freeze({Agent: [{name: 'source', type: 'string'}, {name: 'connectionId', type: 'bytes32'}]});

export function l1TypedData(action, nonce, {isMainnet = true, vaultAddress = null, expiresAfter = null} = {}) {
  const hash = actionHash(action, nonce, vaultAddress, expiresAfter);
  return {
    domain: {...L1_DOMAIN},
    types: {Agent: L1_TYPES.Agent.map(f => ({...f}))},
    primaryType: 'Agent',
    message: {source: isMainnet ? 'a' : 'b', connectionId: hash},
  };
}

function splitSignature(sig) {
  const s = Signature.from(sig);
  return {r: s.r, s: s.s, v: s.v};
}

export async function signL1Action(privateKey, action, nonce, opts = {}) {
  const wallet = new Wallet(normalizeKey(privateKey));
  const td = l1TypedData(action, nonce, opts);
  const sig = await wallet.signTypedData(td.domain, td.types, td.message);
  return splitSignature(sig);
}

export function recoverL1Signer(action, nonce, signature, opts = {}) {
  const td = l1TypedData(action, nonce, opts);
  return verifyTypedData(td.domain, td.types, td.message, signature);
}

// ---------------------------------------------------------------- user-signed actions (master wallet)

export const APPROVE_AGENT_TYPES = Object.freeze([
  {name: 'hyperliquidChain', type: 'string'},
  {name: 'agentAddress', type: 'address'},
  {name: 'agentName', type: 'string'},
  {name: 'nonce', type: 'uint64'},
]);
export const USD_CLASS_TRANSFER_TYPES = Object.freeze([
  {name: 'hyperliquidChain', type: 'string'},
  {name: 'amount', type: 'string'},
  {name: 'toPerp', type: 'bool'},
  {name: 'nonce', type: 'uint64'},
]);

export function userSignedDomain(signatureChainId = SIGNATURE_CHAIN_ID) {
  return {
    name: 'HyperliquidSignTransaction',
    version: '1',
    chainId: Number(BigInt(signatureChainId)),
    verifyingContract: ZERO_ADDRESS,
  };
}

export function buildApproveAgentAction(agentAddress, nonce, {agentName = AGENT_NAME, isMainnet = true, signatureChainId = SIGNATURE_CHAIN_ID} = {}) {
  return {
    type: 'approveAgent',
    signatureChainId,
    hyperliquidChain: isMainnet ? 'Mainnet' : 'Testnet',
    agentAddress: getAddress(agentAddress),
    agentName,
    nonce,
  };
}

export function buildUsdClassTransferAction(amount, toPerp, nonce, {isMainnet = true, signatureChainId = SIGNATURE_CHAIN_ID} = {}) {
  return {
    type: 'usdClassTransfer',
    signatureChainId,
    hyperliquidChain: isMainnet ? 'Mainnet' : 'Testnet',
    amount: normalizeDecimalString(amount),
    toPerp: Boolean(toPerp),
    nonce,
  };
}

export function userSignedTypedData(action) {
  let primaryType;
  let fields;
  if (action.type === 'approveAgent') { primaryType = 'HyperliquidTransaction:ApproveAgent'; fields = APPROVE_AGENT_TYPES; }
  else if (action.type === 'usdClassTransfer') { primaryType = 'HyperliquidTransaction:UsdClassTransfer'; fields = USD_CLASS_TRANSFER_TYPES; }
  else throw new Error('Unsupported user-signed action: ' + action.type);
  const message = {};
  for (const f of fields) message[f.name] = action[f.name];
  return {
    domain: userSignedDomain(action.signatureChainId),
    types: {[primaryType]: fields.map(f => ({...f}))},
    primaryType,
    message,
  };
}

export async function signUserSignedAction(privateKey, action) {
  const wallet = new Wallet(normalizeKey(privateKey));
  const td = userSignedTypedData(action);
  return splitSignature(await wallet.signTypedData(td.domain, td.types, td.message));
}

export function recoverUserSignedSigner(action, signature) {
  const td = userSignedTypedData(action);
  return verifyTypedData(td.domain, td.types, td.message, signature);
}

export function signatureToObject(sig) {
  if (typeof sig === 'string') return splitSignature(sig);
  if (sig && typeof sig === 'object' && sig.r && sig.s && sig.v !== undefined) return {r: sig.r, s: sig.s, v: Number(sig.v)};
  throw new Error('Invalid signature format.');
}

function normalizeKey(key) {
  const k = String(key || '').trim();
  const hex = k.startsWith('0x') ? k.slice(2) : k;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) throw new Error('Missing or invalid agent key.');
  return '0x' + hex;
}

export function addressFromPrivateKey(privateKey) {
  return new Wallet(normalizeKey(privateKey)).address;
}

// ---------------------------------------------------------------- decimals / tick & lot size

const DECIMAL_RE = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;

export function normalizeDecimalString(value) {
  const s = String(value ?? '').trim();
  if (!DECIMAL_RE.test(s)) throw new Error('Invalid decimal value: ' + s);
  return s;
}

// Fixed-point decimal: {u: BigInt mantissa, s: scale}
export function parseDec(value) {
  const s = normalizeDecimalString(value);
  const [int, frac = ''] = s.split('.');
  return {u: BigInt(int + frac), s: frac.length};
}

function rescale(d, scale) {
  if (scale < d.s) throw new Error('Cannot reduce decimal precision.');
  return {u: d.u * 10n ** BigInt(scale - d.s), s: scale};
}

export function decToString(d) {
  let str = d.u.toString();
  if (d.s > 0) {
    str = str.padStart(d.s + 1, '0');
    str = str.slice(0, -d.s) + '.' + str.slice(-d.s);
    str = str.replace(/\.?0+$/, '');
  }
  return str === '' ? '0' : str;
}

function roundDiv(n, d) { // round half up, n >= 0
  return (n * 2n + d) / (d * 2n);
}

// Rounds to `scale` decimal places (half up) and returns a decimal.
function roundToScale(d, scale) {
  if (scale < 0) scale = 0;
  if (d.s <= scale) return rescale(d, scale);
  const factor = 10n ** BigInt(d.s - scale);
  return {u: roundDiv(d.u, factor), s: scale};
}

function digitsOf(u) {
  return u === 0n ? 1 : u.toString().length;
}

// Perp price rules: max 5 significant figures, max (6 - szDecimals) decimal places; integer prices always allowed.
export function roundPerpPrice(value, szDecimals) {
  const d = parseDec(value);
  if (d.u === 0n) throw new Error('Price must be greater than zero.');
  const maxDecimals = Math.max(0, 6 - szDecimals);
  // integer?
  const intRounded = roundToScale(d, 0);
  if (d.s === 0 || (d.u % 10n ** BigInt(d.s)) === 0n) return decToString(roundToScale(d, 0));
  // significant figures: digits before decimal point
  const intPart = d.u / 10n ** BigInt(d.s);
  let allowedDecimals;
  if (intPart > 0n) allowedDecimals = Math.max(0, 5 - digitsOf(intPart));
  else {
    // leading zeros after the decimal point
    const frac = (d.u % 10n ** BigInt(d.s)).toString().padStart(d.s, '0');
    const leading = frac.length - frac.replace(/^0+/, '').length;
    allowedDecimals = leading + 5;
  }
  const scale = Math.min(maxDecimals, allowedDecimals);
  const rounded = roundToScale(d, scale);
  if (rounded.u === 0n) return decToString(intRounded.u > 0n ? intRounded : {u: 1n, s: scale});
  // rounding may have produced an integer with >5 significant figures? integers always allowed.
  return decToString(rounded);
}

export function roundSize(value, szDecimals) {
  const d = parseDec(value);
  return decToString(roundToScale(d, szDecimals));
}

export function decMul(a, b) {
  const x = typeof a === 'object' ? a : parseDec(a);
  const y = typeof b === 'object' ? b : parseDec(b);
  return {u: x.u * y.u, s: x.s + y.s};
}

export function decCmp(a, b) {
  const x = typeof a === 'object' ? a : parseDec(a);
  const y = typeof b === 'object' ? b : parseDec(b);
  const s = Math.max(x.s, y.s);
  const xu = rescale(x, s).u;
  const yu = rescale(y, s).u;
  return xu < yu ? -1 : xu > yu ? 1 : 0;
}

function decSub(a, b) {
  const s = Math.max(a.s, b.s);
  return {u: rescale(a, s).u - rescale(b, s).u, s};
}

function decDivNumber(a, b, precision = 12) {
  const s = Math.max(a.s, b.s);
  const au = rescale(a, s).u;
  const bu = rescale(b, s).u;
  if (bu === 0n) return null;
  const scaled = (au * 10n ** BigInt(precision)) / bu;
  return Number(scaled) / 10 ** precision;
}

// Multiplies a decimal string by a float factor (e.g. 1.05) using integer math.
function mulFactor(value, factor) {
  const d = parseDec(value);
  const f = parseDec(factor.toFixed(8));
  return decToString(decMul(d, f));
}

// ---------------------------------------------------------------- action builders

export function limitOrderWire({asset, isBuy, px, sz, reduceOnly = false, tif = 'Gtc'}) {
  return {a: asset, b: Boolean(isBuy), p: px, s: sz, r: Boolean(reduceOnly), t: {limit: {tif}}};
}

export function triggerOrderWire({asset, isBuy, px, sz, triggerPx, tpsl, isMarket = true, reduceOnly = true}) {
  if (tpsl !== 'tp' && tpsl !== 'sl') throw new Error('tpsl must be tp or sl.');
  return {a: asset, b: Boolean(isBuy), p: px, s: sz, r: Boolean(reduceOnly),
    t: {trigger: {isMarket: Boolean(isMarket), triggerPx, tpsl}}};
}

export function orderAction(orderWires, grouping = 'na') {
  if (!['na', 'normalTpsl', 'positionTpsl'].includes(grouping)) throw new Error('grouping is invalid.');
  return {type: 'order', orders: orderWires, grouping};
}

export function cancelAction(asset, oid) {
  const o = Number(oid);
  if (!Number.isSafeInteger(o) || o <= 0) throw new Error('oid is invalid.');
  return {type: 'cancel', cancels: [{a: asset, o}]};
}

// Standing rule: isolated margin only.
export function updateLeverageAction(asset, leverage, {isCross = false} = {}) {
  if (isCross !== false) throw new Error('Only ISOLATED margin is allowed (isCross must be false).');
  const lev = Number(leverage);
  if (!Number.isInteger(lev) || lev < 1) throw new Error('leverage must be an integer >= 1.');
  return {type: 'updateLeverage', asset, isCross: false, leverage: lev};
}

// ---------------------------------------------------------------- risk / reward

export function normalizeSide(side) {
  const s = String(side || '').toLowerCase();
  if (['buy', 'long', 'b'].includes(s)) return 'buy';
  if (['sell', 'short', 's', 'a'].includes(s)) return 'sell';
  throw new Error('side must be buy (long) or sell (short).');
}

// entry/sl/tp are decimal strings (already rounded to tick). Returns explicit R:R figures.
export function computeRiskReward({side, entry, sl, tp, size, leverage}) {
  const isBuy = normalizeSide(side) === 'buy';
  const e = parseDec(entry);
  const s = parseDec(sl);
  const t = parseDec(tp);
  if (isBuy) {
    if (decCmp(s, e) >= 0) throw new Error('Long: stop loss must be below entry.');
    if (decCmp(t, e) <= 0) throw new Error('Long: take profit must be above entry.');
  } else {
    if (decCmp(s, e) <= 0) throw new Error('Short: stop loss must be above entry.');
    if (decCmp(t, e) >= 0) throw new Error('Short: take profit must be below entry.');
  }
  const sz = parseDec(size);
  const riskPerUnit = isBuy ? decSub(e, s) : decSub(s, e);
  const rewardPerUnit = isBuy ? decSub(t, e) : decSub(e, t);
  const notional = decMul(e, sz);
  const riskUsd = decMul(riskPerUnit, sz);
  const rewardUsd = decMul(rewardPerUnit, sz);
  const lev = Number(leverage);
  const margin = lev > 0 ? {u: notional.u, s: notional.s} : null;
  const marginUsd = margin ? decDivNumber(margin, parseDec(String(lev)), 8) : null;
  const pct = (x) => { const v = decDivNumber(x, e, 10); return v === null ? null : Math.round(v * 100 * 1e6) / 1e6; };
  const rr = decDivNumber(rewardUsd, riskUsd, 10);
  const fmt = (d) => { const str = decToString(d); return str; };
  const roundUsd = (d) => { const r = roundToScale(d, 6); return decToString(r); };
  return {
    side: isBuy ? 'buy' : 'sell',
    direction: isBuy ? 'long' : 'short',
    entry: fmt(e),
    stopLoss: fmt(s),
    takeProfit: fmt(t),
    size: decToString(sz),
    leverage: lev,
    marginMode: 'ISOLATED',
    notionalUsd: roundUsd(notional),
    marginUsd: marginUsd === null ? null : String(Math.round(marginUsd * 1e6) / 1e6),
    riskUsd: roundUsd(riskUsd),
    riskPct: pct(riskPerUnit),
    rewardUsd: roundUsd(rewardUsd),
    rewardPct: pct(rewardPerUnit),
    riskRewardRatio: rr === null ? null : Math.round(rr * 1e4) / 1e4,
    riskReward: rr === null ? null : '1:' + (Math.round(rr * 100) / 100),
  };
}

// ---------------------------------------------------------------- HTTP client

export class HyperliquidClient {
  constructor({baseUrl = MAINNET.baseUrl, isMainnet = true, user = DEFAULT_USER, privateKey, agentAddress,
    fetchImpl = globalThis.fetch, timeoutMs = 20000, bridgeUrl = BRIDGE_URL} = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.isMainnet = isMainnet;
    this.user = getAddress(user);
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.bridgeUrl = bridgeUrl.replace(/\/+$/, '');
    this.privateKey = privateKey ? normalizeKey(privateKey) : null;
    this.agentAddress = this.privateKey ? addressFromPrivateKey(this.privateKey) : (agentAddress ? getAddress(agentAddress) : null);
    if (this.privateKey && agentAddress && getAddress(agentAddress) !== this.agentAddress) {
      throw new Error('Agent key does not match the saved address.');
    }
    this._meta = null;
    this._lastNonce = 0;
  }

  async #post(pathname, body, timeoutMs = this.timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetch(this.baseUrl + pathname, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', Accept: 'application/json'},
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const text = await res.text();
      let data;
      try { data = JSON.parse(text); } catch { data = {raw: text.slice(0, 500)}; }
      if (!res.ok) throw new Error('HTTP ' + res.status +  ' at ' + pathname + ': ' + text.slice(0, 300));
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  info(body) { return this.#post('/info', body); }

  async meta() {
    if (!this._meta) this._meta = await this.info({type: 'meta'});
    return this._meta;
  }

  async assetInfo(coin) {
    const meta = await this.meta();
    const want = String(coin || '').trim();
    if (!want) throw new Error('Specify the asset (--coin).');
    const idx = meta.universe.findIndex(a => a.name === want);
    const i = idx >= 0 ? idx : meta.universe.findIndex(a => a.name.toLowerCase() === want.toLowerCase());
    if (i < 0) throw new Error('Unknown perpetual asset: ' + want);
    const a = meta.universe[i];
    if (a.isDelisted) throw new Error('Delisted asset: ' + a.name);
    return {asset: i, name: a.name, szDecimals: a.szDecimals, maxLeverage: a.maxLeverage, onlyIsolated: Boolean(a.onlyIsolated)};
  }

  async midPrice(coin) {
    const info = await this.assetInfo(coin);
    const mids = await this.info({type: 'allMids'});
    const mid = mids[info.name];
    if (!mid) throw new Error('No mid price for ' + info.name);
    return {info, mid};
  }

  clearinghouseState(user = this.user) { return this.info({type: 'clearinghouseState', user}); }
  spotClearinghouseState(user = this.user) { return this.info({type: 'spotClearinghouseState', user}); }
  frontendOpenOrders(user = this.user) { return this.info({type: 'frontendOpenOrders', user}); }
  extraAgents(user = this.user) { return this.info({type: 'extraAgents', user}); }

  async status() {
    const [perp, spot, openOrders, agents] = await Promise.all([
      this.clearinghouseState(), this.spotClearinghouseState(), this.frontendOpenOrders(), this.extraAgents(),
    ]);
    const agentList = Array.isArray(agents) ? agents : [];
    const ours = this.agentAddress
      ? agentList.find(a => String(a.address).toLowerCase() === this.agentAddress.toLowerCase()) || null
      : null;
    return {
      network: this.isMainnet ? 'mainnet' : 'testnet',
      user: this.user,
      agentAddress: this.agentAddress,
      agentAuthorized: Boolean(ours),
      agentAuthorization: ours,
      extraAgents: agentList,
      perp: {
        accountValue: perp?.marginSummary?.accountValue ?? null,
        withdrawable: perp?.withdrawable ?? null,
        totalMarginUsed: perp?.marginSummary?.totalMarginUsed ?? null,
        positions: (perp?.assetPositions || []).map(p => p.position),
      },
      spot: {balances: spot?.balances || []},
      openOrders: Array.isArray(openOrders) ? openOrders : [],
    };
  }

  nextNonce() {
    const now = Date.now();
    this._lastNonce = now > this._lastNonce ? now : this._lastNonce + 1;
    return this._lastNonce;
  }

  // Signs an L1 action with the agent key and returns the exact /exchange request body (not sent).
  async prepareL1(action, nonce = this.nextNonce()) {
    if (!this.privateKey) throw new Error('HYPERLIQUID_AGENT_PRIVATE_KEY is not set.');
    const signature = await signL1Action(this.privateKey, action, nonce, {isMainnet: this.isMainnet});
    const recovered = recoverL1Signer(action, nonce, signature, {isMainnet: this.isMainnet});
    if (recovered !== this.agentAddress) throw new Error('Internal error recovering agent.');
    return {action, nonce, signature, vaultAddress: null};
  }

  async postExchange(body) {
    return this.#post('/exchange', body);
  }

  async sendL1(action) {
    const body = await this.prepareL1(action);
    const response = await this.postExchange(body);
    return {request: {action: body.action, nonce: body.nonce}, response};
  }

  // Asks the local bridge (T-Display master wallet) to sign EIP-712 typed data. Current Pixro firmware rejects EIP-712.
  async signWithMasterWallet(typedData, timeoutMs = 10 * 60 * 1000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetch(this.bridgeUrl + '/rpc', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({jsonrpc: '2.0', id: Date.now(), method: 'eth_signTypedData_v4', params: [this.user, typedData]}),
        signal: controller.signal,
      });
      const json = await res.json();
      if (json.error) throw new Error('Bridge refused the signature: ' + (json.error.message || JSON.stringify(json.error)));
      return json.result;
    } finally {
      clearTimeout(timer);
    }
  }

  // Master-wallet action: builds typed data, signs through the bridge, verifies the signer, posts to /exchange.
  async sendMasterSigned(action) {
    const typedData = userSignedTypedData(action);
    const raw = await this.signWithMasterWallet(typedData);
    const signature = signatureToObject(raw);
    const recovered = recoverUserSignedSigner(action, signature);
    if (recovered !== this.user) throw new Error('Signature does not belong to the main wallet ' + this.user + ' (recovered ' + recovered + ').');
    const response = await this.postExchange({action, nonce: action.nonce, signature});
    return {signer: recovered, response};
  }
}

// ---------------------------------------------------------------- trading plans

function requirePositive(value, name) {
  const s = normalizeDecimalString(value);
  if (!(parseDec(s).u > 0n)) throw new Error(name + ' must be greater than zero.');
  return s;
}

// Builds the open-position plan (no network writes). Needs meta + mid from the client.
export async function planOpenPosition(client, opts) {
  const info = await client.assetInfo(opts.coin);
  const side = normalizeSide(opts.side);
  const isBuy = side === 'buy';
  if (opts.sl === undefined || opts.sl === null || opts.sl === '') throw new Error('Stop loss (--sl) is required.');
  if (opts.tp === undefined || opts.tp === null || opts.tp === '') throw new Error('Take profit (--tp) is required.');
  if (opts.leverage === undefined || opts.leverage === null || opts.leverage === '') throw new Error('Specify --leverage.');
  const leverage = Number(opts.leverage);
  if (!Number.isInteger(leverage) || leverage < 1) throw new Error('leverage must be an integer >= 1.');
  if (leverage > info.maxLeverage) throw new Error('leverage maximum for ' + info.name +  ' is ' + info.maxLeverage + '.');
  if (opts.marginMode && String(opts.marginMode).toUpperCase() !== 'ISOLATED') {
    throw new Error('Only ISOLATED margin is allowed.');
  }

  const size = roundSize(requirePositive(opts.size, 'size'), info.szDecimals);
  if (!(parseDec(size).u > 0n)) throw new Error('size rounded to zero (szDecimals=' + info.szDecimals + ').');

  const market = Boolean(opts.market) || opts.entry === undefined || opts.entry === null || opts.entry === '';
  let entry;
  let entryLimitPx;
  const mids = await client.info({type: 'allMids'});
  const mid = mids[info.name];
  if (!mid) throw new Error('No mid price for ' + info.name);
  if (market) {
    entry = roundPerpPrice(mid, info.szDecimals);
    const slip = opts.slippage !== undefined ? Number(opts.slippage) : DEFAULT_MARKET_SLIPPAGE;
    if (!(slip >= 0 && slip < 0.5)) throw new Error('slippage is invalid.');
    entryLimitPx = roundPerpPrice(mulFactor(mid, isBuy ? 1 + slip : 1 - slip), info.szDecimals);
  } else {
    entry = roundPerpPrice(requirePositive(opts.entry, 'entry'), info.szDecimals);
    entryLimitPx = entry;
  }
  const sl = roundPerpPrice(requirePositive(opts.sl, 'sl'), info.szDecimals);
  const tp = roundPerpPrice(requirePositive(opts.tp, 'tp'), info.szDecimals);

  const rr = computeRiskReward({side, entry, sl, tp, size, leverage});

  const tpslSlip = opts.tpslSlippage !== undefined ? Number(opts.tpslSlippage) : DEFAULT_TPSL_SLIPPAGE;
  if (!(tpslSlip >= 0 && tpslSlip < 0.5)) throw new Error('tpslSlippage is invalid.');
  // Closing side is opposite to the entry; market TP/SL limit price is slipped through the trigger.
  const exitIsBuy = !isBuy;
  const slipExit = (trigger) => roundPerpPrice(mulFactor(trigger, exitIsBuy ? 1 + tpslSlip : 1 - tpslSlip), info.szDecimals);

  const entryWire = limitOrderWire({asset: info.asset, isBuy, px: entryLimitPx, sz: size, reduceOnly: false, tif: market ? 'Ioc' : 'Gtc'});
  const tpWire = triggerOrderWire({asset: info.asset, isBuy: exitIsBuy, px: slipExit(tp), sz: size, triggerPx: tp, tpsl: 'tp'});
  const slWire = triggerOrderWire({asset: info.asset, isBuy: exitIsBuy, px: slipExit(sl), sz: size, triggerPx: sl, tpsl: 'sl'});

  const warnings = [];
  if (Number(rr.notionalUsd) < MIN_ORDER_NOTIONAL_USD) {
    warnings.push('Notional ' + rr.notionalUsd + ' USD below minimum of ' + MIN_ORDER_NOTIONAL_USD + ' USD per order on Hyperliquid.');
  }
  if (market && decCmp(isBuy ? parseDec(sl) : parseDec(tp), parseDec(entryLimitPx)) >= 0 && isBuy) {
    warnings.push('Stop loss above the IOC entry limit price.');
  }

  return {
    coin: info.name,
    asset: info.asset,
    szDecimals: info.szDecimals,
    maxLeverage: info.maxLeverage,
    mid,
    entryType: market ? 'market (IOC)' : 'limit (GTC)',
    entryLimitPx,
    riskReward: rr,
    warnings,
    actions: {
      updateLeverage: updateLeverageAction(info.asset, leverage),
      order: orderAction([entryWire, tpWire, slWire], 'normalTpsl'),
    },
  };
}

export async function executeOpenPosition(client, plan) {
  if (plan.warnings.some(w => w.includes('below minimum'))) throw new Error(plan.warnings.join(' '));
  const lev = await client.sendL1(plan.actions.updateLeverage);
  if (lev.response?.status !== 'ok') {
    return {ok: false, stage: 'updateLeverage', leverage: lev};
  }
  const order = await client.sendL1(plan.actions.order);
  const statuses = order.response?.response?.data?.statuses;
  const ok = order.response?.status === 'ok' && Array.isArray(statuses) && !statuses.some(s => s && s.error);
  return {ok, stage: 'order', leverage: lev, order};
}

export async function planClose(client, coin, {slippage} = {}) {
  const info = await client.assetInfo(coin);
  const state = await client.clearinghouseState();
  const pos = (state.assetPositions || []).map(p => p.position).find(p => p.coin === info.name);
  if (!pos || Number(pos.szi) === 0) throw new Error('No open position in ' + info.name + '.');
  const szi = String(pos.szi);
  const isLong = !szi.startsWith('-');
  const size = roundSize(isLong ? szi : szi.slice(1), info.szDecimals);
  const mids = await client.info({type: 'allMids'});
  const mid = mids[info.name];
  const slip = slippage !== undefined ? Number(slippage) : DEFAULT_MARKET_SLIPPAGE;
  const isBuy = !isLong; // close long by selling, close short by buying
  const px = roundPerpPrice(mulFactor(mid, isBuy ? 1 + slip : 1 - slip), info.szDecimals);
  return {
    coin: info.name,
    position: pos,
    action: orderAction([limitOrderWire({asset: info.asset, isBuy, px, sz: size, reduceOnly: true, tif: 'Ioc'})], 'na'),
  };
}

// ---------------------------------------------------------------- CLI

export function parseArgs(argv) {
  const opts = {_: []};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const name = (eq >= 0 ? a.slice(2, eq) : a.slice(2)).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      if (eq >= 0) opts[name] = a.slice(eq + 1);
      else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) opts[name] = argv[++i];
      else opts[name] = true;
    } else opts._.push(a);
  }
  return opts;
}

function readProfile(env = process.env) {
  const dir = env.HYPERLIQUID_AGENT_PROFILE_DIR
    || defaultAgentDir(env);
  if (!dir) return {};
  try { return JSON.parse(readFileSync(path.join(dir, 'hyperliquid-agent-mainnet.json'), 'utf8').replace(/^\uFEFF/, '')); }
  catch { return {}; }
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8').trim();
}

const USAGE = 'Usage: hyperliquid.mjs <derive-address|status|price|meta|approve-agent|transfer-class|set-leverage|open-position|cancel|close> [options]';

export async function runCli(argv, {stdout = process.stdout, stderr = process.stderr, env = process.env, fetchImpl} = {}) {
  const opts = parseArgs(argv);
  const command = opts._[0];
  const print = obj => stdout.write(JSON.stringify(obj, null, 2) + '\n');
  try {
    if (command === 'derive-address') {
      // Reads the key from stdin so it never appears in argv or output.
      const key = await readStdin();
      stdout.write(addressFromPrivateKey(key) + '\n');
      return 0;
    }
    const profile = readProfile(env);
    const user = opts.user || env.PIXRO_ADDRESS || profile.user;
    if (!user) throw new Error('Provide --user or set PIXRO_ADDRESS.');
    if (profile.user && getAddress(profile.user) !== getAddress(user)) throw new Error('Wallet does not match the selected agent profile.');
    const agentCommands = ['set-leverage', 'open-position', 'cancel', 'close'];
    const needsKey = agentCommands.includes(command) && !opts.dryRun;
    const client = new HyperliquidClient({
      user, fetchImpl,
      privateKey: needsKey ? env.HYPERLIQUID_AGENT_PRIVATE_KEY : undefined,
      agentAddress: profile.agentAddress,
      bridgeUrl: opts.bridgeUrl || BRIDGE_URL,
    });
    const coin = opts.coin || opts._[1];

    switch (command) {
      case 'status': {
        print(await client.status());
        return 0;
      }
      case 'price': {
        if (!coin) {
          const mids = await client.info({type: 'allMids'});
          print(mids);
          return 0;
        }
        const {info, mid} = await client.midPrice(coin);
        print({coin: info.name, asset: info.asset, mid, szDecimals: info.szDecimals, maxLeverage: info.maxLeverage});
        return 0;
      }
      case 'meta': {
        if (coin) { print(await client.assetInfo(coin)); return 0; }
        const meta = await client.meta();
        print(meta.universe.map((a, i) => ({asset: i, ...a})).filter(a => !a.isDelisted));
        return 0;
      }
      case 'approve-agent': {
        const agentAddress = opts.agentAddress || profile.agentAddress;
        if (!agentAddress) throw new Error('Unknown agent address. Run .\\tools\\hyperliquid.ps1 init');
        const action = buildApproveAgentAction(agentAddress, Date.now(), {agentName: opts.agentName || AGENT_NAME});
        const typedData = userSignedTypedData(action);
        if (!opts.live) {
          print({dryRun: true, sent: false, note: 'Live requests require device approval. Typed signatures are currently disabled.', master: client.user, action, typedData});
          return 0;
        }
        const result = await client.sendMasterSigned(action);
        const agents = await client.extraAgents();
        const authorized = Array.isArray(agents) && agents.some(a => String(a.address).toLowerCase() === getAddress(agentAddress).toLowerCase());
        print({...result, agentAddress: getAddress(agentAddress), agentAuthorized: authorized, extraAgents: agents});
        return result.response?.status === 'ok' && authorized ? 0 : 1;
      }
      case 'transfer-class': {
        const amount = opts.amount || opts._[1];
        if (!amount) throw new Error('Specify an amount for transfer-class <amount> --to-perp | --to-spot');
        if (Boolean(opts.toPerp) === Boolean(opts.toSpot)) throw new Error('Specify exactly one of --to-perp or --to-spot.');
        const toPerp = Boolean(opts.toPerp);
        const action = buildUsdClassTransferAction(requirePositive(amount, 'amount'), toPerp, Date.now());
        const typedData = userSignedTypedData(action);
        if (!opts.live) {
          print({dryRun: true, sent: false, note: 'Live requests require device approval. Typed signatures are currently disabled.', master: client.user,
            direction: toPerp ? 'spot -> perp' : 'perp -> spot', action, typedData});
          return 0;
        }
        const result = await client.sendMasterSigned(action);
        const [perp, spot] = await Promise.all([client.clearinghouseState(), client.spotClearinghouseState()]);
        print({...result, balances: {perpAccountValue: perp?.marginSummary?.accountValue, perpWithdrawable: perp?.withdrawable, spot: spot?.balances}});
        return result.response?.status === 'ok' ? 0 : 1;
      }
      case 'set-leverage': {
        const c = opts.coin || opts._[1];
        const lev = opts.leverage || opts._[2];
        if (opts.cross) throw new Error('Only ISOLATED margin is allowed.');
        const info = await client.assetInfo(c);
        const n = Number(lev);
        if (!Number.isInteger(n) || n < 1 || n > info.maxLeverage) throw new Error('leverage must be an integer between 1 and ' + info.maxLeverage + '.');
        const action = updateLeverageAction(info.asset, n);
        if (opts.dryRun) { print({dryRun: true, sent: false, coin: info.name, marginMode: 'ISOLATED', action}); return 0; }
        const result = await client.sendL1(action);
        print({coin: info.name, marginMode: 'ISOLATED', ...result});
        return result.response?.status === 'ok' ? 0 : 1;
      }
      case 'open-position': {
        const plan = await planOpenPosition(client, {
          coin, side: opts.side, size: opts.size, leverage: opts.leverage, sl: opts.sl, tp: opts.tp,
          entry: opts.entry, market: opts.market, slippage: opts.slippage, tpslSlippage: opts.tpslSlippage,
          marginMode: opts.marginMode,
        });
        if (opts.dryRun) {
          print({dryRun: true, sent: false, ...plan});
          return 0;
        }
        const result = await executeOpenPosition(client, plan);
        print({...plan, result});
        return result.ok ? 0 : 1;
      }
      case 'cancel': {
        const info = await client.assetInfo(coin);
        if (!opts.oid) throw new Error('Specify --oid.');
        const action = cancelAction(info.asset, opts.oid);
        if (opts.dryRun) { print({dryRun: true, sent: false, coin: info.name, action}); return 0; }
        const result = await client.sendL1(action);
        print({coin: info.name, ...result});
        return result.response?.status === 'ok' ? 0 : 1;
      }
      case 'close': {
        const plan = await planClose(client, coin, {slippage: opts.slippage});
        if (opts.dryRun) { print({dryRun: true, sent: false, ...plan}); return 0; }
        const result = await client.sendL1(plan.action);
        print({...plan, result});
        return result.response?.status === 'ok' ? 0 : 1;
      }
      default:
        stderr.write(USAGE + '\n');
        return 2;
    }
  } catch (err) {
    // Never include environment contents in errors.
    stderr.write('Error: ' + (err && err.message ? err.message : String(err)) + '\n');
    return 1;
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  runCli(process.argv.slice(2)).then(code => { process.exitCode = code; });
}
