// Aster Futures API V3 (Pro API) client for the dedicated agent wallet.
//
// Signing (official testnet doc "Example of POST /fapi/v3/order" and demo/aster-code.py):
//   msg = urlencode(business params + nonce + user + signer), in the order they are sent
//   EIP-712 domain { name: "AsterSignTransaction", version: "1", chainId: 714 (testnet) | 1666 (mainnet),
//                    verifyingContract: 0x0000...0000 }
//   primaryType "Message", types { Message: [{ name: "msg", type: "string" }] }
//   signature = ECDSA over the EIP-712 digest, hex (sent as produced by eth_account: no 0x prefix)
//
// The agent private key is only read from ASTER_AGENT_PRIVATE_KEY (set by tools/aster-testnet.ps1
// after decrypting the DPAPI blob) and is never printed.

import { randomBytes } from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {Wallet, TypedDataEncoder, verifyTypedData, getAddress} from 'ethers';

export const NETWORKS = Object.freeze({
  testnet: Object.freeze({network: 'testnet', baseUrl: 'https://fapi.asterdex-testnet.com', chainId: 714}),
  mainnet: Object.freeze({network: 'mainnet', baseUrl: 'https://fapi.asterdex.com', chainId: 1666}),
});

export const EIP712_TYPES = Object.freeze({
  Message: [{name: 'msg', type: 'string'}],
});

export function eip712Domain(chainId) {
  return {
    name: 'AsterSignTransaction',
    version: '1',
    chainId,
    verifyingContract: '0x0000000000000000000000000000000000000000',
  };
}

function defaultAgentDir(env) {
  if (!env.LOCALAPPDATA) return null;
  const current = path.join(env.LOCALAPPDATA, 'Pixro');
  const legacy = path.join(env.LOCALAPPDATA, 'AgentWalletSigner');
  const hasProfile = dir => ['json', 'dpapi'].some(ext => existsSync(path.join(dir, 'aster-agent-testnet.' + ext)));
  return !hasProfile(current) && hasProfile(legacy) ? legacy : current;
}

export const DEFAULT_USER = process.env.PIXRO_ADDRESS;

// application/x-www-form-urlencoded, byte-compatible with Python urllib.parse.urlencode (quote_plus).
export function formEncode(value) {
  return encodeURIComponent(String(value))
    .replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    .replace(/%20/g, '+');
}

function stringifyValue(value) {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Invalid numeric parameter.');
    return String(value);
  }
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string') return value;
  throw new Error('Unsupported parameter value (use a string).');
}

// Builds the exact string that is signed and sent. Insertion order is preserved.
export function encodeParams(params) {
  const parts = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (key === 'signature') throw new Error('Exclude signature from the signed string.');
    parts.push(formEncode(key) + '=' + formEncode(stringifyValue(value)));
  }
  return parts.join('&');
}

let lastSecond = 0;
let counter = 0;
// Microsecond nonce, monotonic within the same second (demo get_nonce()).
export function nextNonce(nowMs = Date.now()) {
  const sec = Math.floor(nowMs / 1000);
  if (sec === lastSecond) counter += 1;
  else { lastSecond = sec; counter = 0; }
  return String(sec * 1_000_000 + counter);
}

// params: business params. Adds nonce, user, signer (unless already present), returns the signed string.
export function buildSignedQuery(params, {nonce, user, signer}) {
  const merged = {};
  for (const [k, v] of Object.entries(params || {})) {
    if (['nonce', 'user', 'signer', 'signature'].includes(k)) continue;
    if (v === undefined || v === null || v === '') continue;
    merged[k] = v;
  }
  merged.nonce = String(nonce);
  if (user) merged.user = getAddress(user);
  merged.signer = getAddress(signer);
  return encodeParams(merged);
}

export function typedDataFor(msg, chainId) {
  return {domain: eip712Domain(chainId), types: EIP712_TYPES, value: {msg}};
}

export async function signAsterV3(privateKey, msg, chainId = NETWORKS.testnet.chainId) {
  const wallet = new Wallet(normalizeKey(privateKey));
  const {domain, types, value} = typedDataFor(msg, chainId);
  const signature = await wallet.signTypedData(domain, types, value);
  return signature.slice(2); // eth_account .hex() has no 0x prefix
}

export function recoverAsterV3Signer(msg, signature, chainId = NETWORKS.testnet.chainId) {
  const sig = signature.startsWith('0x') ? signature : '0x' + signature;
  const {domain, types, value} = typedDataFor(msg, chainId);
  return verifyTypedData(domain, types, value, sig);
}

export function digestAsterV3(msg, chainId = NETWORKS.testnet.chainId) {
  const {domain, types, value} = typedDataFor(msg, chainId);
  return TypedDataEncoder.hash(domain, types, value);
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

// ---------- order safety validation ----------

const DECIMAL = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
const SYMBOL = /^[A-Z0-9]{2,30}$/;
const CLIENT_ID = /^[\.A-Z\:\/a-z0-9_-]{1,36}$/;
const ORDER_TYPES = new Set(['LIMIT', 'MARKET', 'STOP', 'STOP_MARKET', 'TAKE_PROFIT', 'TAKE_PROFIT_MARKET']);
const CONDITIONAL_TYPES = new Set(['STOP', 'STOP_MARKET', 'TAKE_PROFIT', 'TAKE_PROFIT_MARKET']);
const TRIGGER_MARKET_TYPES = new Set(['STOP_MARKET', 'TAKE_PROFIT_MARKET']);
const TIME_IN_FORCE = ['GTC', 'IOC', 'FOK', 'GTX', 'HIDDEN'];

function positiveDecimal(value) {
  const s = String(value ?? '');
  return DECIMAL.test(s) && Number(s) > 0 ? s : null;
}

function optionalBool(value, name) {
  if (value === undefined || value === null || value === '') return undefined;
  const v = String(value).toLowerCase();
  if (v !== 'true' && v !== 'false') throw new Error(name + ' must be true or false.');
  return v;
}

export function validateOrder(input) {
  const symbol = String(input.symbol || '').toUpperCase();
  const side = String(input.side || '').toUpperCase();
  const type = String(input.type || '').toUpperCase();
  if (!SYMBOL.test(symbol)) throw new Error('symbol is invalid.');
  if (side !== 'BUY' && side !== 'SELL') throw new Error('side must be BUY or SELL.');
  if (!ORDER_TYPES.has(type)) throw new Error('type must be LIMIT, MARKET, STOP, STOP_MARKET, TAKE_PROFIT or TAKE_PROFIT_MARKET.');
  const conditional = CONDITIONAL_TYPES.has(type);
  const triggerMarket = TRIGGER_MARKET_TYPES.has(type);

  const closePosition = optionalBool(input.closePosition, 'closePosition');
  if (closePosition !== undefined && !triggerMarket) {
    throw new Error('closePosition is only supported for STOP_MARKET or TAKE_PROFIT_MARKET.');
  }
  const reduceOnly = optionalBool(input.reduceOnly, 'reduceOnly');
  if (closePosition === 'true' && reduceOnly === 'true') {
    throw new Error('closePosition=true cannot be combined with reduceOnly=true.');
  }

  const params = {symbol, side, type};
  const quantity = String(input.quantity ?? '');
  if (closePosition === 'true') {
    // closePosition=true closes the whole position. Quantity must not be sent.
    if (quantity !== '') throw new Error('closePosition=true cannot include quantity.');
  } else {
    if (!DECIMAL.test(quantity) || !(Number(quantity) > 0)) throw new Error('quantity must be a positive decimal.');
    params.quantity = quantity;
  }

  const hasPrice = input.price !== undefined && input.price !== null && input.price !== '';
  const hasStop = input.stopPrice !== undefined && input.stopPrice !== null && input.stopPrice !== '';
  const hasTif = input.timeInForce !== undefined && input.timeInForce !== null && input.timeInForce !== '' && input.timeInForce !== true;

  if (type === 'LIMIT') {
    const price = positiveDecimal(input.price);
    if (!price) throw new Error('Orders LIMIT require a positive decimal price.');
    const tif = String(input.timeInForce || 'GTC').toUpperCase();
    if (!TIME_IN_FORCE.includes(tif)) throw new Error('timeInForce is invalid.');
    params.timeInForce = tif;
    params.price = price;
  } else if (type === 'STOP' || type === 'TAKE_PROFIT') {
    const price = positiveDecimal(input.price);
    if (!price) throw new Error('Orders STOP and TAKE_PROFIT require a positive decimal price.');
    const stopPrice = positiveDecimal(input.stopPrice);
    if (!stopPrice) throw new Error('Orders STOP and TAKE_PROFIT require a positive decimal stopPrice.');
    const tif = String(input.timeInForce || 'GTC').toUpperCase();
    if (!TIME_IN_FORCE.includes(tif)) throw new Error('timeInForce is invalid.');
    params.timeInForce = tif;
    params.price = price;
    params.stopPrice = stopPrice;
  } else if (triggerMarket) {
    if (hasPrice) throw new Error('Orders STOP_MARKET and TAKE_PROFIT_MARKET cannot include price.');
    const stopPrice = positiveDecimal(input.stopPrice);
    if (!stopPrice) throw new Error('Orders STOP_MARKET and TAKE_PROFIT_MARKET require a positive decimal stopPrice.');
    params.stopPrice = stopPrice;
    // timeInForce so vai se for informado explicitamente (ex.: GTE_GTC).
    if (hasTif) {
      const tif = String(input.timeInForce).toUpperCase();
      if (![...TIME_IN_FORCE, 'GTE_GTC'].includes(tif)) throw new Error('timeInForce is invalid.');
      params.timeInForce = tif;
    }
  } else if (hasPrice) {
    throw new Error('Orders MARKET cannot include price.');
  }
  if (hasStop && !conditional) throw new Error('stopPrice is only supported for STOP, STOP_MARKET, TAKE_PROFIT or TAKE_PROFIT_MARKET.');

  if (reduceOnly !== undefined) params.reduceOnly = reduceOnly;
  if (closePosition !== undefined) params.closePosition = closePosition;
  if (input.positionSide) {
    const ps = String(input.positionSide).toUpperCase();
    if (!['BOTH', 'LONG', 'SHORT'].includes(ps)) throw new Error('positionSide is invalid.');
    params.positionSide = ps;
  }
  if (input.workingType !== undefined && input.workingType !== null && input.workingType !== '') {
    const wt = String(input.workingType).toUpperCase();
    if (!['MARK_PRICE', 'CONTRACT_PRICE'].includes(wt)) throw new Error('workingType must be MARK_PRICE or CONTRACT_PRICE.');
    if (!conditional) throw new Error('workingType is only supported for STOP, STOP_MARKET, TAKE_PROFIT or TAKE_PROFIT_MARKET.');
    params.workingType = wt;
  }
  const priceProtect = optionalBool(input.priceProtect, 'priceProtect');
  if (priceProtect !== undefined) {
    if (!conditional) throw new Error('priceProtect is only supported for STOP, STOP_MARKET, TAKE_PROFIT or TAKE_PROFIT_MARKET.');
    params.priceProtect = priceProtect;
  }
  if (input.clientOrderId) {
    if (!CLIENT_ID.test(String(input.clientOrderId))) throw new Error('clientOrderId is invalid.');
    params.newClientOrderId = String(input.clientOrderId);
  }
  // Aster web UI displays TP/SL bound to the position row when STOP_MARKET / TAKE_PROFIT_MARKET
  // reduceOnly orders carry GTE_GTC, MARK_PRICE, priceProtect=true, and clientOrderId web_<id>_x.
  if (triggerMarket && reduceOnly === 'true' && closePosition !== 'true') {
    if (!params.timeInForce) params.timeInForce = 'GTE_GTC';
    if (!params.workingType) params.workingType = 'MARK_PRICE';
    if (!params.priceProtect) params.priceProtect = 'true';
    if (!params.newClientOrderId) params.newClientOrderId = 'web_' + randomBytes(9).toString('hex') + '_x';
  }
  return params;
}

// Margin mode / leverage validation (used before opening a position so trades run on ISOLATED margin).
export function validateMarginType(symbol, marginType) {
  const mt = String(marginType ?? '').toUpperCase();
  if (mt !== 'ISOLATED' && mt !== 'CROSSED') throw new Error('marginType must be ISOLATED or CROSSED.');
  return {symbol: requireSymbol(symbol), marginType: mt};
}

export function validateLeverage(symbol, leverage) {
  const lv = String(leverage ?? '');
  if (!/^\d{1,3}$/.test(lv) || Number(lv) < 1 || Number(lv) > 125) throw new Error('leverage must be an integer between 1 and 125.');
  return {symbol: requireSymbol(symbol), leverage: String(Number(lv))};
}

function requireSymbol(symbol) {
  const s = String(symbol || '').toUpperCase();
  if (!SYMBOL.test(s)) throw new Error('symbol missing or invalid.');
  return s;
}

// ---------- client ----------

export class AsterV3Client {
  constructor({network = 'testnet', user = DEFAULT_USER, privateKey, signer, fetchImpl = globalThis.fetch, timeoutMs = 15000} = {}) {
    const net = NETWORKS[network];
    if (!net) throw new Error('network must be testnet or mainnet.');
    this.network = net;
    this.user = getAddress(user);
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.privateKey = privateKey ? normalizeKey(privateKey) : null;
    this.signer = this.privateKey ? addressFromPrivateKey(this.privateKey) : (signer ? getAddress(signer) : null);
    if (this.privateKey && signer && getAddress(signer) !== this.signer) {
      throw new Error('Agent key does not match the saved address.');
    }
  }

  async publicGet(pathname, params = {}) {
    const qs = encodeParams(params);
    const url = this.network.baseUrl + pathname + (qs ? '?' + qs : '');
    return this.#send('GET', url);
  }

  serverTime() { return this.publicGet('/fapi/v3/time'); }
  tickerPrice(symbol) { return this.publicGet('/fapi/v3/ticker/price', symbol ? {symbol: requireSymbol(symbol)} : {}); }

  // Builds a signed request without sending it.
  async prepareSigned(method, pathname, params = {}, {nonce = nextNonce()} = {}) {
    if (!this.privateKey) throw new Error('ASTER_AGENT_PRIVATE_KEY is not set.');
    if (!this.signer) throw new Error('Unknown signer.');
    const paramString = buildSignedQuery(params, {nonce, user: this.user, signer: this.signer});
    const signature = await signAsterV3(this.privateKey, paramString, this.network.chainId);
    const recovered = recoverAsterV3Signer(paramString, signature, this.network.chainId);
    if (recovered !== this.signer) throw new Error('Internal error recovering signer.');
    const signedString = paramString + '&signature=' + signature;
    const request = {method, path: pathname, network: this.network.network, chainId: this.network.chainId,
      signer: this.signer, user: this.user, paramString, signature};
    if (method === 'GET') {
      request.url = this.network.baseUrl + pathname + '?' + signedString;
    } else {
      request.url = this.network.baseUrl + pathname;
      request.body = signedString;
      request.contentType = 'application/x-www-form-urlencoded';
    }
    return request;
  }

  async signed(method, pathname, params = {}) {
    const req = await this.prepareSigned(method, pathname, params);
    return this.#send(method, req.url, req.body);
  }

  balance() { return this.signed('GET', '/fapi/v3/balance'); }
  positions(symbol) { return this.signed('GET', '/fapi/v3/positionRisk', symbol ? {symbol: requireSymbol(symbol)} : {}); }
  openOrders(symbol) { return this.signed('GET', '/fapi/v3/openOrders', symbol ? {symbol: requireSymbol(symbol)} : {}); }
  placeOrder(order) { return this.signed('POST', '/fapi/v3/order', validateOrder(order)); }
  cancelOrder({symbol, orderId, origClientOrderId}) {
    const params = {symbol: requireSymbol(symbol)};
    if (orderId) {
      if (!/^\d+$/.test(String(orderId))) throw new Error('orderId is invalid.');
      params.orderId = String(orderId);
    } else if (origClientOrderId) {
      if (!CLIENT_ID.test(String(origClientOrderId))) throw new Error('origClientOrderId is invalid.');
      params.origClientOrderId = String(origClientOrderId);
    } else throw new Error('Provide orderId or origClientOrderId.');
    return this.signed('DELETE', '/fapi/v3/order', params);
  }
  cancelAll(symbol) { return this.signed('DELETE', '/fapi/v3/allOpenOrders', {symbol: requireSymbol(symbol)}); }
  // POST /fapi/v3/marginType {symbol, marginType: ISOLATED|CROSSED}. Exchanges reject this while a position is open.
  changeMarginType(symbol, marginType) { return this.signed('POST', '/fapi/v3/marginType', validateMarginType(symbol, marginType)); }
  // POST /fapi/v3/leverage {symbol, leverage}
  changeLeverage(symbol, leverage) { return this.signed('POST', '/fapi/v3/leverage', validateLeverage(symbol, leverage)); }

  async #send(method, url, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const headers = {'User-Agent': 'Pixro/aster-v3', Accept: 'application/json'};
      if (body !== undefined) headers['Content-Type'] = 'application/x-www-form-urlencoded';
      const res = await this.fetch(url, {method, headers, body, signal: controller.signal});
      const text = await res.text();
      let data;
      try { data = JSON.parse(text); } catch { data = {raw: text.slice(0, 500)}; }
      return {ok: res.ok, status: res.status, data};
    } finally {
      clearTimeout(timer);
    }
  }
}

// ---------- CLI ----------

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

export function profileDir(env = process.env) {
  const base = env.ASTER_AGENT_PROFILE_DIR || defaultAgentDir(env);
  return base;
}

export function readProfile(env = process.env) {
  const dir = profileDir(env);
  if (!dir) return null;
  try { return JSON.parse(readFileSync(path.join(dir, 'aster-agent-testnet.json'), 'utf8').replace(/^\uFEFF/, '')); }
  catch { return null; }
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8').trim();
}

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
    const profile = readProfile(env) || {};
    const network = opts.mainnet ? 'mainnet' : 'testnet';
    const user = opts.user || env.PIXRO_ADDRESS || profile.user;
    if (!user) throw new Error('Provide --user or set PIXRO_ADDRESS.');
    if (profile.user && getAddress(profile.user) !== getAddress(user)) throw new Error('Wallet does not match the selected agent profile.');
    const needsKey = ['balance', 'positions', 'open-orders', 'order', 'cancel', 'cancel-all', 'margin-type', 'leverage'].includes(command);
    const client = new AsterV3Client({
      network, user, fetchImpl,
      privateKey: needsKey ? env.ASTER_AGENT_PRIVATE_KEY : undefined,
      signer: profile.address,
    });

    let result;
    switch (command) {
      case 'time': result = await client.serverTime(); break;
      case 'price': result = await client.tickerPrice(opts.symbol); break;
      case 'balance': result = await client.balance(); break;
      case 'positions': result = await client.positions(opts.symbol); break;
      case 'open-orders': result = await client.openOrders(opts.symbol); break;
      case 'order': {
        const params = validateOrder(opts);
        if (opts.dryRun) {
          const req = await client.prepareSigned('POST', '/fapi/v3/order', params);
          print({dryRun: true, sent: false, order: params, ...req});
          return 0;
        }
        result = await client.placeOrder(opts);
        break;
      }
      case 'cancel': result = await client.cancelOrder(opts); break;
      case 'cancel-all': result = await client.cancelAll(opts.symbol); break;
      case 'margin-type':
      case 'leverage': {
        const params = command === 'margin-type' ? validateMarginType(opts.symbol, opts.marginType) : validateLeverage(opts.symbol, opts.leverage);
        const pathname = command === 'margin-type' ? '/fapi/v3/marginType' : '/fapi/v3/leverage';
        if (opts.dryRun) {
          const req = await client.prepareSigned('POST', pathname, params);
          print({dryRun: true, sent: false, params, ...req});
          return 0;
        }
        result = command === 'margin-type' ? await client.changeMarginType(opts.symbol, opts.marginType) : await client.changeLeverage(opts.symbol, opts.leverage);
        break;
      }
      default:
        stderr.write('Usage: aster-v3.mjs <derive-address|time|price|balance|positions|open-orders|order|cancel|cancel-all|margin-type|leverage> [options]\n');
        return 2;
    }
    print(result);
    return result.ok ? 0 : 1;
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
