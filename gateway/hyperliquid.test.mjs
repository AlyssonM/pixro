import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeMsgpack, actionHash, l1TypedData, signL1Action, recoverL1Signer,
  buildApproveAgentAction, buildUsdClassTransferAction, userSignedTypedData, signUserSignedAction, recoverUserSignedSigner,
  roundPerpPrice, roundSize, computeRiskReward, updateLeverageAction, orderAction, cancelAction,
  planOpenPosition, runCli, addressFromPrivateKey,
} from './hyperliquid.mjs';

// Deterministic test key (not a real account). Reference values produced by Python msgpack 1.2.x and
// eth_account 0.14 following hyperliquid-python-sdk signing.py.
const TEST_PK = '0x' + '11'.repeat(32);
const TEST_ADDR = '0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A';
const NONCE = 1700000000000;

const ORDER = {type: 'order', orders: [
  {a: 0, b: true, p: '50000', s: '0.001', r: false, t: {limit: {tif: 'Gtc'}}},
  {a: 0, b: false, p: '54000', s: '0.001', r: true, t: {trigger: {isMarket: true, triggerPx: '55000', tpsl: 'tp'}}},
  {a: 0, b: false, p: '45000', s: '0.001', r: true, t: {trigger: {isMarket: true, triggerPx: '44000', tpsl: 'sl'}}},
], grouping: 'normalTpsl'};
const LEV = {type: 'updateLeverage', asset: 3, isCross: false, leverage: 5};
const CANCEL = {type: 'cancel', cancels: [{a: 1, o: 123456789012}]};

const pad = (hex) => '0x' + hex.replace(/^0x/, '').padStart(64, '0');

test('canonical msgpack matches Python msgpack byte for byte', () => {
  assert.equal(encodeMsgpack(ORDER).toString('hex'),
    '83a474797065a56f72646572a66f72646572739386a16100a162c3a170a53530303030a173a5302e303031a172c2a17481a56c696d697481a3746966a347746386a16100a162c2a170a53534303030a173a5302e303031a172c3a17481a77472696767657283a869734d61726b6574c3a9747269676765725078a53535303030a47470736ca2747086a16100a162c2a170a53435303030a173a5302e303031a172c3a17481a77472696767657283a869734d61726b6574c3a9747269676765725078a53434303030a47470736ca2736ca867726f7570696e67aa6e6f726d616c5470736c');
  assert.equal(encodeMsgpack(CANCEL).toString('hex'), '82a474797065a663616e63656ca763616e63656c739182a16101a16fcf0000001cbe991a14');
  assert.equal(encodeMsgpack(LEV).toString('hex'), '84a474797065ae7570646174654c65766572616765a5617373657403a7697343726f7373c2a86c6576657261676505');
  assert.equal(encodeMsgpack([0, 127, 128, 255, 256, 65535, 65536, 2 ** 32, 2n ** 64n - 1n, -1, -32, -33, -128, -129, -32768, -32769]).toString('hex'),
    'dc0010007fcc80ccffcd0100cdffffce00010000cf0000000100000000cfffffffffffffffffffe0d0dfd080d1ff7fd18000d2ffff7fff');
  assert.equal(encodeMsgpack('x'.repeat(31)).toString('hex').slice(0, 2), 'bf');
  assert.equal(encodeMsgpack('x'.repeat(32)).toString('hex').slice(0, 4), 'd920');
  assert.equal(encodeMsgpack('x'.repeat(256)).toString('hex').slice(0, 6), 'da0100');
  assert.equal(encodeMsgpack(Array.from({length: 16}, (_, i) => i)).toString('hex').slice(0, 4), 'dc00');
  assert.equal(encodeMsgpack(Array.from({length: 17}, (_, i) => i)).toString('hex').slice(0, 6), 'dc0011');
});

test('actionHash matches the SDK (msgpack + nonce u64 BE + 0x00)', () => {
  assert.equal(actionHash(ORDER, NONCE), '0xe5c0fa7c3419011cea1d929912ebcb4a93f0360b27b61eae02df4a52947808e5');
  assert.equal(actionHash(LEV, NONCE), '0xe0e71104b213d25aa5fe52c6ad18787906ecaf63392ecb80ccfc9a9f8bcc97bb');
  assert.equal(actionHash(CANCEL, NONCE), '0x008419ea549997688b36c2c22d8ad81a20876ffd37677516c24f2dc954959ada');
  const td = l1TypedData(ORDER, NONCE);
  assert.deepEqual(td.domain, {name: 'Exchange', version: '1', chainId: 1337, verifyingContract: '0x0000000000000000000000000000000000000000'});
  assert.equal(td.primaryType, 'Agent');
  assert.equal(td.message.source, 'a');
  assert.equal(l1TypedData(ORDER, NONCE, {isMainnet: false}).message.source, 'b');
});

test('L1 signatures match eth_account and recover the agent', async () => {
  assert.equal(addressFromPrivateKey(TEST_PK), TEST_ADDR);
  const cases = [
    [ORDER, 'b81a0f1e6e582f98b4d27ab267df1070da9c9da9fef26704623e0375d61871b', '46f6e321303a063cb5166d2373679761802f969028657c2a3e6d5a6854eba71b', 27],
    [LEV, '169a491f8a8f71af3c9274e458ef96d2266b19eb022ec31f3da73d25bb70f49b', '4fc1bbf321be5f212dccb6865a6398d2155258e5dcb7c8d1d8ca6f24f88e6228', 27],
    [CANCEL, '78a04bdf11e884fdf49a04e37d212ea6813411db4fee84b23b7ed2b712c4b34a', '35bcc61eba3d920bcd929efe2174924a06251455404fe881c67b77758857bd8b', 27],
  ];
  for (const [action, r, s, v] of cases) {
    const sig = await signL1Action(TEST_PK, action, NONCE);
    assert.deepEqual(sig, {r: pad(r), s: pad(s), v});
    assert.equal(recoverL1Signer(action, NONCE, sig), TEST_ADDR);
    // a different nonce must not recover the same signer
    assert.notEqual(recoverL1Signer(action, NONCE + 1, sig), TEST_ADDR);
  }
});

test('approveAgent typed data and signature match the spec', async () => {
  const address = '0x1234567890abcdef1234567890abcdef12345678';
  assert.equal(buildApproveAgentAction(address, NONCE).agentName, 'PixroAgent');
  // The existing interoperability vector signs this specific agent name.
  const action = buildApproveAgentAction(address, NONCE, {agentName: 'RayAgent'});
  assert.deepEqual(action, {
    type: 'approveAgent', signatureChainId: '0xa4b1', hyperliquidChain: 'Mainnet',
    agentAddress: '0x1234567890AbcdEF1234567890aBcdef12345678', agentName: 'RayAgent', nonce: NONCE,
  });
  const td = userSignedTypedData(action);
  assert.deepEqual(td.domain, {name: 'HyperliquidSignTransaction', version: '1', chainId: 42161,
    verifyingContract: '0x0000000000000000000000000000000000000000'});
  assert.equal(td.primaryType, 'HyperliquidTransaction:ApproveAgent');
  assert.deepEqual(td.types['HyperliquidTransaction:ApproveAgent'], [
    {name: 'hyperliquidChain', type: 'string'}, {name: 'agentAddress', type: 'address'},
    {name: 'agentName', type: 'string'}, {name: 'nonce', type: 'uint64'},
  ]);
  assert.equal(td.message.type, undefined);
  const sig = await signUserSignedAction(TEST_PK, action);
  assert.deepEqual(sig, {
    r: pad('eb0b79603c7a530f07fd991efd567a227246159e95c36faed5fb7829af311891'),
    s: pad('6ec653dc2ed00e3b14f304007eda4e3262b4aeface5740edff1cc2471d7539aa'), v: 28,
  });
  assert.equal(recoverUserSignedSigner(action, sig), TEST_ADDR);
});

test('usdClassTransfer typed data and signature match the spec', async () => {
  const action = buildUsdClassTransferAction('3.97', true, NONCE);
  assert.deepEqual(action, {type: 'usdClassTransfer', signatureChainId: '0xa4b1', hyperliquidChain: 'Mainnet',
    amount: '3.97', toPerp: true, nonce: NONCE});
  const td = userSignedTypedData(action);
  assert.equal(td.primaryType, 'HyperliquidTransaction:UsdClassTransfer');
  assert.equal(td.domain.chainId, 42161);
  assert.deepEqual(td.types['HyperliquidTransaction:UsdClassTransfer'].map(f => f.name), ['hyperliquidChain', 'amount', 'toPerp', 'nonce']);
  const sig = await signUserSignedAction(TEST_PK, action);
  assert.deepEqual(sig, {
    r: pad('ea9a26beae81e3e557635401dd829b5df73fb508c335a6358cae6cff33e4016e'),
    s: pad('3f842e2d294b4d6c8990cbb0fd523184c40737784f987e2b5fbb4aa24e66d865'), v: 27,
  });
  assert.equal(recoverUserSignedSigner(action, sig), TEST_ADDR);
  assert.equal(buildUsdClassTransferAction('1.50', false, NONCE).toPerp, false);
});

test('perp price and size rounding follow tick / lot rules', () => {
  assert.equal(roundPerpPrice('1234.56', 5), '1234.6'); // 5 significant figures
  assert.equal(roundPerpPrice('1234.5', 5), '1234.5');
  assert.equal(roundPerpPrice('97234.56', 5), '97235'); // max 6 - 5 = 1 decimal
  assert.equal(roundPerpPrice('3500.123', 4), '3500.1');
  assert.equal(roundPerpPrice('0.012345', 1), '0.01235');
  assert.equal(roundPerpPrice('123456.7', 5), '123457'); // integers always allowed
  assert.equal(roundPerpPrice('50000.0', 5), '50000');
  assert.equal(roundSize('0.0012345', 5), '0.00123');
  assert.equal(roundSize('1.6', 0), '2');
  assert.equal(roundSize('0.12345', 4), '0.1235');
});

test('isolated margin is enforced', () => {
  assert.deepEqual(updateLeverageAction(3, 5), {type: 'updateLeverage', asset: 3, isCross: false, leverage: 5});
  assert.throws(() => updateLeverageAction(3, 5, {isCross: true}), /ISOLATED/);
  assert.throws(() => updateLeverageAction(3, 0), /leverage/);
  assert.throws(() => orderAction([], 'weird'), /grouping/);
  assert.deepEqual(cancelAction(1, '42'), {type: 'cancel', cancels: [{a: 1, o: 42}]});
});

test('R:R math and direction checks', () => {
  const long = computeRiskReward({side: 'buy', entry: '100', sl: '95', tp: '115', size: '2', leverage: 5});
  assert.equal(long.notionalUsd, '200');
  assert.equal(long.marginUsd, '40');
  assert.equal(long.riskUsd, '10');
  assert.equal(long.riskPct, 5);
  assert.equal(long.rewardUsd, '30');
  assert.equal(long.rewardPct, 15);
  assert.equal(long.riskRewardRatio, 3);
  assert.equal(long.marginMode, 'ISOLATED');
  const short = computeRiskReward({side: 'sell', entry: '100', sl: '104', tp: '90', size: '1', leverage: 2});
  assert.equal(short.riskUsd, '4');
  assert.equal(short.rewardUsd, '10');
  assert.equal(short.riskRewardRatio, 2.5);
  assert.throws(() => computeRiskReward({side: 'buy', entry: '100', sl: '101', tp: '115', size: '1', leverage: 1}), /stop loss/);
  assert.throws(() => computeRiskReward({side: 'sell', entry: '100', sl: '104', tp: '101', size: '1', leverage: 1}), /take profit/);
});

function fakeClient() {
  return {
    async assetInfo(coin) {
      if (String(coin).toUpperCase() !== 'BTC') throw new Error('unknown');
      return {asset: 0, name: 'BTC', szDecimals: 5, maxLeverage: 40, onlyIsolated: false};
    },
    async info(body) {
      if (body.type === 'allMids') return {BTC: '90000.0'};
      throw new Error('unexpected ' + body.type);
    },
  };
}

async function cli(args) {
  let out = '';
  let err = '';
  const code = await runCli(args, {
    stdout: {write: s => { out += s; }},
    stderr: {write: s => { err += s; }},
    env: {PIXRO_ADDRESS: TEST_ADDR},
  });
  return {code, out, err};
}

test('open-position requires TP and SL and isolated margin', async () => {
  const {planOpenPosition: plan} = await import('./hyperliquid.mjs');
  const c = fakeClient();
  await assert.rejects(plan(c, {coin: 'BTC', side: 'buy', size: '0.001', leverage: 3, tp: '95000'}), /Stop loss/);
  await assert.rejects(plan(c, {coin: 'BTC', side: 'buy', size: '0.001', leverage: 3, sl: '85000'}), /Take profit/);
  await assert.rejects(plan(c, {coin: 'BTC', side: 'buy', size: '0.001', leverage: 3, sl: '85000', tp: '95000', marginMode: 'cross'}), /ISOLATED/);
  await assert.rejects(plan(c, {coin: 'BTC', side: 'buy', size: '0.001', leverage: 50, sl: '85000', tp: '95000'}), /maximum/);
  await assert.rejects(plan(c, {coin: 'BTC', side: 'buy', size: '0.001', leverage: 3, sl: '95000', tp: '99000'}), /stop loss/);

  const p = await plan(c, {coin: 'btc', side: 'long', size: '0.001', leverage: 3, sl: '85000', tp: '99000', market: true});
  assert.equal(p.actions.updateLeverage.isCross, false);
  assert.equal(p.actions.order.grouping, 'normalTpsl');
  assert.equal(p.actions.order.orders.length, 3);
  const [entry, tp, sl] = p.actions.order.orders;
  assert.equal(entry.t.limit.tif, 'Ioc');
  assert.equal(entry.b, true);
  assert.equal(entry.p, '94500'); // 90000 * 1.05
  assert.equal(tp.t.trigger.tpsl, 'tp');
  assert.equal(sl.t.trigger.tpsl, 'sl');
  assert.equal(tp.r, true);
  assert.equal(sl.r, true);
  assert.equal(tp.b, false);
  assert.equal(p.riskReward.entry, '90000');
  assert.equal(p.riskReward.riskRewardRatio, 1.8);

  const lim = await plan(c, {coin: 'BTC', side: 'sell', size: '0.001', leverage: 2, sl: '92000', tp: '85000', entry: '90000'});
  assert.equal(lim.actions.order.orders[0].t.limit.tif, 'Gtc');
  assert.equal(lim.actions.order.orders[0].b, false);
  assert.equal(lim.actions.order.orders[1].b, true);
});

test('CLI rejects open-position without SL/TP before any network write', async () => {
  const r = await cli(['open-position', '--coin', 'BTC', '--side', 'buy', '--size', '0.001', '--leverage', '3', '--dry-run']);
  assert.equal(r.code, 1);
  assert.match(r.err, /Stop loss/);
});

test('approve-agent and transfer-class default to dry-run and never call the bridge', async () => {
  let called = false;
  const fetchImpl = async () => { called = true; throw new Error('network'); };
  let out = '';
  const code = await runCli(['approve-agent', '--agent-address', TEST_ADDR], {
    stdout: {write: s => { out += s; }}, stderr: {write: () => {}}, env: {PIXRO_ADDRESS: TEST_ADDR}, fetchImpl,
  });
  assert.equal(code, 0);
  assert.equal(called, false);
  const parsed = JSON.parse(out);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.action.type, 'approveAgent');
  assert.equal(parsed.typedData.domain.chainId, 42161);

  out = '';
  const code2 = await runCli(['transfer-class', '3.97', '--to-perp'], {
    stdout: {write: s => { out += s; }}, stderr: {write: () => {}}, env: {PIXRO_ADDRESS: TEST_ADDR}, fetchImpl,
  });
  assert.equal(code2, 0);
  assert.equal(called, false);
  assert.equal(JSON.parse(out).action.toPerp, true);
});
