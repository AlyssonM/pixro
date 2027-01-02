#!/usr/bin/env node
// Robinhood Chain (4663) tokenized stocks: verified allowlists, EIP-1967 implementation guard,
// Chainlink oracle + QuoterV2 validation, US market-hours check, swap builder, and read-only status.
import {Interface, getAddress, formatUnits, parseUnits} from 'ethers';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {NETWORKS, ABI, buildRequest} from './transactions.mjs';
import {providerFor} from './rpc.mjs';

const addr = s => getAddress(s.toLowerCase());

export const ROBINHOOD_CHAIN_ID = '4663';
export const ROBINHOOD_RPC_DEFAULT = 'https://rpc.mainnet.chain.robinhood.com';
export const ROBINHOOD_EXPECTED_BEACON = addr('0xe10b6f6b275de231345c20d14ab812db62151b00');
export const ROBINHOOD_EXPECTED_IMPL = addr('0xb35490d6f9163de4f80d88dc75c3516eb64c5ae2');
export const EIP1967_IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
export const EIP1967_BEACON_SLOT = '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50';

export const ROBINHOOD_STOCK_SYMBOLS = Object.freeze(['NVDA', 'SPY', 'TSLA', 'AAPL', 'USO']);
export const ROBINHOOD_24_7_SYMBOLS = Object.freeze(['USO']);
export const ROBINHOOD_TOKEN_DECIMALS = Object.freeze({
  NVDA: 18, SPY: 18, TSLA: 18, AAPL: 18, USO: 18, USDG: 6, WETH: 18
});

export const ROBINHOOD_POOLS = Object.freeze([
  {pair: ['NVDA', 'USDG'], fee: 500,  pool: addr('0xd4EB21209C4D6093f80B5b84f5C45cc093EA14a3')},
  {pair: ['TSLA', 'USDG'], fee: 3000, pool: addr('0xf4ACdAEEB7022862A763C9B1B885e11191c889E3')},
  {pair: ['AAPL', 'USDG'], fee: 500,  pool: addr('0xAae0d815EE56e4092a5E5C2911E676Fea50B2d6D')},
  {pair: ['SPY',  'USDG'], fee: 500,  pool: addr('0xa7bb1ac63bbab0c44316e6c8c455213441689167')},
  {pair: ['SPY',  'WETH'], fee: 500,  pool: addr('0xDDCBBa3666f578E3F09516f21Ff85BFee859AB5e')},
  {pair: ['USO',  'USDG'], fee: 3000, pool: addr('0x02175608f1b5e6b5ed221ccfdc7be197d111d915')},
]);

export const ROBINHOOD_ORACLES = Object.freeze({
  NVDA: addr('0x379EC4f7C378F34a1B47E4F3cbeBCbAC3E8E9F15'),
  TSLA: addr('0x4A1166a659A55625345e9515b32adECea5547C38'),
  AAPL: addr('0x6B22A786bAa607d76728168703a39Ea9C99f2cD0'),
  SPY:  addr('0x319724394D3A0e3669269846abE664Cd621f9f6A'),
  ETH:  addr('0x78F3556b67E17Df817D51Ef5a990cDaF09E8d3A9'),
  USDG: addr('0x61B7e5650328764B076A108EFF5fa7282a1B9aD2'),
});

export const DEFAULT_ROBINHOOD_LIMITS = Object.freeze({
  maxSwapUsd: 5,
  maxLpDepositUsd: 10,
  maxTotalChainUsd: 30,
  maxBridgeUsd: 20,
  maxSlippageBps: 50,         // 0.5%
  maxOracleDeviationBps: 100, // 1.0%
  maxOracleAgeSec: 86400,     // 24h
  maxSwapDeadlineSec: 300,    // 5 min
  usMarketHoursOnlyForBuys: true,
});

export const RH_ABI = {
  stock: new Interface([
    'function uiMultiplier() view returns (uint256)',
    'function newUIMultiplier() view returns (uint256)',
    'function effectiveAt() view returns (uint256)',
    'function paused() view returns (bool)',
    'function oraclePaused() view returns (bool)',
    'function balanceOfUI(address) view returns (uint256)',
  ]),
  beacon: new Interface([
    'function implementation() view returns (address)',
    'function isBlocked(address) view returns (bool)',
    'function paused() view returns (bool)',
  ]),
  oracle: new Interface([
    'function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)',
    'function decimals() view returns (uint8)',
  ]),
  quoterV2: new Interface([
    'function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256 amountOut,uint160 sqrtPriceX96After,uint32 initializedTicksCrossed,uint256 gasEstimate)',
  ]),
};

export const findAllowlistedPool = findAllowlistedRobinhoodPool;
export function findAllowlistedRobinhoodPool(symA, symB, fee) {
  const f = Number(fee);
  return ROBINHOOD_POOLS.find(p =>
    p.fee === f &&
    ((p.pair[0] === symA && p.pair[1] === symB) || (p.pair[0] === symB && p.pair[1] === symA))
  ) ?? null;
}

export function isUsMarketOpen(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  if (map.weekday === 'Sat' || map.weekday === 'Sun') return false;
  const mins = Number(map.hour) * 60 + Number(map.minute);
  return mins >= (9 * 60 + 30) && mins < (16 * 60);
}

function slotToAddress(hex) {
  if (typeof hex !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(hex)) return null;
  const last40 = hex.slice(-40);
  if (/^0+$/.test(last40)) return null;
  return addr('0x' + last40);
}

async function ethCall(provider, to, iface, fn, args = []) {
  const raw = await provider.call({to, data: iface.encodeFunctionData(fn, args)});
  return iface.decodeFunctionResult(fn, raw);
}

export async function verifyStockTokenImplementation(provider, tokenAddress, expectedImpl = ROBINHOOD_EXPECTED_IMPL) {
  const token = addr(tokenAddress);
  const implSlot = await provider.getStorage(token, EIP1967_IMPL_SLOT);
  const directImpl = slotToAddress(implSlot);
  if (directImpl) {
    return {
      ok: directImpl.toLowerCase() === expectedImpl.toLowerCase(),
      kind: 'eip1967-impl',
      implementation: directImpl,
      beacon: null,
      expected: expectedImpl,
    };
  }
  const beaconSlot = await provider.getStorage(token, EIP1967_BEACON_SLOT);
  const beacon = slotToAddress(beaconSlot);
  if (!beacon) {
    return {ok: false, kind: 'none', implementation: null, beacon: null, expected: expectedImpl};
  }
  const [beaconImpl] = await ethCall(provider, beacon, RH_ABI.beacon, 'implementation');
  const resolved = addr(beaconImpl);
  return {
    ok: resolved.toLowerCase() === expectedImpl.toLowerCase(),
    kind: 'eip1967-beacon',
    implementation: resolved,
    beacon,
    expected: expectedImpl,
  };
}

export async function readOraclePrice(provider, symbol, nowSec = Math.floor(Date.now() / 1000)) {
  const feed = ROBINHOOD_ORACLES[symbol];
  if (!feed) throw new Error('No Chainlink oracle configured for ' + symbol);
  const [[, answer, , updatedAt], [decimals]] = await Promise.all([
    ethCall(provider, feed, RH_ABI.oracle, 'latestRoundData'),
    ethCall(provider, feed, RH_ABI.oracle, 'decimals'),
  ]);
  const dec = Number(decimals);
  const price = Number(formatUnits(answer, dec));
  const updated = Number(updatedAt);
  const ageSec = Math.max(0, nowSec - updated);
  return {symbol, feed, answer: answer.toString(), decimals: dec, priceUsd: price, updatedAt: updated, ageSec};
}

export async function getRobinhoodStatus(wallet, providerArg) {
  const n = NETWORKS[ROBINHOOD_CHAIN_ID];
  const isProvider = providerArg && typeof providerArg.call === 'function';
  const p = isProvider ? providerArg : await providerFor(ROBINHOOD_CHAIN_ID, providerArg?.rpcUrl);
  const own = !isProvider;
  const w = wallet ? addr(wallet) : null;
  const nowSec = Math.floor(Date.now() / 1000);
  try {
    const [ethWei, ethOracle, usdgOracle, registryPaused, walletBlocked] = await Promise.all([
      w ? p.getBalance(w) : Promise.resolve(null),
      readOraclePrice(p, 'ETH', nowSec),
      readOraclePrice(p, 'USDG', nowSec),
      ethCall(p, ROBINHOOD_EXPECTED_BEACON, RH_ABI.beacon, 'paused').then(r => Boolean(r[0])),
      w ? ethCall(p, ROBINHOOD_EXPECTED_BEACON, RH_ABI.beacon, 'isBlocked', [w]).then(r => Boolean(r[0])) : Promise.resolve(null),
    ]);

    const tokens = {};
    let totalUsd = ethWei !== null ? Number(formatUnits(ethWei, 18)) * ethOracle.priceUsd : 0;

    for (const [sym, tokenAddr] of Object.entries(n.tokens)) {
      const dec = ROBINHOOD_TOKEN_DECIMALS[sym] ?? 18;
      const isStock = ROBINHOOD_STOCK_SYMBOLS.includes(sym);
      const [bal] = w ? await ethCall(p, tokenAddr, ABI.erc20, 'balanceOf', [w]) : [null];
      const item = {
        address: tokenAddr,
        decimals: dec,
        balanceRaw: bal !== null ? bal.toString() : null,
        balance: bal !== null ? formatUnits(bal, dec) : null,
      };
      if (isStock) {
        const [implCheck, [mult], [newMult], [effAt], [paused], [oraclePaused], oracle] = await Promise.all([
          verifyStockTokenImplementation(p, tokenAddr),
          ethCall(p, tokenAddr, RH_ABI.stock, 'uiMultiplier'),
          ethCall(p, tokenAddr, RH_ABI.stock, 'newUIMultiplier'),
          ethCall(p, tokenAddr, RH_ABI.stock, 'effectiveAt'),
          ethCall(p, tokenAddr, RH_ABI.stock, 'paused'),
          ethCall(p, tokenAddr, RH_ABI.stock, 'oraclePaused'),
          ROBINHOOD_ORACLES[sym] ? readOraclePrice(p, sym, nowSec) : Promise.resolve(null),
        ]);
        item.uiMultiplier = formatUnits(mult, 18);
        item.newUIMultiplier = formatUnits(newMult, 18);
        item.effectiveAt = Number(effAt);
        item.pendingMultiplierChange = Number(effAt) > nowSec && newMult !== mult;
        item.paused = Boolean(paused);
        item.oraclePaused = Boolean(oraclePaused);
        item.implementation = implCheck;
        item.oracle = oracle;
        if (bal !== null) {
          const uiBal = (bal * mult) / 1000000000000000000n;
          item.shareEquivalent = formatUnits(uiBal, 18);
          if (oracle) {
            item.valueUsd = Number(formatUnits(bal, dec)) * oracle.priceUsd;
            totalUsd += item.valueUsd;
          } else if (bal > 0n) {
            const usdgPool = ROBINHOOD_POOLS.find(x => (x.pair[0] === sym && x.pair[1] === 'USDG') || (x.pair[1] === sym && x.pair[0] === 'USDG'));
            if (usdgPool) {
              try {
                const [qOut] = await ethCall(p, n.quoter, RH_ABI.quoterV2, 'quoteExactInputSingle', [{
                  tokenIn: tokenAddr, tokenOut: n.tokens.USDG, amountIn: bal, fee: usdgPool.fee, sqrtPriceLimitX96: 0n,
                }]);
                item.valueUsd = Number(formatUnits(qOut, 6)) * usdgOracle.priceUsd;
                totalUsd += item.valueUsd;
              } catch {
                item.valueUsd = 0;
              }
            }
          } else {
            item.valueUsd = 0;
          }
        }
      } else {
        const px = sym === 'USDG' ? usdgOracle.priceUsd : ethOracle.priceUsd;
        item.oracle = sym === 'USDG' ? usdgOracle : ethOracle;
        if (bal !== null) {
          item.valueUsd = Number(formatUnits(bal, dec)) * px;
          totalUsd += item.valueUsd;
        }
      }
      tokens[sym] = item;
    }

    return {
      chain: n.name,
      chainId: ROBINHOOD_CHAIN_ID,
      wallet: w,
      timestamp: nowSec,
      usMarketOpen: isUsMarketOpen(new Date(nowSec * 1000)),
      registryPaused,
      walletBlocked,
      nativeEth: ethWei !== null ? formatUnits(ethWei, 18) : null,
      nativeEthWei: ethWei !== null ? ethWei.toString() : null,
      ethPriceUsd: ethOracle.priceUsd,
      totalValueUsd: Number(totalUsd.toFixed(4)),
      tokens,
    };
  } finally {
    if (own) p.destroy();
  }
}

export async function validateRobinhoodSwap(opts) {
  const {
    provider: providerArg, rpcUrl, wallet, tokenIn, tokenOut, fee, amountIn, amountOutMinimum, deadline,
    blockTime, limits: rawLimits, nowDate, skipSimulation = false
  } = opts;
  const provider = providerArg ?? await providerFor(ROBINHOOD_CHAIN_ID, rpcUrl);
  const ownProvider = !providerArg;
  try {
  const limits = {...DEFAULT_ROBINHOOD_LIMITS, ...(rawLimits || {})};
  const n = NETWORKS[ROBINHOOD_CHAIN_ID];
  const poolInfo = findAllowlistedRobinhoodPool(tokenIn, tokenOut, fee);
  if (!poolInfo) throw new Error('Pool ' + tokenIn + '/' + tokenOut + ' (fee ' + fee + ') is not allowlisted on Robinhood Chain');

  const inAmt = BigInt(amountIn);
  const minOut = BigInt(amountOutMinimum);
  if (inAmt <= 0n) throw new Error('Swap amountIn must be > 0');
  if (minOut <= 0n) throw new Error('Swap amountOutMinimum must be > 0');

  const nowSec = blockTime !== undefined && blockTime !== null ? Number(blockTime) : Math.floor((nowDate ? nowDate.getTime() : Date.now()) / 1000);
  const dl = Number(deadline);
  if (dl <= nowSec || dl - nowSec > limits.maxSwapDeadlineSec) {
    throw new Error('Swap deadline must be within ' + limits.maxSwapDeadlineSec + 's on Robinhood Chain');
  }

  const isBuyStock = ROBINHOOD_STOCK_SYMBOLS.includes(tokenOut);
  const stockSym = isBuyStock ? tokenOut : (ROBINHOOD_STOCK_SYMBOLS.includes(tokenIn) ? tokenIn : null);
  const is247 = ROBINHOOD_24_7_SYMBOLS.includes(tokenIn) || ROBINHOOD_24_7_SYMBOLS.includes(tokenOut);
  if (isBuyStock && !is247 && limits.usMarketHoursOnlyForBuys && !isUsMarketOpen(nowDate ?? new Date(nowSec * 1000))) {
    throw new Error('Robinhood Chain stock buys are restricted to US market hours (Mon-Fri 09:30-16:00 ET)');
  }

  if (stockSym) {
    const stockAddr = n.tokens[stockSym];
    const [impl, [paused], [oraclePaused], [blocked], [mult], [newMult], [effAt]] = await Promise.all([
      verifyStockTokenImplementation(provider, stockAddr),
      ethCall(provider, stockAddr, RH_ABI.stock, 'paused'),
      ethCall(provider, stockAddr, RH_ABI.stock, 'oraclePaused'),
      ethCall(provider, ROBINHOOD_EXPECTED_BEACON, RH_ABI.beacon, 'isBlocked', [addr(wallet)]),
      ethCall(provider, stockAddr, RH_ABI.stock, 'uiMultiplier'),
      ethCall(provider, stockAddr, RH_ABI.stock, 'newUIMultiplier'),
      ethCall(provider, stockAddr, RH_ABI.stock, 'effectiveAt'),
    ]);
    if (!impl.ok) {
      throw new Error('Stock token ' + stockSym + ' implementation mismatch: got ' + impl.implementation + ', expected ' + impl.expected);
    }
    if (paused) throw new Error('Stock token ' + stockSym + ' is paused');
    if (oraclePaused) throw new Error('Stock token ' + stockSym + ' oracle is paused (corporate action)');
    if (blocked) throw new Error('Wallet ' + wallet + ' is blocked on Robinhood Chain registry');
    if (Number(effAt) > nowSec && newMult !== mult) {
      throw new Error('Stock token ' + stockSym + ' has a pending multiplier change at ' + Number(effAt));
    }
  }

  // Quote via QuoterV2
  const [quotedOut] = await ethCall(provider, n.quoter, RH_ABI.quoterV2, 'quoteExactInputSingle', [{
    tokenIn: n.tokens[tokenIn],
    tokenOut: n.tokens[tokenOut],
    amountIn: inAmt,
    fee: Number(fee),
    sqrtPriceLimitX96: 0n,
  }]);
  if (quotedOut <= 0n) throw new Error('QuoterV2 returned zero output');
  const minAllowedOut = (quotedOut * BigInt(10000 - limits.maxSlippageBps)) / 10000n;
  if (minOut < minAllowedOut) {
    const actualSlipBps = Number(((quotedOut - minOut) * 10000n) / quotedOut);
    throw new Error('Swap slippage ' + (actualSlipBps / 100).toFixed(2) + '% exceeds max ' + (limits.maxSlippageBps / 100).toFixed(2) + '%');
  }

  // Oracle price and deviation check
  const inOracleSym = tokenIn === 'WETH' ? 'ETH' : tokenIn;
  const outOracleSym = tokenOut === 'WETH' ? 'ETH' : tokenOut;
  const inHuman = Number(formatUnits(inAmt, ROBINHOOD_TOKEN_DECIMALS[tokenIn]));
  const quoteOutHuman = Number(formatUnits(quotedOut, ROBINHOOD_TOKEN_DECIMALS[tokenOut]));
  let inOracle = null;
  let outOracle = null;
  let swapUsd;
  let devBps = 0;
  if (is247) {
    if (ROBINHOOD_ORACLES[inOracleSym] && !ROBINHOOD_24_7_SYMBOLS.includes(tokenIn)) {
      inOracle = await readOraclePrice(provider, inOracleSym, nowSec);
      if (inOracle.ageSec > limits.maxOracleAgeSec) throw new Error('Oracle ' + inOracleSym + ' is stale (' + inOracle.ageSec + 's)');
      if (inOracle.priceUsd <= 0) throw new Error('Invalid oracle price');
      swapUsd = inHuman * inOracle.priceUsd;
    } else if (ROBINHOOD_ORACLES[outOracleSym] && !ROBINHOOD_24_7_SYMBOLS.includes(tokenOut)) {
      outOracle = await readOraclePrice(provider, outOracleSym, nowSec);
      if (outOracle.ageSec > limits.maxOracleAgeSec) throw new Error('Oracle ' + outOracleSym + ' is stale (' + outOracle.ageSec + 's)');
      if (outOracle.priceUsd <= 0) throw new Error('Invalid oracle price');
      swapUsd = quoteOutHuman * outOracle.priceUsd;
    } else {
      throw new Error('No 24/7 reference oracle available for ' + tokenIn + '/' + tokenOut);
    }
    if (swapUsd > limits.maxSwapUsd + 1e-6) {
      throw new Error('Swap value $' + swapUsd.toFixed(2) + ' exceeds limit $' + limits.maxSwapUsd);
    }
  } else {
    [inOracle, outOracle] = await Promise.all([
      readOraclePrice(provider, inOracleSym, nowSec),
      readOraclePrice(provider, outOracleSym, nowSec),
    ]);
    if (inOracle.ageSec > limits.maxOracleAgeSec) throw new Error('Oracle ' + inOracleSym + ' is stale (' + inOracle.ageSec + 's)');
    if (outOracle.ageSec > limits.maxOracleAgeSec) throw new Error('Oracle ' + outOracleSym + ' is stale (' + outOracle.ageSec + 's)');
    if (inOracle.priceUsd <= 0 || outOracle.priceUsd <= 0) throw new Error('Invalid oracle price');
    swapUsd = inHuman * inOracle.priceUsd;
    if (swapUsd > limits.maxSwapUsd + 1e-6) {
      throw new Error('Swap value $' + swapUsd.toFixed(2) + ' exceeds limit $' + limits.maxSwapUsd);
    }
    const quoteValueOutUsd = quoteOutHuman * outOracle.priceUsd;
    devBps = Math.abs(quoteValueOutUsd - swapUsd) / swapUsd * 10000;
    if (devBps > limits.maxOracleDeviationBps) {
      throw new Error('Swap price deviates ' + (devBps / 100).toFixed(2) + '% from Chainlink oracle (max ' + (limits.maxOracleDeviationBps / 100).toFixed(2) + '%)');
    }
  }

  // Check total holdings on Robinhood Chain if buying/increasing exposure
  if (wallet) {
    const status = await getRobinhoodStatus(wallet, provider);
    if (status.totalValueUsd > limits.maxTotalChainUsd + 1e-6) {
      throw new Error('Robinhood Chain total value $' + status.totalValueUsd.toFixed(2) + ' exceeds cap $' + limits.maxTotalChainUsd);
    }
  }

  // Simulate via eth_call
  if (!skipSimulation) {
    const plan = {
      op: 'uni_swap', chain_id: ROBINHOOD_CHAIN_ID, token: tokenIn, token_out: tokenOut,
      fee: Number(fee), amount: inAmt.toString(), min_amount: minOut.toString(), deadline: String(dl),
    };
    const built = buildRequest(plan, wallet, {
      nonce: '0', gas_limit: '300000', max_fee_per_gas: '100000000', max_priority_fee_per_gas: '1000000', block_time: String(nowSec),
    });
    await provider.call({from: addr(wallet), to: built.tx.to, data: built.tx.data, value: 0n});
  }

  const slippageBps = quotedOut > 0n ? Number(((quotedOut - minOut) * 10000n) / quotedOut) : 0;
  return {
    pool: poolInfo.pool,
    quotedOut: quotedOut.toString(),
    swapUsd: Number(swapUsd.toFixed(4)),
    slippageBps,
    oracleDeviationBps: Number(devBps.toFixed(2)),
    inOracle,
    outOracle,
  };
  } finally {
    if (ownProvider && provider?.destroy) provider.destroy();
  }
}

export async function buildRobinhoodSwapTx(opts) {
  const {
    provider: providerArg, wallet, tokenIn, tokenOut, amountIn, fee: feeArg,
    slippageBps = 50, deadlineSec = 240, limits, nowDate, skipSimulation = false
  } = opts;
  const n = NETWORKS[ROBINHOOD_CHAIN_ID];
  const poolInfo = feeArg !== undefined
    ? findAllowlistedRobinhoodPool(tokenIn, tokenOut, feeArg)
    : ROBINHOOD_POOLS.find(p =>
        (p.pair[0] === tokenIn && p.pair[1] === tokenOut) ||
        (p.pair[0] === tokenOut && p.pair[1] === tokenIn)
      );
  if (!poolInfo) throw new Error('No allowlisted pool for ' + tokenIn + '/' + tokenOut);
  if (slippageBps <= 0 || slippageBps > (limits?.maxSlippageBps ?? DEFAULT_ROBINHOOD_LIMITS.maxSlippageBps)) {
    throw new Error('slippageBps must be between 1 and ' + (limits?.maxSlippageBps ?? DEFAULT_ROBINHOOD_LIMITS.maxSlippageBps));
  }
  const p = providerArg ?? await providerFor(ROBINHOOD_CHAIN_ID);
  const own = !providerArg;
  try {
    const block = await p.getBlock('latest');
    const nowSec = block ? Number(block.timestamp) : Math.floor(Date.now() / 1000);
    const deadline = nowSec + Number(deadlineSec);
    const inAmt = typeof amountIn === 'bigint' ? amountIn : BigInt(amountIn);
    const [quotedOut] = await ethCall(p, n.quoter, RH_ABI.quoterV2, 'quoteExactInputSingle', [{
      tokenIn: n.tokens[tokenIn],
      tokenOut: n.tokens[tokenOut],
      amountIn: inAmt,
      fee: poolInfo.fee,
      sqrtPriceLimitX96: 0n,
    }]);
    const minOut = (quotedOut * BigInt(10000 - Number(slippageBps))) / 10000n;
    const validation = await validateRobinhoodSwap({
      provider: p, wallet, tokenIn, tokenOut, fee: poolInfo.fee,
      amountIn: inAmt, amountOutMinimum: minOut, deadline, blockTime: nowSec,
      limits, nowDate, skipSimulation,
    });
    const plan = {
      op: 'uni_swap', chain_id: ROBINHOOD_CHAIN_ID, token: tokenIn, token_out: tokenOut,
      fee: poolInfo.fee, amount: inAmt.toString(), min_amount: minOut.toString(), deadline: String(deadline),
    };
    const built = buildRequest(plan, wallet, {
      nonce: '0', gas_limit: '300000', max_fee_per_gas: '100000000', max_priority_fee_per_gas: '1000000', block_time: String(nowSec),
    });
    return {
      tx: {from: addr(wallet), to: built.tx.to, data: built.tx.data, value: '0x0'},
      plan,
      pool: poolInfo.pool,
      fee: poolInfo.fee,
      quotedOut: quotedOut.toString(),
      amountOutMinimum: minOut.toString(),
      slippageBps: Number(slippageBps),
      deadline,
      validation,
    };
  } finally {
    if (own) p.destroy();
  }
}

async function runCli() {
  const {positionals, values} = parseArgs({
    allowPositionals: true,
    options: {
      address: {type: 'string'},
      json: {type: 'boolean', default: false},
    },
  });
  const cmd = positionals[0] ?? 'status';
  if (cmd === 'status') {
    const status = await getRobinhoodStatus(values.address ?? null);
    if (values.json) {
      process.stdout.write(JSON.stringify(status, null, 2) + '\n');
    } else {
      console.log(`Robinhood Chain (${status.chainId}) | Wallet: ${status.wallet ?? '(read-only)'}`);
      console.log(`US Market Open: ${status.usMarketOpen} | Registry Paused: ${status.registryPaused} | Wallet Blocked: ${status.walletBlocked}`);
      if (status.nativeEth !== null) console.log(`ETH: ${status.nativeEth} (ETH/USD $${status.ethPriceUsd.toFixed(2)})`);
      console.log(`Total Value: $${status.totalValueUsd.toFixed(2)}`);
      for (const [sym, t] of Object.entries(status.tokens)) {
        const px = t.oracle ? `$${t.oracle.priceUsd.toFixed(2)} (age ${Math.round(t.oracle.ageSec / 60)}m)` : 'n/a';
        const extra = t.uiMultiplier
          ? ` | mult=${Number(t.uiMultiplier).toFixed(6)} | paused=${t.paused} | oraclePaused=${t.oraclePaused} | implOk=${t.implementation?.ok}`
          : '';
        console.log(`  ${sym.padEnd(4)} bal=${t.balance ?? 'n/a'} | px=${px}${extra}`);
      }
    }
    return 0;
  }
  console.error('Usage: node gateway/robinhood.mjs status [--address 0x...] [--json]');
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli().then(c => { process.exitCode = c; }).catch(e => { console.error('Error:', e.message); process.exitCode = 1; });
}
