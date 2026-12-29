import {readFile} from 'node:fs/promises';
import {device} from './rpc.mjs';

// This entry point intentionally has no command-line or environment secret input.
async function hidden(prompt) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error('Owner commands require an interactive terminal');
  process.stderr.write(prompt);
  const input = process.stdin, wasRaw = input.isRaw;
  input.setRawMode(true); input.resume(); input.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value = '';
    const finish = (error) => {
      input.off('data', onData); input.setRawMode(wasRaw); input.pause(); process.stderr.write('\n');
      if (error) reject(error); else resolve(value);
    };
    const onData = chunk => {
      for (const c of chunk) {
        if (c === '\u0003' || c === '\u0004') return finish(new Error('Cancelled'));
        if (c === '\r' || c === '\n') return finish();
        if (c === '\u007f' || c === '\b') value = Array.from(value).slice(0,-1).join('');
        else if (c >= ' ' && c !== '\u001b') value += c;
      }
    };
    input.on('data', onData);
  });
}

const ARM_FLAGS = new Set(['preset','ops','chains','hours','max-sigs','usdc-op','usdc-total','weth-op','weth-total','gas-wei','policy']);
const PRESETS = {
  aave: {},
  swap: {chains:'11155111', ops:'uni_swap', duration_s:'86400', max_sigs:'20', usdc_op:'1000000', usdc_total:'5000000', weth_op:'1000000000000000', weth_total:'5000000000000000', gas_wei:'5000000000000000'},
  lp: {chains:'11155111', ops:'uni_mint,uni_increase,uni_decrease,uni_collect', duration_s:'86400', max_sigs:'20', usdc_op:'2000000', usdc_total:'10000000', weth_op:'1000000000000000', weth_total:'5000000000000000', gas_wei:'5000000000000000'},
  weth: {chains:'11155111', ops:'weth_wrap,weth_unwrap', duration_s:'86400', max_sigs:'20', usdc_op:'0', usdc_total:'0', weth_op:'1000000000000000', weth_total:'5000000000000000', gas_wei:'5000000000000000'},
  all: {chains:'84532,11155111', ops:'aave_approve,aave_supply,aave_withdraw,aave_repay,uni_swap,uni_mint,uni_increase,uni_decrease,uni_collect,weth_wrap,weth_unwrap,uni_approve', duration_s:'86400', max_sigs:'20', usdc_op:'2000000', usdc_total:'10000000', weth_op:'1000000000000000', weth_total:'5000000000000000', gas_wei:'5000000000000000'}
};

const CEILINGS = {
  duration_s: 604800n,
  max_sigs: 500n,
  gas_wei: 500000000000000000n,
  usdc_op: 100000000000n,
  usdc_total: 500000000000n,
  weth_op: 5000000000000000000n,
  weth_total: 10000000000000000000n
};
const SAFE = {
  duration_s: 86400n,
  max_sigs: 50n,
  gas_wei: 10000000000000000n,
  usdc_op: 100000000n,
  usdc_total: 500000000n,
  weth_op: 5000000000000000n,
  weth_total: 10000000000000000n
};
const DEFAULTS = {
  duration_s: '86400',
  max_sigs: '20',
  usdc_op: '1000000',
  usdc_total: '5000000',
  weth_op: '0',
  weth_total: '0',
  gas_wei: '5000000000000000'
};
const AUTONOMOUS_OPS = new Set(['aave_approve','aave_supply','aave_withdraw','aave_repay','uni_swap','uni_mint','uni_increase','uni_decrease','uni_collect','weth_wrap','weth_unwrap','uni_approve']);

export function highLimits(policy) {
  const value = key => BigInt(policy[key] ?? DEFAULTS[key]);
  return Object.keys(SAFE).some(key => value(key) > SAFE[key]);
}

function decimal(value, name) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) throw new Error(name + ' must be an unsigned decimal string in base units');
  return value;
}

function parseArmArgs(extra) {
  const flags = {};
  for (let i = 0; i < extra.length; i++) {
    const arg = extra[i];
    if (!arg.startsWith('--')) throw new Error('Unknown arm argument: ' + arg);
    const key = arg.slice(2);
    if (!ARM_FLAGS.has(key)) throw new Error('Unknown arm option: --' + key);
    const value = extra[++i];
    if (value === undefined || value.startsWith('--')) throw new Error('Missing value for --' + key);
    if (flags[key] !== undefined) throw new Error('Duplicate arm option: --' + key);
    flags[key] = value;
  }
  return flags;
}

async function armPayload(extra) {
  const flags = parseArmArgs(extra);
  if (flags.policy && Object.keys(flags).length !== 1) throw new Error('Use --policy alone');
  let policy = {};
  if (flags.policy) {
    policy = JSON.parse(await readFile(flags.policy, 'utf8'));
    if (!policy || typeof policy !== 'object' || Array.isArray(policy)) throw new Error('Policy file must be a JSON object');
  } else if (flags.preset) {
    if (!PRESETS[flags.preset]) throw new Error('Unknown preset. Use aave, swap, lp, weth, or all');
    policy = {...PRESETS[flags.preset]};
  }
  const map = {ops:'ops', chains:'chains', 'max-sigs':'max_sigs', 'usdc-op':'usdc_op', 'usdc-total':'usdc_total', 'weth-op':'weth_op', 'weth-total':'weth_total', 'gas-wei':'gas_wei'};
  for (const [flag, key] of Object.entries(map)) if (flags[flag] !== undefined) policy[key] = flags[flag];
  if (flags.hours !== undefined) {
    const hours = decimal(flags.hours, '--hours');
    if (hours === '0' || BigInt(hours) > 168n) throw new Error('--hours must be from 1 to 168');
    policy.duration_s = String(BigInt(hours) * 3600n);
  }
  const allowed = new Set(['chains','ops','duration_s','max_sigs','usdc_op','usdc_total','weth_op','weth_total','gas_wei']);
  for (const key of Object.keys(policy)) if (!allowed.has(key)) throw new Error('Unknown policy field: ' + key);
  for (const key of ['duration_s','max_sigs','usdc_op','usdc_total','weth_op','weth_total','gas_wei']) {
    if (policy[key] !== undefined) policy[key] = decimal(String(policy[key]), key);
  }
  for (const key of ['chains','ops']) if (policy[key] !== undefined && typeof policy[key] !== 'string') throw new Error(key + ' must be a string');
  if (policy.ops !== undefined) {
    const names = policy.ops.split(',');
    if (!names.length || names.some(name => !AUTONOMOUS_OPS.has(name)) || new Set(names).size !== names.length) throw new Error('Unsupported autonomous operation');
  }
  if (policy.chains !== undefined) {
    const names = policy.chains.split(',');
    const allowedChains = new Set(['84532','11155111','8453','42161','56','137']);
    if (!names.length || names.some(name => !allowedChains.has(name)) || new Set(names).size !== names.length) throw new Error('Unsupported autonomous chain');
  }
  for (const [key, ceiling] of Object.entries(CEILINGS)) {
    if (policy[key] === undefined) continue;
    const value = BigInt(policy[key]);
    if (value > ceiling) throw new Error(key + ' exceeds firmware ceiling');
    if ((key === 'duration_s' || key === 'max_sigs' || key === 'gas_wei') && value === 0n) throw new Error(key + ' must be positive');
  }
  if (policy.usdc_op !== undefined && policy.usdc_total !== undefined && BigInt(policy.usdc_op) > BigInt(policy.usdc_total)) throw new Error('usdc_op exceeds usdc_total');
  if (policy.weth_op !== undefined && policy.weth_total !== undefined && BigInt(policy.weth_op) > BigInt(policy.weth_total)) throw new Error('weth_op exceeds weth_total');
  return {op:'arm', ...policy};
}

async function main() {
  const [op, ...extra] = process.argv.slice(2);
  if (op === 'arm') parseArmArgs(extra);
  else if (extra.length || !['disarm','set_time','menu','lock'].includes(op))
    throw new Error('Use arm|disarm|set_time|menu|lock. Import only on the T-Display.');
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error('Owner commands require an interactive terminal');
  if (op === 'menu' || op === 'lock') return device({op});
  if (op === 'set_time') {
    const epoch = String(Math.floor(Date.now()/1000));
    process.stderr.write('Host time is ' + new Date(Number(epoch)*1000).toISOString() + ' (epoch ' + epoch + '). Verify this time on the device before approving.\n');
    if ((await hidden('Type SET_TIME to continue: ')) !== 'SET_TIME') throw new Error('Cancelled');
    return device({op, epoch_seconds:epoch}, 120000);
  }
  if (op === 'arm' || op === 'disarm') {
    const payload = op === 'arm' ? await armPayload(extra) : {op};
    const MAINNET_IDS = new Set(['8453','42161','56','137']);
    const hasMainnet = op === 'arm' && typeof payload.chains === 'string' && payload.chains.split(',').some(c => MAINNET_IDS.has(c));
    const elevated = op === 'arm' && highLimits(payload);
    const word = op === 'arm' ? (hasMainnet ? (elevated ? 'ARM_MAINNET_HIGH' : 'ARM_MAINNET') : elevated ? 'ARM_HIGH' : 'ARM') : op.toUpperCase();
    process.stderr.write(op === 'arm' ? 'Arm autonomous policy. Review chains, operations, duration and budgets on the device. Physical approval required.\n' + JSON.stringify(payload) + '\n' + (hasMainnet ? 'MAINNET WARNING: REAL FUNDS ARE AT RISK on selected mainnet chain(s).\n' : '') + (elevated ? 'HIGH LIMITS: this grant exceeds the standard safe thresholds.\n' : '') : 'Disarm the autonomous session.\n');
    if ((await hidden('Type ' + word + ' to continue: ')) !== word) throw new Error('Cancelled');
    return device(payload, 120000);
  }
}
import {pathToFileURL} from 'node:url';
const invoked = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) main().then(r => process.stdout.write(JSON.stringify({ok:true, ...(r.address ? {address:r.address} : {})}) + '\n'))
  .catch(e => { process.stderr.write('Error: ' + e.message + '\n'); process.exitCode = 1; });
