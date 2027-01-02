import test from 'node:test';
import assert from 'node:assert/strict';
import {Interface, getAddress, MaxUint256, ZeroAddress} from 'ethers';
import {NETWORKS, ABI, buildRequest} from './transactions.mjs';
import {decodeTransaction, UnsupportedTransactionError, SUPPORTED_CHAINS} from './tx-decoder.mjs';
import {createLocalBridge, createHttpServer, listen, CHAIN_HEX, MAINNET_CHAINS} from './local-bridge.mjs';
import {
  ROBINHOOD_CHAIN_ID, ROBINHOOD_EXPECTED_IMPL, ROBINHOOD_EXPECTED_BEACON,
  EIP1967_BEACON_SLOT, EIP1967_IMPL_SLOT, ROBINHOOD_ORACLES, RH_ABI,
  findAllowlistedRobinhoodPool, isUsMarketOpen, verifyStockTokenImplementation,
  validateRobinhoodSwap, buildRobinhoodSwapTx
} from './robinhood.mjs';

const WALLET = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const OTHER  = '0x1111111111111111111111111111111111111111';
const NOW = 1798470000; // Mon Dec 28 2026 15:00:00 UTC = 10:00:00 ET (US market OPEN)
const MARKET_OPEN_DATE = new Date('2026-12-28T15:00:00Z');
const MARKET_CLOSED_DATE = new Date('2026-12-28T03:00:00Z'); // 22:00 ET Sun
const pad32 = a => '0x' + getAddress(a).slice(2).toLowerCase().padStart(64, '0');

const RH = NETWORKS['4663'];
const ARB = NETWORKS['42161'];
const ROUTER_IFACE = new Interface([
  'function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)',
  'function multicall(uint256 deadline,bytes[] data) payable returns (bytes[])',
  'function multicall(bytes[] data) payable returns (bytes[])'
]);

function encodeRhSwap({tokenIn = RH.tokens.USDG, tokenOut = RH.tokens.NVDA, fee = 500, recipient = WALLET, amountIn = 5000000n, minOut = 25000000000000000n, deadline = NOW + 180}) {
  const inner = ROUTER_IFACE.encodeFunctionData('exactInputSingle', [[tokenIn, tokenOut, fee, recipient, amountIn, minOut, 0n]]);
  return ROUTER_IFACE.encodeFunctionData('multicall(uint256,bytes[])', [deadline, [inner]]);
}

function makeMockProvider(overrides = {}) {
  const implAddr = overrides.implAddr ?? ROBINHOOD_EXPECTED_IMPL;
  const paused = overrides.paused ?? false;
  const blocked = overrides.blocked ?? false;
  const nvdaPrice = overrides.nvdaPrice ?? 20000000000n; // $200.00 (8 dec)
  const usdgPrice = overrides.usdgPrice ?? 100000000n;   // $1.00 (8 dec)
  const ethPrice  = overrides.ethPrice  ?? 300000000000n; // $3000.00
  const oracleUpdatedAt = overrides.oracleUpdatedAt ?? (NOW - 30);
  const quotedOut = overrides.quotedOut ?? 25000000000000000n; // 0.025 NVDA for $5 @ $200
  const usdgBalance = overrides.usdgBalance ?? 10000000n; // $10 USDG
  const simulateRevert = overrides.simulateRevert ?? false;

  return {
    async getBalance() { return 1000000000000000n; }, // 0.001 ETH (~$3)
    async getBlock() { return {timestamp: NOW}; },
    async getStorage(_addr, slot) {
      if (slot.toLowerCase() === EIP1967_IMPL_SLOT.toLowerCase()) return '0x' + '0'.repeat(64);
      if (slot.toLowerCase() === EIP1967_BEACON_SLOT.toLowerCase()) return pad32(ROBINHOOD_EXPECTED_BEACON);
      return '0x' + '0'.repeat(64);
    },
    async call({to, data}) {
      const target = getAddress(to);
      const sel = data.slice(0, 10);
      if (target === RH.router) {
        if (simulateRevert) throw new Error('execution reverted: Too little received');
        return '0x';
      }
      if (target === RH.quoter) {
        return RH_ABI.quoterV2.encodeFunctionResult('quoteExactInputSingle', [quotedOut, 0n, 0, 150000n]);
      }
      if (target === ROBINHOOD_EXPECTED_BEACON) {
        if (sel === RH_ABI.beacon.getFunction('implementation').selector)
          return RH_ABI.beacon.encodeFunctionResult('implementation', [implAddr]);
        if (sel === RH_ABI.beacon.getFunction('paused').selector)
          return RH_ABI.beacon.encodeFunctionResult('paused', [paused]);
        if (sel === RH_ABI.beacon.getFunction('isBlocked').selector)
          return RH_ABI.beacon.encodeFunctionResult('isBlocked', [blocked]);
      }
      // Oracles
      for (const [sym, oAddr] of Object.entries(ROBINHOOD_ORACLES)) {
        if (target === oAddr) {
          if (sel === RH_ABI.oracle.getFunction('decimals').selector)
            return RH_ABI.oracle.encodeFunctionResult('decimals', [8]);
          if (sel === RH_ABI.oracle.getFunction('latestRoundData').selector) {
            const ans = sym === 'NVDA' ? nvdaPrice : sym === 'USDG' ? usdgPrice : sym === 'ETH' ? ethPrice : 10000000000n;
            return RH_ABI.oracle.encodeFunctionResult('latestRoundData', [1n, ans, BigInt(oracleUpdatedAt), BigInt(oracleUpdatedAt), 1n]);
          }
        }
      }
      // ERC-20 & Stock token views
      if (sel === ABI.erc20.getFunction('balanceOf').selector) {
        return ABI.erc20.encodeFunctionResult('balanceOf', [target === RH.tokens.USDG ? usdgBalance : 0n]);
      }
      if (sel === RH_ABI.stock.getFunction('uiMultiplier').selector) {
        return RH_ABI.stock.encodeFunctionResult('uiMultiplier', [1000000000000000000n]);
      }
      if (sel === RH_ABI.stock.getFunction('paused').selector) {
        return RH_ABI.stock.encodeFunctionResult('paused', [paused]);
      }
      if (sel === RH_ABI.stock.getFunction('oraclePaused').selector) {
        return RH_ABI.stock.encodeFunctionResult('oraclePaused', [false]);
      }
      if (sel === RH_ABI.stock.getFunction('newUIMultiplier').selector) {
        return RH_ABI.stock.encodeFunctionResult('newUIMultiplier', [1000000000000000000n]);
      }
      if (sel === RH_ABI.stock.getFunction('effectiveAt').selector) {
        return RH_ABI.stock.encodeFunctionResult('effectiveAt', [0n]);
      }
      if (sel === RH_ABI.stock.getFunction('balanceOfUI').selector) {
        return RH_ABI.stock.encodeFunctionResult('balanceOfUI', [0n]);
      }
      throw new Error('Unexpected mock call to ' + target + ' sel ' + sel);
    }
  };
}

test('Chain 4663 allowlisted in NETWORKS, SUPPORTED_CHAINS, CHAIN_HEX, MAINNET_CHAINS', () => {
  assert.equal(SUPPORTED_CHAINS.includes('4663'), true);
  assert.equal(CHAIN_HEX['4663'], '0x1237');
  assert.equal(MAINNET_CHAINS.includes('4663'), true);
  assert.equal(RH.defaultRpc, 'https://rpc.mainnet.chain.robinhood.com');
  assert.equal(RH.tokens.NVDA, getAddress('0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC'));
  assert.equal(RH.tokens.SPY,  getAddress('0x117cc2133c37B721F49dE2A7a74833232B3B4C0C'));
  assert.equal(RH.tokens.TSLA, getAddress('0x322F0929c4625eD5bAd873c95208D54E1c003b2d'));
  assert.equal(RH.tokens.AAPL, getAddress('0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9'));
  assert.equal(RH.tokens.USO,  getAddress('0xa30FA36Db767ad9eD3f7a60fC79526fB4d56D344'));
  assert.equal(RH.manager, getAddress('0x73991a25c818bf1f1128deaab1492d45638de0d3'));
  assert.equal(RH.tokens.USDG, getAddress('0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168'));
  assert.equal(RH.tokens.WETH, getAddress('0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73'));
});

test('Bridge allows switching to 4663 and rejects unknown chains', async () => {
  const bridge = createLocalBridge({signerAddress: WALLET, chainId: '42161', dryRun: true, log: () => {}});
  const okSwitch = await bridge.handleRpc({jsonrpc: '2.0', id: 1, method: 'wallet_switchEthereumChain', params: [{chainId: '0x1237'}]});
  assert.equal(okSwitch.result, null);
  assert.equal(bridge.chainId, '4663');

  const badSwitch = await bridge.handleRpc({jsonrpc: '2.0', id: 2, method: 'wallet_switchEthereumChain', params: [{chainId: '0x9999'}]});
  assert.ok(badSwitch.error);

  const badAdd = await bridge.handleRpc({jsonrpc: '2.0', id: 3, method: 'wallet_addEthereumChain', params: [{chainId: '0x9999', chainName: 'Fake'}]});
  assert.ok(badAdd.error);
});

test('EIP-1967 implementation verification passes for expected impl and refuses changed impl', async () => {
  const okProv = makeMockProvider();
  const res = await verifyStockTokenImplementation(okProv, RH.tokens.NVDA);
  assert.equal(res.ok, true);
  assert.equal(res.implementation, ROBINHOOD_EXPECTED_IMPL);

  const badProv = makeMockProvider({implAddr: OTHER});
  const badRes = await verifyStockTokenImplementation(badProv, RH.tokens.NVDA);
  assert.equal(badRes.ok, false);
  await assert.rejects(() => validateRobinhoodSwap({
    provider: badProv, wallet: WALLET, tokenIn: 'USDG', tokenOut: 'NVDA', fee: 500,
    amountIn: 5000000n, amountOutMinimum: 24900000000000000n, deadline: NOW + 180, blockTime: NOW, nowDate: MARKET_OPEN_DATE
  }), /implementation|mismatch/i);
});

test('Robinhood Uniswap v3 multicall(deadline, [exactInputSingle]) decode & policy rejections', () => {
  // Valid allowlisted NVDA/USDG fee 500
  const data = encodeRhSwap({});
  const {plan, decoded} = decodeTransaction({to: RH.router, data, value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW});
  assert.equal(plan.op, 'uni_swap');
  assert.equal(plan.chain_id, '4663');
  assert.equal(plan.token, 'USDG');
  assert.equal(plan.token_out, 'NVDA');
  assert.equal(plan.fee, 500);
  assert.equal(decoded.forcePhysical, true);

  // Reject unallowlisted pool (NVDA/USDG fee 3000)
  assert.throws(() => decodeTransaction({to: RH.router, data: encodeRhSwap({fee: 3000}), value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW}), UnsupportedTransactionError);
  // Reject non-master recipient
  assert.throws(() => decodeTransaction({to: RH.router, data: encodeRhSwap({recipient: OTHER}), value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW}), UnsupportedTransactionError);
  // Reject non-zero value
  assert.throws(() => decodeTransaction({to: RH.router, data, value: '0x1'}, '4663', {wallet: WALLET, blockTime: NOW}), UnsupportedTransactionError);
  // Reject amountIn == 0
  assert.throws(() => decodeTransaction({to: RH.router, data: encodeRhSwap({amountIn: 0n}), value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW}), UnsupportedTransactionError);
  // Reject amountOutMinimum == 0
  assert.throws(() => decodeTransaction({to: RH.router, data: encodeRhSwap({minOut: 0n}), value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW}), UnsupportedTransactionError);
  // Reject deadline > 300s
  assert.throws(() => decodeTransaction({to: RH.router, data: encodeRhSwap({deadline: NOW + 301}), value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW}), UnsupportedTransactionError);
  // Reject direct exactInputSingle without multicall(deadline, ...)
  const direct = ROUTER_IFACE.encodeFunctionData('exactInputSingle', [[RH.tokens.USDG, RH.tokens.NVDA, 500, WALLET, 5000000n, 25000000000000000n, 0n]]);
  assert.throws(() => decodeTransaction({to: RH.router, data: direct, value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW}), UnsupportedTransactionError);
  // Reject multicall with 2 calls
  const two = ROUTER_IFACE.encodeFunctionData('multicall(uint256,bytes[])', [NOW + 180, [direct, direct]]);
  assert.throws(() => decodeTransaction({to: RH.router, data: two, value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW}), UnsupportedTransactionError);
});

test('Robinhood approve rules: exact amounts only, allowlisted router/bridge only', () => {
  const exact = ABI.erc20.encodeFunctionData('approve', [RH.router, 5000000n]);
  const {plan} = decodeTransaction({to: RH.tokens.USDG, data: exact, value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW});
  assert.equal(plan.op, 'approve');
  assert.equal(plan.fee, 3);
  assert.equal(plan.amount, '5000000');

  // Across SpokePool exact approve (fee=4)
  const acrossApp = ABI.erc20.encodeFunctionData('approve', [ARB.acrossSpokePool, 20000000n]);
  const {plan: pAcross} = decodeTransaction({to: ARB.tokens.USDC, data: acrossApp, value: '0x0'}, '42161', {wallet: WALLET, blockTime: NOW});
  assert.equal(pAcross.fee, 4);

  // Reject MaxUint256 on 4663 and Across
  const unlimRh = ABI.erc20.encodeFunctionData('approve', [RH.router, MaxUint256]);
  assert.throws(() => decodeTransaction({to: RH.tokens.USDG, data: unlimRh, value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW}), /forbidden|unlimited/i);
  const unlimAcross = ABI.erc20.encodeFunctionData('approve', [ARB.acrossSpokePool, MaxUint256]);
  assert.throws(() => decodeTransaction({to: ARB.tokens.USDC, data: unlimAcross, value: '0x0'}, '42161', {wallet: WALLET, blockTime: NOW}), /forbidden|unlimited/i);

  // Reject unallowlisted spender
  const badSpender = ABI.erc20.encodeFunctionData('approve', [OTHER, 5000000n]);
  assert.throws(() => decodeTransaction({to: RH.tokens.USDG, data: badSpender, value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW}), UnsupportedTransactionError);
});

test('Across deposit (0xad5425c6) and depositNative (0x609ea081) decode, round-trip, and reject invalid args', () => {
  // 1. Arbitrum USDC -> Robinhood USDG (with 3-byte integrator tag 73c0de!)
  const depData = ABI.across.encodeFunctionData('deposit', [
    pad32(WALLET), pad32(WALLET), pad32(ARB.tokens.USDC), pad32(RH.tokens.USDG),
    10000000n, 9950000n, 4663n, pad32(ZeroAddress), NOW - 10, NOW + 1800, 0, '0x'
  ]);
  const {plan: p1, decoded: d1} = decodeTransaction({to: ARB.acrossSpokePool, data: depData + '73c0de', value: '0x0'}, '42161', {wallet: WALLET, blockTime: NOW});
  assert.equal(p1.op, 'across_deposit');
  assert.equal(p1.dest_chain_id, '4663');
  assert.equal(p1.token, 'USDC');
  assert.equal(p1.token_out, 'USDG');
  assert.equal(d1.forcePhysical, true);
  // Canonical buildRequest matches canonical depData
  const built1 = buildRequest(p1, WALLET, {nonce: '0', gas_limit: '200000', max_fee_per_gas: '2', max_priority_fee_per_gas: '1', block_time: String(NOW)});
  assert.equal(built1.tx.data, depData);

  // 2. Arbitrum depositNative ETH -> Robinhood WETH
  const natData = ABI.acrossPeriphery.encodeFunctionData('depositNative', [
    ARB.acrossSpokePool, WALLET, pad32(WALLET), ARB.tokens.WETH, 5000000000000000n,
    pad32(RH.tokens.WETH), 4950000000000000n, 4663n, pad32(ZeroAddress), NOW - 10, NOW + 1800, 0, '0x'
  ]);
  const {plan: p2, decoded: d2} = decodeTransaction({to: ARB.acrossPeriphery, data: natData, value: '0x' + (5000000000000000n).toString(16)}, '42161', {wallet: WALLET, blockTime: NOW});
  assert.equal(p2.op, 'across_deposit_native');
  assert.equal(d2.forcePhysical, true);
  const built2 = buildRequest(p2, WALLET, {nonce: '0', gas_limit: '200000', max_fee_per_gas: '2', max_priority_fee_per_gas: '1', block_time: String(NOW)});
  assert.equal(built2.tx.data, natData);
  assert.equal(built2.tx.value, 5000000000000000n);

  // 3. Reject non-empty message
  const badMsg = ABI.across.encodeFunctionData('deposit', [
    pad32(WALLET), pad32(WALLET), pad32(ARB.tokens.USDC), pad32(RH.tokens.USDG),
    10000000n, 9950000n, 4663n, pad32(ZeroAddress), NOW - 10, NOW + 1800, 0, '0xdeadbeef'
  ]);
  assert.throws(() => decodeTransaction({to: ARB.acrossSpokePool, data: badMsg, value: '0x0'}, '42161', {wallet: WALLET, blockTime: NOW}), /message/i);

  // 4. Reject non-master recipient
  const badRecip = ABI.across.encodeFunctionData('deposit', [
    pad32(WALLET), pad32(OTHER), pad32(ARB.tokens.USDC), pad32(RH.tokens.USDG),
    10000000n, 9950000n, 4663n, pad32(ZeroAddress), NOW - 10, NOW + 1800, 0, '0x'
  ]);
  assert.throws(() => decodeTransaction({to: ARB.acrossSpokePool, data: badRecip, value: '0x0'}, '42161', {wallet: WALLET, blockTime: NOW}), UnsupportedTransactionError);

  // 5. Reject > $20 cap
  const overCap = ABI.across.encodeFunctionData('deposit', [
    pad32(WALLET), pad32(WALLET), pad32(ARB.tokens.USDC), pad32(RH.tokens.USDG),
    21000000n, 20900000n, 4663n, pad32(ZeroAddress), NOW - 10, NOW + 1800, 0, '0x'
  ]);
  assert.throws(() => decodeTransaction({to: ARB.acrossSpokePool, data: overCap, value: '0x0'}, '42161', {wallet: WALLET, blockTime: NOW}), /cap|limit|exceeds/i);
});

test('validateRobinhoodSwap & buildRobinhoodSwapTx enforce slippage, oracle, market hours, caps, impl, eth_call', async () => {
  assert.equal(isUsMarketOpen(MARKET_OPEN_DATE), true);
  assert.equal(isUsMarketOpen(MARKET_CLOSED_DATE), false);

  const okProv = makeMockProvider();
  const built = await buildRobinhoodSwapTx({
    provider: okProv, wallet: WALLET, tokenIn: 'USDG', tokenOut: 'NVDA',
    amountIn: 5000000n, slippageBps: 50, deadlineSec: 240, nowDate: MARKET_OPEN_DATE
  });
  assert.equal(built.tx.to, RH.router);
  assert.equal(built.tx.value, '0x0');
  assert.equal(built.plan.op, 'uni_swap');

  // Reject slippage > 0.5% (minOut too low vs quote)
  await assert.rejects(() => validateRobinhoodSwap({
    provider: okProv, wallet: WALLET, tokenIn: 'USDG', tokenOut: 'NVDA', fee: 500,
    amountIn: 5000000n, amountOutMinimum: 24000000000000000n, deadline: NOW + 180, blockTime: NOW, nowDate: MARKET_OPEN_DATE
  }), /slippage/i);

  // Reject oracle deviation > 1%
  const devProv = makeMockProvider({quotedOut: 24000000000000000n}); // 4% worse than $200 oracle
  await assert.rejects(() => validateRobinhoodSwap({
    provider: devProv, wallet: WALLET, tokenIn: 'USDG', tokenOut: 'NVDA', fee: 500,
    amountIn: 5000000n, amountOutMinimum: 23900000000000000n, deadline: NOW + 180, blockTime: NOW, nowDate: MARKET_OPEN_DATE
  }), /oracle/i);

  // Reject outside US market hours for buy
  await assert.rejects(() => validateRobinhoodSwap({
    provider: okProv, wallet: WALLET, tokenIn: 'USDG', tokenOut: 'NVDA', fee: 500,
    amountIn: 5000000n, amountOutMinimum: 24900000000000000n, deadline: NOW + 180, blockTime: NOW, nowDate: MARKET_CLOSED_DATE
  }), /market hours/i);

  // Reject > $5 per swap
  await assert.rejects(() => validateRobinhoodSwap({
    provider: okProv, wallet: WALLET, tokenIn: 'USDG', tokenOut: 'NVDA', fee: 500,
    amountIn: 6000000n, amountOutMinimum: 29900000000000000n, deadline: NOW + 180, blockTime: NOW, nowDate: MARKET_OPEN_DATE
  }), /cap|exceeds/i);

  // Reject paused token
  const pausedProv = makeMockProvider({paused: true});
  await assert.rejects(() => validateRobinhoodSwap({
    provider: pausedProv, wallet: WALLET, tokenIn: 'USDG', tokenOut: 'NVDA', fee: 500,
    amountIn: 5000000n, amountOutMinimum: 24900000000000000n, deadline: NOW + 180, blockTime: NOW, nowDate: MARKET_OPEN_DATE
  }), /paused/i);

  // Reject eth_call revert
  const revProv = makeMockProvider({simulateRevert: true});
  await assert.rejects(() => validateRobinhoodSwap({
    provider: revProv, wallet: WALLET, tokenIn: 'USDG', tokenOut: 'NVDA', fee: 500,
    amountIn: 5000000n, amountOutMinimum: 24900000000000000n, deadline: NOW + 180, blockTime: NOW, nowDate: MARKET_OPEN_DATE
  }), /reverted/i);
});

test('Bridge HTTP endpoints /robinhood/status and /robinhood/build-swap work on 127.0.0.1', async () => {
  const bridge = createLocalBridge({
    signerAddress: WALLET, chainId: '4663', dryRun: true, log: () => {},
    robinhoodStatus: async (addr) => ({chainId: '4663', wallet: addr, ethBalance: '0.001'}),
    robinhoodBuildSwap: async (p) => ({plan: {op: 'uni_swap', token: p.tokenIn, token_out: p.tokenOut}, tx: {to: RH.router, data: '0x5ae401dc', value: '0x0'}})
  });
  const server = createHttpServer(bridge, {log: () => {}});
  const addr = await listen(server, 0);
  try {
    const r1 = await fetch(`http://127.0.0.1:${addr.port}/robinhood/status`);
    assert.equal(r1.status, 200);
    const j1 = await r1.json();
    assert.equal(j1.chainId, '4663');
    assert.equal(j1.wallet, WALLET);

    const r2 = await fetch(`http://127.0.0.1:${addr.port}/robinhood/build-swap`, {
      method: 'POST', headers: {'content-type': 'application/json'},
      body: JSON.stringify({tokenIn: 'USDG', tokenOut: 'NVDA', amountIn: '5000000'})
    });
    assert.equal(r2.status, 200);
    const j2 = await r2.json();
    assert.equal(j2.plan.op, 'uni_swap');
  } finally {
    server.close();
  }
});

test('USO allowlist, 24/7 off-hours swaps without oracle deviation block, while keeping caps & slippage', async () => {
  assert.ok(findAllowlistedRobinhoodPool('USDG', 'USO', 3000));
  assert.equal(findAllowlistedRobinhoodPool('USDG', 'USO', 500), null);
  const data = encodeRhSwap({tokenIn: RH.tokens.USDG, tokenOut: RH.tokens.USO, fee: 3000, amountIn: 4990000n, minOut: 32600000000000000n});
  const decoded = decodeTransaction({to: RH.router, data, value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW});
  assert.equal(decoded.plan.op, 'uni_swap');
  assert.equal(decoded.plan.token, 'USDG');
  assert.equal(decoded.plan.token_out, 'USO');
  assert.equal(decoded.plan.fee, 3000);
  const usoProv = makeMockProvider({quotedOut: 32800000000000000n});
  const built = await buildRobinhoodSwapTx({
    provider: usoProv, wallet: WALLET, tokenIn: 'USDG', tokenOut: 'USO',
    amountIn: 4990000n, slippageBps: 50, deadlineSec: 240, nowDate: MARKET_CLOSED_DATE
  });
  assert.equal(built.fee, 3000);
  assert.equal(built.plan.token_out, 'USO');
  assert.equal(built.validation.oracleDeviationBps, 0);
  const sellProv = makeMockProvider({quotedOut: 4900000n});
  const sellVal = await validateRobinhoodSwap({
    provider: sellProv, wallet: WALLET, tokenIn: 'USO', tokenOut: 'USDG', fee: 3000,
    amountIn: 32800000000000000n, amountOutMinimum: 4880000n, deadline: NOW + 180, blockTime: NOW, nowDate: MARKET_CLOSED_DATE
  });
  assert.ok(sellVal.swapUsd <= 5);
  await assert.rejects(() => validateRobinhoodSwap({
    provider: usoProv, wallet: WALLET, tokenIn: 'USDG', tokenOut: 'USO', fee: 3000,
    amountIn: 4990000n, amountOutMinimum: 31000000000000000n, deadline: NOW + 180, blockTime: NOW, nowDate: MARKET_CLOSED_DATE
  }), /slippage/i);
  await assert.rejects(() => validateRobinhoodSwap({
    provider: usoProv, wallet: WALLET, tokenIn: 'USDG', tokenOut: 'USO', fee: 3000,
    amountIn: 6000000n, amountOutMinimum: 39000000000000000n, deadline: NOW + 180, blockTime: NOW, nowDate: MARKET_CLOSED_DATE
  }), /exceeds limit/i);
  const pausedProv = makeMockProvider({quotedOut: 32800000000000000n, paused: true});
  await assert.rejects(() => validateRobinhoodSwap({
    provider: pausedProv, wallet: WALLET, tokenIn: 'USDG', tokenOut: 'USO', fee: 3000,
    amountIn: 4990000n, amountOutMinimum: 32700000000000000n, deadline: NOW + 180, blockTime: NOW, nowDate: MARKET_CLOSED_DATE
  }), /paused/i);
});

test('Robinhood Uniswap v3 NPM LP ops (mint, increase, decrease, collect, burn, multicall, approve)', () => {
  const npmIface = new Interface([
    'function mint((address token0,address token1,uint24 fee,int24 tickLower,int24 tickUpper,uint256 amount0Desired,uint256 amount1Desired,uint256 amount0Min,uint256 amount1Min,address recipient,uint256 deadline)) payable returns (uint256,uint128,uint256,uint256)',
    'function increaseLiquidity((uint256 tokenId,uint256 amount0Desired,uint256 amount1Desired,uint256 amount0Min,uint256 amount1Min,uint256 deadline)) payable returns (uint128,uint256,uint256)',
    'function decreaseLiquidity((uint256 tokenId,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline)) payable returns (uint256,uint256)',
    'function collect((uint256 tokenId,address recipient,uint128 amount0Max,uint128 amount1Max)) payable returns (uint256,uint256)',
    'function burn(uint256) payable',
    'function multicall(bytes[]) payable returns (bytes[])'
  ]);
  const posMeta = {position_id: '77', owner: WALLET, token0: RH.tokens.USDG, token1: RH.tokens.USO, fee: 3000};
  const max128 = (1n << 128n) - 1n;

  // Approve exact USDG to NPM -> fee 2
  const appData = ABI.erc20.encodeFunctionData('approve', [RH.manager, 8500000n]);
  const appDec = decodeTransaction({to: RH.tokens.USDG, data: appData, value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW});
  assert.equal(appDec.plan.op, 'approve');
  assert.equal(appDec.plan.fee, 2);
  assert.equal(appDec.plan.amount, '8500000');

  // Mint one-sided USDG on USO/USDG fee 3000 (direct + multicall wrapper)
  const mintData = npmIface.encodeFunctionData('mint', [[RH.tokens.USDG, RH.tokens.USO, 3000, 226200, 227280, 8500000n, 0n, 8457500n, 0n, WALLET, NOW + 180]]);
  const mintDec = decodeTransaction({to: RH.manager, data: mintData, value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW});
  assert.equal(mintDec.plan.op, 'uni_mint');
  assert.equal(mintDec.plan.token, 'USDG');
  assert.equal(mintDec.plan.token_out, 'USO');
  assert.equal(mintDec.plan.amount2, '0');
  const builtMint = buildRequest(mintDec.plan, WALLET, {nonce: '0', gas_limit: '500000', max_fee_per_gas: '2', max_priority_fee_per_gas: '1', block_time: String(NOW)});
  assert.equal(builtMint.tx.to, RH.manager);

  const mcMint = npmIface.encodeFunctionData('multicall', [[mintData]]);
  assert.equal(decodeTransaction({to: RH.manager, data: mcMint, value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW}).plan.op, 'uni_mint');

  // Reject wrong recipient & unallowlisted fee
  const badRecip = npmIface.encodeFunctionData('mint', [[RH.tokens.USDG, RH.tokens.USO, 3000, 226200, 227280, 8500000n, 0n, 8457500n, 0n, OTHER, NOW + 180]]);
  assert.throws(() => decodeTransaction({to: RH.manager, data: badRecip, value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW}), UnsupportedTransactionError);
  const badFee = npmIface.encodeFunctionData('mint', [[RH.tokens.USDG, RH.tokens.USO, 500, 226200, 227280, 8500000n, 0n, 8457500n, 0n, WALLET, NOW + 180]]);
  assert.throws(() => decodeTransaction({to: RH.manager, data: badFee, value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW}), UnsupportedTransactionError);

  // Increase / Decrease / Collect / Burn
  const incData = npmIface.encodeFunctionData('increaseLiquidity', [[77n, 2000000n, 0n, 1990000n, 0n, NOW + 180]]);
  assert.equal(decodeTransaction({to: RH.manager, data: incData, value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW, position: posMeta}).plan.op, 'uni_increase');
  const decData = npmIface.encodeFunctionData('decreaseLiquidity', [[77n, 50000n, 1000000n, 0n, NOW + 180]]);
  assert.equal(decodeTransaction({to: RH.manager, data: decData, value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW, position: posMeta}).plan.op, 'uni_decrease');
  const colData = npmIface.encodeFunctionData('collect', [[77n, WALLET, max128, max128]]);
  assert.equal(decodeTransaction({to: RH.manager, data: colData, value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW, position: posMeta}).plan.op, 'uni_collect');
  const burnData = npmIface.encodeFunctionData('burn', [77n]);
  const burnDec = decodeTransaction({to: RH.manager, data: burnData, value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW, position: posMeta});
  assert.equal(burnDec.plan.op, 'uni_burn');
  assert.equal(burnDec.plan.position_id, '77');
  const builtBurn = buildRequest(burnDec.plan, WALLET, {nonce: '0', gas_limit: '200000', max_fee_per_gas: '2', max_priority_fee_per_gas: '1', block_time: String(NOW)});
  assert.equal(builtBurn.tx.to, RH.manager);

  // Reject burn/collect for foreign owner
  assert.throws(() => decodeTransaction({to: RH.manager, data: burnData, value: '0x0'}, '4663', {wallet: WALLET, blockTime: NOW, position: {...posMeta, owner: OTHER}}), UnsupportedTransactionError);
});
