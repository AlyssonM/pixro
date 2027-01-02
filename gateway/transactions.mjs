import {Interface, getAddress, ZeroAddress, MaxUint256, Transaction, keccak256} from 'ethers';

const address = s => getAddress(s.toLowerCase());
export const NETWORKS = {
  '84532': {
    name: 'Base Sepolia', rpc: 'BASE_SEPOLIA_RPC_URL',
    tokens: {USDC: address('0xba50Cd2A20f6DA35D788639E581bca8d0B5d4D5f'), LINK: address('0x810D46F9a9027E28F9B01F75E2bdde839dA61115')},
    aave: address('0x8bAB6d1b75f19e9eD9fCe8b9BD338844fF79aE27')
  },
  // BNB Chain Testnet: connection / read-only RPC / off-chain signatures only (Aster Testnet).
  // Not in tx-decoder SUPPORTED_CHAINS, so eth_sendTransaction stays rejected on this chain.
  '97': {
    name: 'BNB Chain Testnet', rpc: 'BSC_TESTNET_RPC_URL', defaultRpc: 'https://bsc-testnet-rpc.publicnode.com',
    tokens: {}
  },
  // Mainnets: manual T-Display button by default; autonomous requires BOTH --allow-mainnet-autonomous
  // on the bridge AND an explicitly armed mainnet session on the T-Display.
  // Token decimals: Base/Arbitrum/Polygon USDC = 6 dec; BSC Binance-Peg USDC/USDT = 18 dec (capped at 10e18).
  '8453': {
    name: 'Base', rpc: 'BASE_RPC_URL', defaultRpc: 'https://base-rpc.publicnode.com',
    chainIdHex: '0x2105', isMainnet: true, supportsTransactions: true,
    nativeCurrency: {name: 'Ether', symbol: 'ETH', decimals: 18}, explorer: 'https://basescan.org',
    tokens: {USDC: address('0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913')},
    aave: address('0xA238Dd80C259a72e81d7e4664a9801593F98d1c5')
  },
  '42161': {
    name: 'Arbitrum One', rpc: 'ARBITRUM_RPC_URL', defaultRpc: 'https://arbitrum-one-rpc.publicnode.com',
    chainIdHex: '0xa4b1', isMainnet: true, supportsTransactions: true,
    nativeCurrency: {name: 'Ether', symbol: 'ETH', decimals: 18}, explorer: 'https://arbiscan.io',
    tokens: {
      USDC: address('0xaf88d065e77c8cC2239327C5EDb3A432268e5831'),
      WETH: address('0x82aF49447D8a07e3bd95BD0d56f35241523fBab1')
    },
    aave: address('0x794a61358D6845594F94dc1DB02A252b5b4814aD'),
    acrossSpokePool: address('0xe35e9842fceaCA96570B734083f4a58e8F7C5f2A'),
    acrossPeriphery: address('0x97CCDBea4632140639aD5eA9b944aa034eb15fD4')
  },
  '4663': {
    name: 'Robinhood Chain', rpc: 'ROBINHOOD_RPC_URL', defaultRpc: 'https://rpc.mainnet.chain.robinhood.com',
    chainIdHex: '0x1237', isMainnet: true, supportsTransactions: true,
    nativeCurrency: {name: 'Ether', symbol: 'ETH', decimals: 18}, explorer: 'https://robinhoodchain.blockscout.com',
    tokens: {
      NVDA: address('0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC'),
      SPY:  address('0x117cc2133c37B721F49dE2A7a74833232B3B4C0C'),
      TSLA: address('0x322F0929c4625eD5bAd873c95208D54E1c003b2d'),
      AAPL: address('0xaF3D76f1834A1d425780943C99Ea8A608f8a93f9'),
      USO:  address('0xa30FA36Db767ad9eD3f7a60fC79526fB4d56D344'),
      USDG: address('0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168'),
      WETH: address('0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73')
    },
    factory: address('0x1f7d7550b1b028f7571e69a784071f0205fd2efa'),
    router: address('0xcaf681a66d020601342297493863e78c959e5cb2'),
    manager: address('0x73991a25c818bf1f1128deaab1492d45638de0d3'),
    quoter: address('0x33e885ed0ec9bf04ecfb19341582aadcb4c8a9e7'),
    acrossSpokePool: address('0xD29C85F15DF544bA632C9E25829fd29d767d7978')
  },
  '56': {
    name: 'BNB Smart Chain', rpc: 'BSC_RPC_URL', defaultRpc: 'https://bsc-rpc.publicnode.com',
    chainIdHex: '0x38', isMainnet: true, supportsTransactions: true,
    nativeCurrency: {name: 'BNB', symbol: 'BNB', decimals: 18}, explorer: 'https://bscscan.com',
    tokens: {USDC: address('0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d'), USDT: address('0x55d398326f99059fF775485246999027B3197955')},
    aave: address('0x6807dc923806fE8Fd134338EABCA509979a7e0cB')
  },
  // polygon-bor-rpc.publicnode.com is intercepted by the local antivirus (Kaspersky) on this PC, so drpc is the default.
  '137': {
    name: 'Polygon PoS', rpc: 'POLYGON_RPC_URL', defaultRpc: 'https://polygon.drpc.org',
    chainIdHex: '0x89', isMainnet: true, supportsTransactions: true,
    nativeCurrency: {name: 'POL', symbol: 'POL', decimals: 18}, explorer: 'https://polygonscan.com',
    tokens: {USDC: address('0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359')},
    aave: address('0x794a61358D6845594F94dc1DB02A252b5b4814aD')
  },
  '11155111': {
    name: 'Ethereum Sepolia', rpc: 'ETH_SEPOLIA_RPC_URL',
    tokens: {USDC: address('0x1c7d4b196cb0c7b01d743fbc6116a902379c7238'), WETH: address('0xfff9976782d46cc05630d1f6ebab18b2324d6b14')},
    factory: address('0x0227628f3F023bb0B980b67D528571c95c6DaC1c'),
    router: address('0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E'),
    manager: address('0x1238536071E1c677A632429e3655c799b22cDA52'),
    quoter: address('0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3')
  }
};
export const ABI = {
  erc20: new Interface(['function transfer(address,uint256) returns (bool)', 'function approve(address,uint256) returns (bool)', 'function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function decimals() view returns (uint8)']),
  aave: new Interface(['function supply(address,uint256,address,uint16)', 'function withdraw(address,uint256,address) returns (uint256)', 'function borrow(address,uint256,uint256,uint16,address)', 'function repay(address,uint256,uint256,address) returns (uint256)', 'function getUserAccountData(address) view returns (uint256,uint256,uint256,uint256,uint256,uint256)']),
  router: new Interface(['function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)', 'function multicall(uint256,bytes[]) payable returns (bytes[])']),
  manager: new Interface(['function mint((address token0,address token1,uint24 fee,int24 tickLower,int24 tickUpper,uint256 amount0Desired,uint256 amount1Desired,uint256 amount0Min,uint256 amount1Min,address recipient,uint256 deadline)) payable returns (uint256,uint128,uint256,uint256)', 'function increaseLiquidity((uint256 tokenId,uint256 amount0Desired,uint256 amount1Desired,uint256 amount0Min,uint256 amount1Min,uint256 deadline)) payable returns (uint128,uint256,uint256)', 'function decreaseLiquidity((uint256 tokenId,uint128 liquidity,uint256 amount0Min,uint256 amount1Min,uint256 deadline)) payable returns (uint256,uint256)', 'function collect((uint256 tokenId,address recipient,uint128 amount0Max,uint128 amount1Max)) payable returns (uint256,uint256)', 'function positions(uint256) view returns (uint96,address,address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)', 'function burn(uint256) payable', 'function ownerOf(uint256) view returns (address)']),
  factory: new Interface(['function getPool(address,address,uint24) view returns (address)']),
  pool: new Interface(['function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)', 'function liquidity() view returns (uint128)', 'function tickSpacing() view returns (int24)']),
  quoter: new Interface(['function quoteExactInputSingle((address tokenIn,address tokenOut,uint256 amountIn,uint24 fee,uint160 sqrtPriceLimitX96)) returns (uint256,uint160,uint32,uint256)']),
  weth9: new Interface(['function deposit() payable', 'function withdraw(uint256)']),
  across: new Interface(['function deposit(bytes32 depositor,bytes32 recipient,bytes32 inputToken,bytes32 outputToken,uint256 inputAmount,uint256 outputAmount,uint256 destinationChainId,bytes32 exclusiveRelayer,uint32 quoteTimestamp,uint32 fillDeadline,uint32 exclusivityParameter,bytes message) payable']),
  acrossPeriphery: new Interface(['function depositNative(address spokePool,address depositor,bytes32 recipient,address inputToken,uint256 inputAmount,bytes32 outputToken,uint256 outputAmount,uint256 destinationChainId,bytes32 exclusiveRelayer,uint32 quoteTimestamp,uint32 fillDeadline,uint32 exclusivityParameter,bytes message) payable'])
};
const ops = new Set(['native_transfer','erc20_transfer','approve','aave_supply','aave_withdraw','uni_swap','uni_mint','uni_increase','uni_decrease','uni_collect','aave_borrow','aave_repay','weth_wrap','weth_unwrap','across_deposit','across_deposit_native','uni_burn']);
const fields = new Set(['op','chain_id','token','token_out','recipient','amount','amount2','min_amount','min_amount2','position_id','liquidity','deadline','dest_chain_id','quote_timestamp','fee','tick_lower','tick_upper','autonomous']);
const UINT64 = (1n << 64n) - 1n;
const MAX_USD_18 = 10000000000000000000n;
function uint(v, name, max = UINT64) {
  if (typeof v !== 'string' || !/^(0|[1-9][0-9]*)$/.test(v)) throw new Error(name + ' must be an unsigned decimal string');
  const n = BigInt(v); if (n > max) throw new Error(name + ' exceeds supported range'); return n;
}
function int(v, name, low, high) {
  if (!Number.isSafeInteger(v) || v < low || v > high) throw new Error(name + ' outside supported range'); return v;
}
function token(n, v) {
  if (typeof v !== 'string') throw new Error('Token is required');
  const a = n.tokens[v.toUpperCase()] ?? address(v);
  if (!Object.values(n.tokens).includes(a)) throw new Error('Token is not allowlisted for this chain');
  return a;
}
export function buildRequest(plan, wallet, txFields) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('Plan must be an object');
  for (const key of Object.keys(plan)) if (!fields.has(key)) throw new Error('Unknown plan field: ' + key);
  if (!ops.has(plan.op)) throw new Error('Unsupported operation');
  const n = NETWORKS[plan.chain_id]; if (!n || typeof plan.chain_id !== 'string') throw new Error('Unsupported chain_id');
  wallet = address(wallet);
  const checkedFields = {};
  for (const k of ['nonce','gas_limit','max_fee_per_gas','max_priority_fee_per_gas']) checkedFields[k] = uint(txFields?.[k],k).toString();
  if (BigInt(checkedFields.gas_limit) === 0n || BigInt(checkedFields.max_fee_per_gas) < BigInt(checkedFields.max_priority_fee_per_gas)) throw new Error('Invalid gas fields');
  const r = {op: plan.op, chain_id: plan.chain_id, ...checkedFields};
  if (txFields.block_time !== undefined) r.block_time = uint(txFields.block_time,'block_time').toString();
  if (plan.autonomous !== undefined) {
    if (typeof plan.autonomous !== 'boolean') throw new Error('autonomous must be boolean');
    r.autonomous = plan.autonomous;
  }
  let to, data = '0x', value = 0n;
  const setUint = (k, max = UINT64) => { const v = uint(plan[k], k, max); r[k] = v.toString(); return v; };
  const setToken = k => (r[k] = token(n, plan[k]));
  const setRecipient = () => {
    if (typeof plan.recipient !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(plan.recipient)) throw new Error('Valid recipient required');
    const a = address(plan.recipient); if (a === ZeroAddress) throw new Error('Zero recipient forbidden'); r.recipient = a; return a;
  };
  const enc = (abi, fn, args) => abi.encodeFunctionData(fn, args);
  const fee = () => { const f = int(plan.fee, 'fee', 0, 10000); if (![100,500,3000,10000].includes(f)) throw new Error('Unsupported pool fee'); r.fee = f; return f; };
  const deadline = () => {
    const d = setUint('deadline');
    if (!r.block_time || d < BigInt(r.block_time) || d > BigInt(r.block_time) + 600n) throw new Error('Deadline must be within 600 seconds of latest block');
    return d;
  };
  const op = plan.op;
  if (op === 'native_transfer') { to = setRecipient(); value = setUint('amount'); }
  if (op === 'erc20_transfer') { to = setToken('token'); const amt = setUint('amount'); if (plan.chain_id === '56' && amt > MAX_USD_18) throw new Error('BSC stablecoin amount exceeds policy'); data = enc(ABI.erc20, 'transfer', [setRecipient(), amt]); }
  if (op === 'weth_wrap' || op === 'weth_unwrap') {
    if (plan.chain_id !== '11155111' || !n.tokens.WETH) throw new Error('WETH wrap/unwrap requires Ethereum Sepolia');
    const a = setUint('amount');
    if (a === 0n || a > 5000000000000000000n) throw new Error('WETH amount exceeds policy');
    to = n.tokens.WETH;
    if (op === 'weth_wrap') { data = '0xd0e30db0'; value = a; }
    else { data = enc(ABI.weth9, 'withdraw', [a]); value = 0n; }
  }
  if (op === 'approve') {
    to = setToken('token'); const spender = int(plan.fee, 'fee (spender selector)', 1, 4);
    const target = spender === 1 ? n.aave : spender === 2 ? n.manager : spender === 3 ? n.router : n.acrossSpokePool;
    if (!target) throw new Error('Spender unavailable on chain');
    if (spender === 1 && plan.chain_id === '84532' && to !== n.tokens.USDC && to !== n.tokens.LINK) throw new Error('Base approval token is not allowed');
    const approved = setUint('amount');
    if (spender === 1 && to === n.tokens.LINK && approved > 10000000000000000000n) throw new Error('LINK amount exceeds policy');
    if (plan.chain_id === '56' && approved > MAX_USD_18) throw new Error('BSC stablecoin amount exceeds policy');
    if (spender === 4 && approved > 20000000n) throw new Error('Across approval amount exceeds policy');
    r.fee = spender; data = enc(ABI.erc20, 'approve', [target, approved]);
  }
  if (op.startsWith('aave_')) {
    if (!n.aave) throw new Error('Aave unavailable on chain');
    to = n.aave; const t = setToken('token'), a = setUint('amount');
    if (op === 'aave_borrow' || op === 'aave_repay') {
      if (plan.chain_id !== '84532' || t !== n.tokens.LINK) throw new Error('Aave borrow and repay require Base Sepolia LINK');
      if (a === 0n || a > 10000000000000000000n) throw new Error('LINK amount exceeds policy');
      data = op === 'aave_borrow' ? enc(ABI.aave, 'borrow', [t,a,2,0,wallet]) : enc(ABI.aave, 'repay', [t,a,2,wallet]);
    } else {
      const okBsc = plan.chain_id === '56' && (t === n.tokens.USDC || t === n.tokens.USDT);
      if (t !== n.tokens.USDC && !okBsc) throw new Error('Aave supply and withdraw require USDC (or USDT on BSC)');
      if (plan.chain_id === '56' && a > MAX_USD_18) throw new Error('BSC stablecoin amount exceeds policy');
      data = op === 'aave_supply' ? enc(ABI.aave, 'supply', [t,a,wallet,0]) : enc(ABI.aave, 'withdraw', [t,a,wallet]);
    }
  }
  if (op.startsWith('uni_')) {
    if (op === 'uni_swap' ? !n.router : !n.manager) throw new Error('Uniswap unavailable on chain');
    to = op === 'uni_swap' ? n.router : n.manager;
    if (op === 'uni_swap') {
      const a = setToken('token'), b = setToken('token_out'); if (a === b) throw new Error('Tokens must differ');
      const f = fee();
      const amt = setUint('amount'), minAmt = setUint('min_amount');
      if (amt === 0n) throw new Error('Swap amount must be > 0');
      if (minAmt === 0n) throw new Error('Swap min_amount must be > 0');
      const d = deadline();
      if (plan.chain_id === '4663' && d > BigInt(r.block_time) + 300n) throw new Error('Robinhood Chain swap deadline must be within 300 seconds');
      const inner = enc(ABI.router, 'exactInputSingle', [[a,b,f,wallet,amt,minAmt,0]]);
      data = enc(ABI.router, 'multicall', [d,[inner]]);
    } else if (op === 'uni_mint') {
      const a = setToken('token'), b = setToken('token_out'); if (BigInt(a) >= BigInt(b)) throw new Error('Mint tokens must be sorted by address');
      const f = fee(), lo = int(plan.tick_lower,'tick_lower',-887272,887272), hi = int(plan.tick_upper,'tick_upper',-887272,887272);
      if (lo >= hi) throw new Error('Invalid tick range'); r.tick_lower = lo; r.tick_upper = hi;
      data = enc(ABI.manager, 'mint', [[a,b,f,lo,hi,setUint('amount'),setUint('amount2'),setUint('min_amount'),setUint('min_amount2'),wallet,deadline()]]);
    } else if (op === 'uni_increase') {
      const a = setToken('token'), b = setToken('token_out'); if (BigInt(a) >= BigInt(b)) throw new Error('Position tokens must be sorted');
      fee();
      data = enc(ABI.manager,'increaseLiquidity',[[setUint('position_id'),setUint('amount'),setUint('amount2'),setUint('min_amount'),setUint('min_amount2'),deadline()]]);
    } else if (op === 'uni_decrease') {
      const a = setToken('token'), b = setToken('token_out'); if (BigInt(a) >= BigInt(b)) throw new Error('Position tokens must be sorted');
      fee();
      data = enc(ABI.manager,'decreaseLiquidity',[[setUint('position_id'),setUint('liquidity'),setUint('min_amount'),setUint('min_amount2'),deadline()]]);
    } else if (op === 'uni_collect') {
      const a = setToken('token'), b = setToken('token_out'); if (BigInt(a) >= BigInt(b)) throw new Error('Position tokens must be sorted');
      fee(); deadline();
      data = enc(ABI.manager,'collect',[[setUint('position_id'),wallet,(1n<<128n)-1n,(1n<<128n)-1n]]);
    } else if (op === 'uni_burn') {
      const a = setToken('token'), b = setToken('token_out'); if (BigInt(a) >= BigInt(b)) throw new Error('Position tokens must be sorted');
      fee(); deadline();
      data = enc(ABI.manager,'burn',[setUint('position_id')]);
    }
  }
  if (op === 'across_deposit' || op === 'across_deposit_native') {
    const pad32 = a => '0x' + address(a).slice(2).toLowerCase().padStart(64, '0');
    const destChain = setUint('dest_chain_id');
    const dn = NETWORKS[destChain.toString()];
    if (!dn) throw new Error('Unsupported Across destination chain');
    const inTok = setToken('token');
    const outTok = token(dn, plan.token_out); r.token_out = outTok;
    const amt = setUint('amount'), minAmt = setUint('min_amount');
    if (amt === 0n || minAmt === 0n || minAmt > amt) throw new Error('Invalid Across deposit amounts');
    const qts = setUint('quote_timestamp', 0xffffffffn);
    const dl = setUint('deadline', 0xffffffffn);
    if (qts === 0n || dl <= qts) throw new Error('Invalid Across timestamps');
    if (r.block_time && (dl <= BigInt(r.block_time) || dl - BigInt(r.block_time) > 21600n)) throw new Error('Across fillDeadline out of range');
    const exclParam = int(plan.fee ?? 0, 'fee (exclusivityParameter)', 0, 0xffffffff);
    r.fee = exclParam;
    const relayer = plan.recipient === undefined ? ZeroAddress : address(plan.recipient);
    if (plan.recipient !== undefined) r.recipient = relayer;
    if (op === 'across_deposit') {
      if (!n.acrossSpokePool) throw new Error('Across SpokePool unavailable on chain');
      const okRoute = (plan.chain_id === '42161' && destChain === 4663n && inTok === n.tokens.USDC && outTok === dn.tokens.USDG)
        || (plan.chain_id === '4663' && destChain === 42161n && inTok === n.tokens.USDG && outTok === dn.tokens.USDC);
      if (!okRoute) throw new Error('Across token route is not allowlisted');
      if (amt > 20000000n) throw new Error('Across USD deposit exceeds $20 policy limit');
      to = n.acrossSpokePool;
      data = enc(ABI.across, 'deposit', [pad32(wallet), pad32(wallet), pad32(inTok), pad32(outTok), amt, minAmt, destChain, pad32(relayer), Number(qts), Number(dl), exclParam, '0x']);
    } else {
      if (plan.chain_id !== '42161' || destChain !== 4663n || !n.acrossPeriphery || !n.acrossSpokePool) throw new Error('Across native deposit only supported Arbitrum -> Robinhood Chain');
      if (inTok !== n.tokens.WETH || outTok !== dn.tokens.WETH) throw new Error('Across native deposit requires WETH -> WETH route');
      if (amt > 20000000000000000n) throw new Error('Across native ETH deposit exceeds 0.02 ETH policy limit');
      to = n.acrossPeriphery;
      value = amt;
      data = enc(ABI.acrossPeriphery, 'depositNative', [n.acrossSpokePool, wallet, pad32(wallet), inTok, amt, pad32(outTok), minAmt, destChain, pad32(relayer), Number(qts), Number(dl), exclParam, '0x']);
    }
  }
  if (!to) throw new Error('Missing transaction destination');
  for (const key of Object.keys(plan)) if (!(key in r)) throw new Error('Field not used by operation: ' + key);
  if (BigInt(r.nonce) > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Nonce exceeds supported range');
  return {request: r, tx: {chainId: BigInt(r.chain_id), nonce: Number(BigInt(r.nonce)), gasLimit: BigInt(r.gas_limit), maxFeePerGas: BigInt(r.max_fee_per_gas), maxPriorityFeePerGas: BigInt(r.max_priority_fee_per_gas), type: 2, to, data, value}};
}
export function verifySigned(raw, plan, wallet, txFields) {
  const expected = buildRequest(plan, wallet, txFields).tx, actual = Transaction.from(raw);
  if (!actual.isSigned() || actual.from !== address(wallet)) throw new Error('Unexpected signer');
  for (const k of ['type','chainId','nonce','gasLimit','maxFeePerGas','maxPriorityFeePerGas','to','data','value']) {
    if (actual[k] !== expected[k]) throw new Error('Signed transaction differs in ' + k);
  }
  if (actual.accessList?.length) throw new Error('Unexpected access list');
  return keccak256(raw);
}
