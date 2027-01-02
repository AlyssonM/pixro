import {JsonRpcProvider, TypedDataEncoder, getAddress, ZeroAddress, formatUnits, getBytes, hexlify, toUtf8Bytes, toUtf8String, hashMessage, verifyMessage, verifyTypedData} from 'ethers';
import {NETWORKS, ABI, buildRequest, verifySigned} from './transactions.mjs';
import {upstreamRpcUrls} from './local-bridge.mjs';
import {parsePsk, requestDevice} from './serial.mjs';
import {loadSerialPsk, loadRelayToken} from './secrets.mjs';

let cachedPsk;
let cachedRelayToken;
let relayTokenLoaded = false;

async function resolvePsk() {
  if (cachedPsk) return cachedPsk;
  if (process.env.WALLET_SERIAL_PSK_HEX) {
    cachedPsk = parsePsk(process.env.WALLET_SERIAL_PSK_HEX);
    return cachedPsk;
  }
  cachedPsk = parsePsk(await loadSerialPsk());
  return cachedPsk;
}

async function resolveRelayToken() {
  if (relayTokenLoaded) return cachedRelayToken;
  relayTokenLoaded = true;
  if (process.env.PIXRO_RELAY_TOKEN) {
    cachedRelayToken = process.env.PIXRO_RELAY_TOKEN;
    return cachedRelayToken;
  }
  if (!process.env.PIXRO_SERIAL_URL) return undefined;
  cachedRelayToken = await loadRelayToken();
  return cachedRelayToken;
}

export async function device(payload, timeoutMs = 15000) {
  const psk = await resolvePsk();
  const relayToken = await resolveRelayToken();
  return requestDevice({
    port: process.env.WALLET_SERIAL_PORT,
    url: process.env.PIXRO_SERIAL_URL,
    relayToken,
    psk,
    timeoutMs
  }, payload).then(r => {
    if (!r.ok) throw new Error('Device rejected request: ' + (r.error ?? 'unknown'));
    return r;
  });
}
export async function walletAddress() { return getAddress((await device({op:'status'})).address); }
// Same upstream list/fallback order as the bridge proxy: env override first, then per-network
// fallbacks (Arbitrum: arb1.arbitrum.io, then publicnode). Used for nonce/gas/fee reads and broadcast.
export async function providerFor(chainId) {
  const n = NETWORKS[chainId]; if (!n) throw new Error('Unsupported chain');
  const urls = upstreamRpcUrls(chainId);
  if (!urls.length) throw new Error(n.rpc + ' is required');
  let lastError;
  for (const rpcUrl of urls) {
    const p = new JsonRpcProvider(rpcUrl);
    try {
      if ((await p.getNetwork()).chainId !== BigInt(chainId)) { p.destroy(); throw new Error('RPC chain ID mismatch'); }
      return p;
    } catch (e) {
      p.destroy();
      if (/RPC chain ID mismatch/.test(e?.message ?? '')) throw e;
      lastError = e;
    }
  }
  throw lastError ?? new Error('No upstream RPC available');
}
async function call(p, target, abi, fn, args = []) {
  const result = await p.call({to: target, data: abi.encodeFunctionData(fn, args)});
  return abi.decodeFunctionResult(fn, result);
}
export async function checkPosition(p, plan, wallet) {
  if (!['uni_increase','uni_decrease','uni_collect','uni_burn'].includes(plan.op)) return;
  const n = NETWORKS[plan.chain_id], id = BigInt(plan.position_id);
  const [owner] = await call(p, n.manager, ABI.manager, 'ownerOf', [id]);
  const pos = await call(p, n.manager, ABI.manager, 'positions', [id]);
  const t0 = n.tokens[plan.token], t1 = n.tokens[plan.token_out];
  if (!t0 || !t1) throw new Error('Position token is outside policy');
  const pair = [t0.toLowerCase(), t1.toLowerCase()].sort();
  if (owner.toLowerCase() !== wallet.toLowerCase() || pos[2].toLowerCase() !== pair[0] || pos[3].toLowerCase() !== pair[1] || Number(pos[4]) !== plan.fee)
    throw new Error('Position owner or token pair is outside policy');
  if (plan.op === 'uni_burn' && (pos[7] !== 0n || pos[10] !== 0n || pos[11] !== 0n))
    throw new Error('Position must have zero liquidity and zero uncollected fees before burn');
}
export function gasLimitFor(op, estimate) {
  if (op === 'native_transfer') {
    if (estimate > 21000n) throw new Error('Native transfer requires an EOA recipient');
    return 21000n;
  }
  return (estimate * 120n + 99n) / 100n;
}
export async function prepare(plan, wallet) {
  const p = await providerFor(plan.chain_id);
  try { return await prepareWithProvider(p, plan, wallet); }
  finally { p.destroy(); }
}
export async function prepareWithProvider(p, plan, wallet) {
    const nonce = await p.getTransactionCount(wallet, 'pending');
    const fees = await p.getFeeData();
    if (fees.maxFeePerGas == null || fees.maxPriorityFeePerGas == null) throw new Error('EIP-1559 fee data unavailable');
    const block = await p.getBlock('latest');
    if (!block) throw new Error('Latest block unavailable');
    const tf = {nonce: String(nonce), gas_limit:'1', max_fee_per_gas: String(fees.maxFeePerGas), max_priority_fee_per_gas: String(fees.maxPriorityFeePerGas), block_time:String(block.timestamp)};
    let built = buildRequest(plan, wallet, tf);
    await checkPosition(p, plan, wallet);
    if (plan.op === 'native_transfer' && await p.getCode(built.tx.to) !== '0x') throw new Error('Native transfer requires an EOA recipient');
    const estimate = await p.estimateGas({from:wallet, to:built.tx.to, data:built.tx.data, value:built.tx.value});
    tf.gas_limit = String(gasLimitFor(plan.op, estimate));
    built = buildRequest(plan, wallet, tf);
    return {wallet, txFields:tf, request:built.request, transaction:built.tx};
}
export async function sign(plan) {
  const wallet = await walletAddress(), prepared = await prepare(plan, wallet);
  const signed = await device(prepared.request, 120000);
  if (getAddress(signed.address) !== wallet) throw new Error('Device address changed');
  const hash = verifySigned(signed.raw_tx, plan, wallet, prepared.txFields);
  if (hash.toLowerCase() !== signed.tx_hash?.toLowerCase()) throw new Error('Device transaction hash mismatch');
  return {plan, wallet, txFields:prepared.txFields, raw_tx:signed.raw_tx, tx_hash:hash};
}
export async function broadcast(record, confirm) {
  if (!confirm || confirm.toLowerCase() !== record.tx_hash?.toLowerCase()) throw new Error('Explicit --confirm transaction hash required');
  const wallet = await walletAddress();
  if (getAddress(record.wallet) !== wallet) throw new Error('Wallet differs from connected device');
  const hash = verifySigned(record.raw_tx, record.plan, wallet, record.txFields);
  if (hash.toLowerCase() !== confirm.toLowerCase()) throw new Error('Confirmation hash mismatch');
  const p = await providerFor(record.plan.chain_id);
  try {
    await checkPosition(p, record.plan, wallet);
    const response = await p.broadcastTransaction(record.raw_tx);
    return {hash:response.hash};
  } finally { p.destroy(); }
}
export async function receipt(chainId, hash) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new Error('Invalid transaction hash');
  const p = await providerFor(chainId);
  try { const r = await p.getTransactionReceipt(hash); return r ? {hash:r.hash, status:r.status, blockNumber:r.blockNumber, gasUsed:String(r.gasUsed)} : {hash, status:'pending or unknown'}; }
  finally { p.destroy(); }
}
export async function inspect(chainId, wallet) {
  const n = NETWORKS[chainId], p = await providerFor(chainId);
  try {
    const out = {chain:n.name, chain_id:chainId};
    if (wallet) out.native_wei = String(await p.getBalance(wallet));
    out.tokens = {};
    for (const [symbol, t] of Object.entries(n.tokens)) {
      const [decimals] = await call(p, t, ABI.erc20, 'decimals');
      const item = {address:t, decimals:Number(decimals)};
      if (wallet) { const [balance] = await call(p,t,ABI.erc20,'balanceOf',[wallet]); item.balance = formatUnits(balance,decimals); }
      out.tokens[symbol] = item;
    }
    if (n.aave && wallet) out.aave_account = Array.from(await call(p,n.aave,ABI.aave,'getUserAccountData',[wallet]), String);
    return out;
  } finally { p.destroy(); }
}
export const PERSONAL_MSG_MAX_BYTES = 1536;
export const STANDARD_EIP712_DOMAIN_FIELDS = Object.freeze(['name', 'version', 'chainId', 'verifyingContract', 'salt']);
const UINT64_MAX = (1n << 64n) - 1n;
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;
const SIWE_MARKER = ' wants you to sign in with your Ethereum account:\n';

export function normalizePersonalMessageBytes(message) {
  let bytes;
  if (message instanceof Uint8Array) bytes = Uint8Array.from(message);
  else if (typeof message === 'string') {
    bytes = /^0x([0-9a-fA-F]{2})*$/.test(message) ? getBytes(message) : toUtf8Bytes(message);
  } else throw new Error('Message must be a hex/UTF-8 string or Uint8Array');
  if (bytes.length > PERSONAL_MSG_MAX_BYTES) throw new Error('Message exceeds device limit of ' + PERSONAL_MSG_MAX_BYTES + ' bytes');
  return bytes;
}

export function isSiweMessage(bytes) {
  try {
    const text = toUtf8String(bytes);
    const idx = text.indexOf(SIWE_MARKER);
    return idx > 0 && idx < 128 && !text.slice(0, idx).includes('\n');
  } catch { return false; }
}

export function preparePersonalSignRequest(message) {
  const bytes = normalizePersonalMessageBytes(message);
  const digest = hashMessage(bytes);
  return {
    bytes,
    digest,
    siwe: isSiweMessage(bytes),
    payload: {op: 'personal_sign', message_hex: hexlify(bytes), autonomous: false}
  };
}

export function prepareTypedDataRequest(typedDataInput) {
  const td = typeof typedDataInput === 'string' ? JSON.parse(typedDataInput) : typedDataInput;
  if (!td || typeof td !== 'object' || Array.isArray(td)) throw new Error('Typed data must be a JSON object');
  const {domain, message} = td;
  if (!domain || typeof domain !== 'object' || Array.isArray(domain)) throw new Error('Typed data domain must be an object');
  if (!td.types || typeof td.types !== 'object' || Array.isArray(td.types)) throw new Error('Typed data types must be an object');
  if (!message || typeof message !== 'object' || Array.isArray(message)) throw new Error('Typed data message must be an object');
  const cleanTypes = {};
  for (const [k, v] of Object.entries(td.types)) {
    if (k === 'EIP712Domain') continue;
    cleanTypes[k] = v;
  }
  const primaryType = td.primaryType ?? TypedDataEncoder.getPrimaryType(cleanTypes);
  if (typeof primaryType !== 'string' || !primaryType || primaryType.length > 64 || !PRINTABLE_ASCII.test(primaryType)) {
    throw new Error('Invalid or unsupported EIP-712 primaryType');
  }
  if (!Object.prototype.hasOwnProperty.call(cleanTypes, primaryType)) throw new Error('primaryType not found in types: ' + primaryType);

  const domainSeparator = TypedDataEncoder.hashDomain(domain);
  const structHash = TypedDataEncoder.hashStruct(primaryType, cleanTypes, message);
  const digest = TypedDataEncoder.hash(domain, cleanTypes, message);

  const keys = Object.keys(domain).filter(k => domain[k] !== undefined);
  let domainVerified = keys.length > 0 && keys.every(k => STANDARD_EIP712_DOMAIN_FIELDS.includes(k));
  const payload = {
    op: 'sign_typed_data',
    domain_separator: domainSeparator,
    struct_hash: structHash,
    primary_type: primaryType,
    autonomous: false
  };
  if (domain.name !== undefined) {
    if (typeof domain.name === 'string' && domain.name.length <= 64 && PRINTABLE_ASCII.test(domain.name)) payload.domain_name = domain.name;
    else domainVerified = false;
  }
  if (domain.version !== undefined) {
    if (typeof domain.version === 'string' && domain.version.length <= 32 && PRINTABLE_ASCII.test(domain.version)) payload.domain_version = domain.version;
    else domainVerified = false;
  }
  if (domain.chainId !== undefined) {
    try {
      const cid = BigInt(domain.chainId);
      if (cid >= 0n && cid <= UINT64_MAX) payload.chain_id = cid.toString();
      else domainVerified = false;
    } catch { domainVerified = false; }
  }
  if (domain.verifyingContract !== undefined) {
    try {
      if (typeof domain.verifyingContract === 'string' && /^0x[0-9a-fA-F]{40}$/.test(domain.verifyingContract)) {
        payload.verifying_contract = getAddress(domain.verifyingContract.toLowerCase());
      } else domainVerified = false;
    } catch { domainVerified = false; }
  }
  if (domain.salt !== undefined) {
    if (typeof domain.salt === 'string' && /^0x[0-9a-fA-F]{64}$/.test(domain.salt)) {
      payload.domain_salt = domain.salt.toLowerCase();
    } else domainVerified = false;
  }
  payload.domain_verified = domainVerified;
  return {payload, domain, types: cleanTypes, primaryType, message, domainSeparator, structHash, digest, domainVerified};
}

export async function signPersonalMessage(message, expectedAddress) {
  const prep = preparePersonalSignRequest(message);
  const wallet = expectedAddress ? getAddress(expectedAddress.toLowerCase()) : await walletAddress();
  const signed = await device(prep.payload, 120000);
  if (getAddress(signed.address) !== wallet) throw new Error('Device address changed');
  if (typeof signed.digest !== 'string' || signed.digest.toLowerCase() !== prep.digest.toLowerCase()) {
    throw new Error('Device personal_sign digest mismatch');
  }
  const recovered = verifyMessage(prep.bytes, signed.signature);
  if (getAddress(recovered) !== wallet) throw new Error('Device personal_sign signature recovery mismatch');
  return {address: wallet, signature: signed.signature, digest: prep.digest};
}

export async function signTypedData(typedDataInput, expectedAddress) {
  const prep = prepareTypedDataRequest(typedDataInput);
  const wallet = expectedAddress ? getAddress(expectedAddress.toLowerCase()) : await walletAddress();
  const signed = await device(prep.payload, 120000);
  if (getAddress(signed.address) !== wallet) throw new Error('Device address changed');
  if (typeof signed.digest !== 'string' || signed.digest.toLowerCase() !== prep.digest.toLowerCase()) {
    throw new Error('Device EIP-712 digest mismatch');
  }
  const recovered = verifyTypedData(prep.domain, prep.types, prep.message, signed.signature);
  if (getAddress(recovered) !== wallet) throw new Error('Device EIP-712 signature recovery mismatch');
  return {address: wallet, signature: signed.signature, digest: prep.digest};
}

export async function pools() {
  const n = NETWORKS['11155111'], p = await providerFor('11155111'), out = [];
  try {
    for (const fee of [100,500,3000,10000]) {
      const [pool] = await call(p,n.factory,ABI.factory,'getPool',[n.tokens.USDC,n.tokens.WETH,fee]);
      if (pool === ZeroAddress) { out.push({fee, pool:null}); continue; }
      const [slot, liq, spacing] = await Promise.all([call(p,pool,ABI.pool,'slot0'),call(p,pool,ABI.pool,'liquidity'),call(p,pool,ABI.pool,'tickSpacing')]);
      out.push({fee,pool,sqrtPriceX96:String(slot[0]),tick:Number(slot[1]),liquidity:String(liq[0]),tickSpacing:Number(spacing[0])});
    }
    return out;
  } finally { p.destroy(); }
}
