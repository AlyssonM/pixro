import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {
  NETWORKS, EIP712_TYPES, eip712Domain, encodeParams, formEncode, buildSignedQuery, signAsterV3,
  recoverAsterV3Signer, validateOrder, validateMarginType, validateLeverage, AsterV3Client, parseArgs, runCli, nextNonce, DEFAULT_USER,
} from './aster-v3.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, 'aster-v3.mjs');

// Published demonstration key from the official Aster V3 docs (not a real account).
const DEMO_PK = '0x4fd0a42218f3eae43a6ce26d22544e986139a01e5b34a62db53757ffca81bae1';
const DEMO_SIGNER = '0x21cF8Ae13Bb72632562c6Fff438652Ba1a151bb0';
const DEMO_USER = '0x63DD5aCC6b1aa0f563956C0e534DD30B6dcF7C4e';

// Reference outputs produced by eth_account 0.14 (encode_typed_data + Account.sign_message),
// the same library used by the official docs and demo/aster-code.py.
const VECTORS = {
  docExample: {
    msg: 'symbol=ASTERUSDT&type=LIMIT&side=BUY&timeInForce=GTC&quantity=20&price=0.5&nonce=1748310859508867&signer=0x21cF8Ae13Bb72632562c6Fff438652Ba1a151bb0',
    signature: '798abbc1eb6244bdf530e3890383494679aecf574a0d65cd79ed48b151df2e182cafc9a2b055701c9c0dbc091898f6c3eae29307ca554f3ab97c8b860de35bef1c',
  },
  demoCode: {
    msg: 'symbol=BTCUSDT&type=MARKET&side=BUY&quantity=0.03&asterChain=Testnet&user=0x63DD5aCC6b1aa0f563956C0e534DD30B6dcF7C4e&signer=0x21cF8Ae13Bb72632562c6Fff438652Ba1a151bb0&nonce=1748310859508867',
    signature: '2607f6c8c8ff351678daf0775b1833efb4de62a0f5793e730c5b78da6f3ee47e3d329073b5d88bcf8db262e410efdac21b3dbccfdcf6b2e0dfbdd89b89010cf11c',
  },
  mainnetDomain: {
    msg: 'nonce=1748310859508867&price=50000.0&quantity=0.010&side=BUY&signer=0x21cF8Ae13Bb72632562c6Fff438652Ba1a151bb0&symbol=BTCUSDT&timeInForce=GTC&type=LIMIT&user=0x63DD5aCC6b1aa0f563956C0e534DD30B6dcF7C4e',
    signature: '14063b426ebc81bc7c503e15bf28df4eb56edf01df6750db5cb6378537a7d7ad65cbd03df90e3cfdb27e15087445808ced9ac8f0c658e722aa0ceafe338922751b',
  },
};

test('EIP-712 domain and types match the Aster V3 spec', () => {
  assert.deepEqual(eip712Domain(714), {
    name: 'AsterSignTransaction', version: '1', chainId: 714,
    verifyingContract: '0x0000000000000000000000000000000000000000',
  });
  assert.deepEqual(EIP712_TYPES, {Message: [{name: 'msg', type: 'string'}]});
  assert.equal(NETWORKS.testnet.chainId, 714);
  assert.equal(NETWORKS.testnet.baseUrl, 'https://fapi.asterdex-testnet.com');
  assert.equal(NETWORKS.mainnet.chainId, 1666);
});

test('parameter encoding matches urllib.parse.urlencode and keeps send order', () => {
  assert.equal(encodeParams({symbol: 'ASTERUSDT', type: 'LIMIT', side: 'BUY', timeInForce: 'GTC', quantity: '20', price: '0.5',
    nonce: '1748310859508867', signer: DEMO_SIGNER}), VECTORS.docExample.msg);
  assert.equal(encodeParams({'a b': 'x y', sym: 'A/B', star: '*', tilde: '~', q: "!'()", nonce: '1'}),
    'a+b=x+y&sym=A%2FB&star=%2A&tilde=~&q=%21%27%28%29&nonce=1');
  assert.equal(formEncode('BTCUSDT'), 'BTCUSDT');
  assert.equal(encodeParams({a: '1', skip: undefined, b: false, c: true}), 'a=1&b=false&c=true');
  assert.throws(() => encodeParams({signature: 'abc'}), /signature/);
});

test('buildSignedQuery appends nonce, user and signer after business params', () => {
  const q = buildSignedQuery({symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', timeInForce: 'GTC', quantity: '0.01', price: '50000'},
    {nonce: '1748310859508867', user: DEMO_USER.toLowerCase(), signer: DEMO_SIGNER});
  assert.equal(q, 'symbol=BTCUSDT&side=BUY&type=LIMIT&timeInForce=GTC&quantity=0.01&price=50000&nonce=1748310859508867&user=' + DEMO_USER + '&signer=' + DEMO_SIGNER);
  // caller-supplied auth fields are ignored and replaced
  const q2 = buildSignedQuery({symbol: 'ETHUSDT', nonce: '1', signer: '0x0', signature: 'ff', user: '0x0'},
    {nonce: '42', user: DEMO_USER, signer: DEMO_SIGNER});
  assert.equal(q2, 'symbol=ETHUSDT&nonce=42&user=' + DEMO_USER + '&signer=' + DEMO_SIGNER);
});

test('signatures match eth_account reference vectors and recover the signer', async () => {
  const s1 = await signAsterV3(DEMO_PK, VECTORS.docExample.msg, 714);
  assert.equal(s1, VECTORS.docExample.signature);
  assert.match(s1, /^[0-9a-f]{130}$/);
  assert.equal(recoverAsterV3Signer(VECTORS.docExample.msg, s1, 714), DEMO_SIGNER);

  const demoMsg = encodeParams({symbol: 'BTCUSDT', type: 'MARKET', side: 'BUY', quantity: '0.03', asterChain: 'Testnet',
    user: DEMO_USER, signer: DEMO_SIGNER, nonce: '1748310859508867'});
  assert.equal(demoMsg, VECTORS.demoCode.msg);
  assert.equal(await signAsterV3(DEMO_PK, demoMsg, 714), VECTORS.demoCode.signature);

  assert.equal(await signAsterV3(DEMO_PK, VECTORS.mainnetDomain.msg, 1666), VECTORS.mainnetDomain.signature);
  // wrong domain chain id does not recover the signer
  assert.notEqual(recoverAsterV3Signer(VECTORS.mainnetDomain.msg, VECTORS.mainnetDomain.signature, 714), DEMO_SIGNER);
  // key without 0x prefix works too
  assert.equal(await signAsterV3(DEMO_PK.slice(2), VECTORS.docExample.msg, 714), VECTORS.docExample.signature);
});

test('nonce is microsecond-scale and strictly increasing within a second', () => {
  const a = nextNonce(1_800_000_000_100);
  const b = nextNonce(1_800_000_000_100);
  const c = nextNonce(1_800_000_001_000);
  assert.equal(a, '1800000000000000');
  assert.equal(b, '1800000000000001');
  assert.equal(c, '1800000001000000');
});

test('order validation rejects unsafe or malformed orders', () => {
  assert.deepEqual(validateOrder({symbol: 'btcusdt', side: 'buy', type: 'limit', quantity: '0.001', price: '50000'}),
    {symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', quantity: '0.001', timeInForce: 'GTC', price: '50000'});
  assert.deepEqual(validateOrder({symbol: 'BTCUSDT', side: 'SELL', type: 'MARKET', quantity: '0.002', reduceOnly: 'TRUE'}),
    {symbol: 'BTCUSDT', side: 'SELL', type: 'MARKET', quantity: '0.002', reduceOnly: 'true'});
  assert.throws(() => validateOrder({symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', quantity: '0.001'}), /price/);
  assert.throws(() => validateOrder({symbol: 'BTCUSDT', side: 'HOLD', type: 'MARKET', quantity: '1'}), /side/);
  assert.throws(() => validateOrder({symbol: 'BTCUSDT', side: 'BUY', type: 'TRAILING_STOP_MARKET', quantity: '1'}), /type/);
  assert.throws(() => validateOrder({symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: '-1'}), /quantity/);
  assert.throws(() => validateOrder({symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: '1e-3'}), /quantity/);
  assert.throws(() => validateOrder({symbol: 'BTC USDT', side: 'BUY', type: 'MARKET', quantity: '1'}), /symbol/);
  assert.throws(() => validateOrder({symbol: 'BTCUSDT', side: 'BUY', type: 'MARKET', quantity: '1', price: '5'}), /MARKET/);
  assert.throws(() => validateOrder({symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', quantity: '1', price: '5', timeInForce: 'DAY'}), /timeInForce/);
});

function fakeFetch(calls, response = {status: 200, body: '{"ok":true}'}) {
  return async (url, init) => {
    calls.push({url, ...init});
    return {ok: response.status < 400, status: response.status, text: async () => response.body};
  };
}

test('client refuses a key that does not match the saved agent address', () => {
  assert.throws(() => new AsterV3Client({privateKey: DEMO_PK, user: DEMO_USER, signer: DEMO_USER}), /does not match/);
  const c = new AsterV3Client({privateKey: DEMO_PK, signer: DEMO_SIGNER, user: DEMO_USER});
  assert.equal(c.signer, DEMO_SIGNER);
  assert.equal(c.network.baseUrl, 'https://fapi.asterdex-testnet.com');
});

test('signed GET goes to the query string and POST/DELETE to the form body', async () => {
  const calls = [];
  const c = new AsterV3Client({privateKey: DEMO_PK, user: DEMO_USER, fetchImpl: fakeFetch(calls)});
  await c.balance();
  await c.placeOrder({symbol: 'BTCUSDT', side: 'BUY', type: 'LIMIT', quantity: '0.001', price: '50000'});
  await c.cancelAll('BTCUSDT');
  assert.equal(calls.length, 3);

  const get = new URL(calls[0].url);
  assert.equal(calls[0].method, 'GET');
  assert.equal(get.origin + get.pathname, 'https://fapi.asterdex-testnet.com/fapi/v3/balance');
  const getParams = get.search.slice(1);
  const getSigned = getParams.slice(0, getParams.lastIndexOf('&signature='));
  const getSig = getParams.slice(getParams.lastIndexOf('&signature=') + 11);
  assert.match(getSigned, /^nonce=\d{16}&user=0x63DD5aCC6b1aa0f563956C0e534DD30B6dcF7C4e&signer=0x21cF8Ae13Bb72632562c6Fff438652Ba1a151bb0$/);
  assert.equal(recoverAsterV3Signer(getSigned, getSig, 714), DEMO_SIGNER);

  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].url, 'https://fapi.asterdex-testnet.com/fapi/v3/order');
  assert.equal(calls[1].headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.match(calls[1].body, /^symbol=BTCUSDT&side=BUY&type=LIMIT&quantity=0\.001&timeInForce=GTC&price=50000&nonce=\d+&user=/);
  const bodySigned = calls[1].body.slice(0, calls[1].body.lastIndexOf('&signature='));
  assert.equal(recoverAsterV3Signer(bodySigned, calls[1].body.slice(bodySigned.length + 11), 714), DEMO_SIGNER);

  assert.equal(calls[2].method, 'DELETE');
  assert.equal(calls[2].url, 'https://fapi.asterdex-testnet.com/fapi/v3/allOpenOrders');
  assert.match(calls[2].body, /^symbol=BTCUSDT&nonce=\d+&user=/);

  for (const call of calls) assert.ok(!JSON.stringify(call).includes(DEMO_PK.slice(2)), 'private key leaked into request');
});

test('order --dry-run formats the signed payload and sends nothing', async () => {
  let out = '';
  let err = '';
  const calls = [];
  const code = await runCli(['order', '--symbol', 'BTCUSDT', '--side', 'BUY', '--type', 'LIMIT', '--quantity', '0.001', '--price', '50000', '--dry-run', '--user', DEMO_USER], {
    stdout: {write: s => { out += s; }}, stderr: {write: s => { err += s; }},
    env: {ASTER_AGENT_PRIVATE_KEY: DEMO_PK, ASTER_AGENT_PROFILE_DIR: path.join(here, 'does-not-exist')},
    fetchImpl: fakeFetch(calls),
  });
  assert.equal(code, 0, err);
  assert.equal(calls.length, 0);
  const payload = JSON.parse(out);
  assert.equal(payload.dryRun, true);
  assert.equal(payload.sent, false);
  assert.equal(payload.method, 'POST');
  assert.equal(payload.url, 'https://fapi.asterdex-testnet.com/fapi/v3/order');
  assert.equal(payload.chainId, 714);
  assert.equal(payload.signer, DEMO_SIGNER);
  assert.equal(recoverAsterV3Signer(payload.paramString, payload.signature, 714), DEMO_SIGNER);
  assert.ok(!out.includes(DEMO_PK.slice(2)));
});

test('CLI dry-run rejects invalid orders and never echoes the key', () => {
  const r = spawnSync(process.execPath, [cli, 'order', '--symbol', 'BTCUSDT', '--side', 'BUY', '--type', 'LIMIT', '--quantity', '0.001', '--dry-run'], {
    encoding: 'utf8', env: {...process.env, PIXRO_ADDRESS: DEMO_USER, ASTER_AGENT_PRIVATE_KEY: DEMO_PK, ASTER_AGENT_PROFILE_DIR: path.join(here, 'does-not-exist')},
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /price/);
  assert.equal(r.stdout, '');
  assert.ok(!(r.stdout + r.stderr).includes(DEMO_PK.slice(2)));

  const missing = spawnSync(process.execPath, [cli, 'balance'], {
    encoding: 'utf8', env: {...process.env, PIXRO_ADDRESS: DEMO_USER, ASTER_AGENT_PRIVATE_KEY: '', ASTER_AGENT_PROFILE_DIR: path.join(here, 'does-not-exist')},
  });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /ASTER_AGENT_PRIVATE_KEY/);
});

test('derive-address reads the key from stdin and prints only the address', () => {
  const r = spawnSync(process.execPath, [cli, 'derive-address'], {encoding: 'utf8', input: DEMO_PK + '\n'});
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), DEMO_SIGNER);
  const bad = spawnSync(process.execPath, [cli, 'derive-address'], {encoding: 'utf8', input: 'not-a-key\n'});
  assert.equal(bad.status, 1);
  assert.ok(!bad.stderr.includes('not-a-key'));
});

test('parseArgs handles --flag value, --flag=value and switches', () => {
  assert.deepEqual(parseArgs(['order', '--symbol', 'BTCUSDT', '--dry-run', '--time-in-force=GTC']),
    {_: ['order'], symbol: 'BTCUSDT', dryRun: true, timeInForce: 'GTC'});
});

test('STOP_MARKET reduceOnly auto-populates Aster UI TP/SL fields (GTE_GTC, MARK_PRICE, priceProtect, web_..._x)', () => {
  const sl = validateOrder({symbol: 'ethusdt', side: 'sell', type: 'stop_market', quantity: '0.100', stopPrice: '1573.50',
    reduceOnly: 'true', workingType: 'mark_price', priceProtect: 'TRUE'});
  assert.match(sl.newClientOrderId, /^web_[0-9a-f]{18}_x$/);
  const {newClientOrderId: _id, ...rest} = sl;
  assert.deepEqual(rest, {symbol: 'ETHUSDT', side: 'SELL', type: 'STOP_MARKET', quantity: '0.100', stopPrice: '1573.50', reduceOnly: 'true',
    workingType: 'MARK_PRICE', priceProtect: 'true', timeInForce: 'GTE_GTC'});
  // non-reduceOnly STOP_MARKET still forwards explicit timeInForce without injecting web_..._x
  const plain = validateOrder({symbol: 'ETHUSDT', side: 'SELL', type: 'STOP_MARKET', quantity: '0.1', stopPrice: '1573.5', timeInForce: 'gte_gtc'});
  assert.equal(plain.timeInForce, 'GTE_GTC');
  assert.equal(plain.newClientOrderId, undefined);
});

test('TAKE_PROFIT_MARKET supports closePosition=true without quantity', () => {
  assert.deepEqual(validateOrder({symbol: 'ETHUSDT', side: 'SELL', type: 'TAKE_PROFIT_MARKET', stopPrice: '1582.50',
    closePosition: 'true', workingType: 'CONTRACT_PRICE', priceProtect: 'false'}),
    {symbol: 'ETHUSDT', side: 'SELL', type: 'TAKE_PROFIT_MARKET', stopPrice: '1582.50', closePosition: 'true',
      workingType: 'CONTRACT_PRICE', priceProtect: 'false'});
  assert.deepEqual(validateOrder({symbol: 'ETHUSDT', side: 'SELL', type: 'TAKE_PROFIT_MARKET', quantity: '0.1', stopPrice: '1582.50'}),
    {symbol: 'ETHUSDT', side: 'SELL', type: 'TAKE_PROFIT_MARKET', quantity: '0.1', stopPrice: '1582.50'});
});

test('STOP and TAKE_PROFIT require both price and stopPrice', () => {
  assert.deepEqual(validateOrder({symbol: 'ETHUSDT', side: 'SELL', type: 'STOP', quantity: '0.1', price: '1573.00', stopPrice: '1573.50', reduceOnly: 'true'}),
    {symbol: 'ETHUSDT', side: 'SELL', type: 'STOP', quantity: '0.1', timeInForce: 'GTC', price: '1573.00', stopPrice: '1573.50', reduceOnly: 'true'});
  assert.deepEqual(validateOrder({symbol: 'ETHUSDT', side: 'SELL', type: 'take_profit', quantity: '0.1', price: '1582.50', stopPrice: '1582.00'}),
    {symbol: 'ETHUSDT', side: 'SELL', type: 'TAKE_PROFIT', quantity: '0.1', timeInForce: 'GTC', price: '1582.50', stopPrice: '1582.00'});
  assert.throws(() => validateOrder({symbol: 'ETHUSDT', side: 'SELL', type: 'STOP', quantity: '0.1', stopPrice: '1573.50'}), /price/);
  assert.throws(() => validateOrder({symbol: 'ETHUSDT', side: 'SELL', type: 'TAKE_PROFIT', quantity: '0.1', price: '1582.50'}), /stopPrice/);
});

test('stop order validation rejects missing or invalid stop parameters', () => {
  assert.throws(() => validateOrder({symbol: 'ETHUSDT', side: 'SELL', type: 'STOP_MARKET', quantity: '0.1'}), /stopPrice/);
  assert.throws(() => validateOrder({symbol: 'ETHUSDT', side: 'SELL', type: 'TAKE_PROFIT_MARKET', quantity: '0.1', stopPrice: '-1'}), /stopPrice/);
  assert.throws(() => validateOrder({symbol: 'ETHUSDT', side: 'SELL', type: 'STOP_MARKET', quantity: '0.1', stopPrice: '1573.5', price: '1570'}), /price/);
  assert.throws(() => validateOrder({symbol: 'ETHUSDT', side: 'SELL', type: 'STOP_MARKET', stopPrice: '1573.5'}), /quantity/);
  assert.throws(() => validateOrder({symbol: 'ETHUSDT', side: 'SELL', type: 'STOP_MARKET', stopPrice: '1573.5', closePosition: 'true', quantity: '0.1'}), /quantity/);
  assert.throws(() => validateOrder({symbol: 'ETHUSDT', side: 'SELL', type: 'STOP_MARKET', quantity: '0.1', stopPrice: '1573.5', closePosition: 'true', reduceOnly: 'true'}), /reduceOnly/);
  assert.throws(() => validateOrder({symbol: 'ETHUSDT', side: 'SELL', type: 'STOP', quantity: '0.1', price: '1', stopPrice: '2', closePosition: 'true'}), /closePosition/);
  assert.throws(() => validateOrder({symbol: 'ETHUSDT', side: 'SELL', type: 'STOP_MARKET', quantity: '0.1', stopPrice: '1573.5', workingType: 'INDEX'}), /workingType/);
  assert.throws(() => validateOrder({symbol: 'ETHUSDT', side: 'SELL', type: 'STOP_MARKET', quantity: '0.1', stopPrice: '1573.5', priceProtect: 'yes'}), /priceProtect/);
  assert.throws(() => validateOrder({symbol: 'ETHUSDT', side: 'BUY', type: 'MARKET', quantity: '0.1', stopPrice: '1573.5'}), /stopPrice/);
  assert.throws(() => validateOrder({symbol: 'ETHUSDT', side: 'BUY', type: 'LIMIT', quantity: '0.1', price: '1500', workingType: 'MARK_PRICE'}), /workingType/);
});

test('CLI dry-run signs a STOP_MARKET order with the stop flags and sends nothing', async () => {
  let out = '';
  let err = '';
  const calls = [];
  const code = await runCli(['order', '--symbol', 'ETHUSDT', '--side', 'SELL', '--type', 'STOP_MARKET', '--quantity', '0.100',
    '--stop-price', '1573.50', '--reduce-only', 'true', '--working-type', 'MARK_PRICE', '--price-protect', 'true', '--dry-run', '--user', DEMO_USER], {
    stdout: {write: s => { out += s; }}, stderr: {write: s => { err += s; }},
    env: {ASTER_AGENT_PRIVATE_KEY: DEMO_PK, ASTER_AGENT_PROFILE_DIR: path.join(here, 'does-not-exist')},
    fetchImpl: fakeFetch(calls),
  });
  assert.equal(code, 0, err);
  assert.equal(calls.length, 0);
  const payload = JSON.parse(out);
  assert.match(payload.paramString, /^symbol=ETHUSDT&side=SELL&type=STOP_MARKET&quantity=0\.100&stopPrice=1573\.50&reduceOnly=true&workingType=MARK_PRICE&priceProtect=true&timeInForce=GTE_GTC&newClientOrderId=web_[0-9a-f]{18}_x&nonce=\d+&user=/);
  assert.equal(recoverAsterV3Signer(payload.paramString, payload.signature, 714), DEMO_SIGNER);
  assert.ok(!out.includes(DEMO_PK.slice(2)));

  const missing = spawnSync(process.execPath, [cli, 'order', '--symbol', 'ETHUSDT', '--side', 'SELL', '--type', 'STOP_MARKET', '--quantity', '0.100', '--dry-run'], {
    encoding: 'utf8', env: {...process.env, PIXRO_ADDRESS: DEMO_USER, ASTER_AGENT_PRIVATE_KEY: DEMO_PK, ASTER_AGENT_PROFILE_DIR: path.join(here, 'does-not-exist')},
  });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /stopPrice/);
});

test('margin-type and leverage validation accept only valid values', () => {
  assert.deepEqual(validateMarginType('ethusdt', 'isolated'), {symbol: 'ETHUSDT', marginType: 'ISOLATED'});
  assert.deepEqual(validateMarginType('BTCUSDT', 'CROSSED'), {symbol: 'BTCUSDT', marginType: 'CROSSED'});
  assert.throws(() => validateMarginType('ETHUSDT', 'CROSS'), /marginType/);
  assert.throws(() => validateMarginType('ETHUSDT', ''), /marginType/);
  assert.throws(() => validateMarginType('', 'ISOLATED'), /symbol/);
  assert.deepEqual(validateLeverage('ethusdt', '10'), {symbol: 'ETHUSDT', leverage: '10'});
  assert.deepEqual(validateLeverage('ETHUSDT', 5), {symbol: 'ETHUSDT', leverage: '5'});
  for (const bad of ['0', '126', '1.5', '-3', 'abc', '']) assert.throws(() => validateLeverage('ETHUSDT', bad), /leverage/);
});

test('margin-type and leverage POST signed requests to the V3 endpoints', async () => {
  const calls = [];
  const c = new AsterV3Client({privateKey: DEMO_PK, user: DEMO_USER, fetchImpl: fakeFetch(calls)});
  await c.changeMarginType('ETHUSDT', 'ISOLATED');
  await c.changeLeverage('ETHUSDT', '10');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, 'https://fapi.asterdex-testnet.com/fapi/v3/marginType');
  assert.match(calls[0].body, /^symbol=ETHUSDT&marginType=ISOLATED&nonce=\d+&user=/);
  assert.equal(calls[1].method, 'POST');
  assert.equal(calls[1].url, 'https://fapi.asterdex-testnet.com/fapi/v3/leverage');
  assert.match(calls[1].body, /^symbol=ETHUSDT&leverage=10&nonce=\d+&user=/);
  for (const call of calls) {
    const signed = call.body.slice(0, call.body.lastIndexOf('&signature='));
    assert.equal(recoverAsterV3Signer(signed, call.body.slice(signed.length + 11), 714), DEMO_SIGNER);
    assert.ok(!JSON.stringify(call).includes(DEMO_PK.slice(2)), 'private key leaked into request');
  }
  await assert.rejects(async () => c.changeMarginType('ETHUSDT', 'CROSS'), /marginType/);
  await assert.rejects(async () => c.changeLeverage('ETHUSDT', '0'), /leverage/);
  assert.equal(calls.length, 2);
});

test('CLI margin-type and leverage --dry-run sign without sending', async () => {
  for (const [argv, pathname, expected] of [
    [['margin-type', '--symbol', 'ETHUSDT', '--margin-type', 'ISOLATED'], '/fapi/v3/marginType', {symbol: 'ETHUSDT', marginType: 'ISOLATED'}],
    [['leverage', '--symbol', 'ETHUSDT', '--leverage', '10'], '/fapi/v3/leverage', {symbol: 'ETHUSDT', leverage: '10'}],
  ]) {
    let out = '';
    let err = '';
    const calls = [];
    const code = await runCli([...argv, '--dry-run', '--user', DEMO_USER], {
      stdout: {write: s => { out += s; }}, stderr: {write: s => { err += s; }},
      env: {ASTER_AGENT_PRIVATE_KEY: DEMO_PK, ASTER_AGENT_PROFILE_DIR: path.join(here, 'does-not-exist')},
      fetchImpl: fakeFetch(calls),
    });
    assert.equal(code, 0, err);
    assert.equal(calls.length, 0);
    const payload = JSON.parse(out);
    assert.equal(payload.path, pathname);
    assert.deepEqual(payload.params, expected);
    assert.equal(recoverAsterV3Signer(payload.paramString, payload.signature, 714), DEMO_SIGNER);
    assert.ok(!out.includes(DEMO_PK.slice(2)));
  }
  const bad = spawnSync(process.execPath, [cli, 'margin-type', '--symbol', 'ETHUSDT', '--margin-type', 'CROSS', '--dry-run'], {
    encoding: 'utf8', env: {...process.env, PIXRO_ADDRESS: DEMO_USER, ASTER_AGENT_PRIVATE_KEY: DEMO_PK, ASTER_AGENT_PROFILE_DIR: path.join(here, 'does-not-exist')},
  });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /marginType/);
});
