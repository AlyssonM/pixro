import test from 'node:test';
import assert from 'node:assert/strict';
import {buildRequest, ABI, NETWORKS} from './transactions.mjs';
import {parsePsk, deriveKey, seal, open} from './serial.mjs';
import {gasLimitFor, prepareWithProvider} from './rpc.mjs';

const wallet = '0x1111111111111111111111111111111111111111';
const tf = {nonce:'1',gas_limit:'100000',max_fee_per_gas:'2000000000',max_priority_fee_per_gas:'1000000000',block_time:'1999999700'};
test('Aave supply and approval encode fixed destinations', () => {
  const supply = buildRequest({op:'aave_supply',chain_id:'84532',token:'USDC',amount:'100'},wallet,tf);
  assert.equal(supply.tx.to, NETWORKS['84532'].aave);
  assert.equal(ABI.aave.decodeFunctionData('supply', supply.tx.data)[2], wallet);
  const approve = buildRequest({op:'approve',chain_id:'84532',token:'USDC',amount:'100',fee:1},wallet,tf);
  assert.equal(ABI.erc20.decodeFunctionData('approve',approve.tx.data)[0], NETWORKS['84532'].aave);
  assert.throws(() => buildRequest({op:'approve',chain_id:'84532',token:'USDC',amount:'100',fee:2},wallet,tf));
});
test('swap has a deadline and min output', () => {
  const {tx} = buildRequest({op:'uni_swap',chain_id:'11155111',token:'USDC',token_out:'WETH',amount:'100',min_amount:'90',fee:3000,deadline:'2000000000'},wallet,tf);
  const [deadline, calls] = ABI.router.decodeFunctionData('multicall',tx.data);
  assert.equal(deadline, 2000000000n);
  assert.equal(ABI.router.decodeFunctionData('exactInputSingle',calls[0])[0].amountOutMinimum,90n);
});
test('rejects unexpected fields, chains and precision loss', () => {
  assert.throws(() => buildRequest({op:'native_transfer',chain_id:'1',recipient:wallet,amount:'1'},wallet,tf));
  assert.throws(() => buildRequest({op:'native_transfer',chain_id:'84532',recipient:wallet,amount:1},wallet,tf));
  assert.throws(() => buildRequest({op:'native_transfer',chain_id:'84532',recipient:wallet,amount:'1',token:'USDC'},wallet,tf));
});
test('authenticated frames reject alteration and wrong direction', () => {
  const psk = parsePsk('ab'.repeat(32)), host = Buffer.alloc(32,1), dev = Buffer.alloc(32,2);
  const key = deriveKey(psk,host,dev,'h2d'), frame = seal(key,'h2d',0,Buffer.from('hello'));
  assert.equal(open(key,'h2d',0,frame).toString(),'hello');
  assert.throws(() => open(key,'d2h',0,frame));
  assert.throws(() => open(key,'h2d',1,frame));
  frame[0] ^= 1; assert.throws(() => open(key,'h2d',0,frame));
});
test('native EOA gas and Base token policy', () => {
  assert.equal(gasLimitFor('native_transfer',21000n),21000n);
  assert.throws(() => gasLimitFor('native_transfer',21001n));
  assert.equal(gasLimitFor('aave_supply',100000n),120000n);
  assert.throws(() => buildRequest({op:'aave_supply',chain_id:'84532',token:'WETH',amount:'1'},wallet,tf));
});
test('RPC preparation preserves the native EOA gas limit', async () => {
  const rpc = {
    getTransactionCount: async (_, mode) => { assert.equal(mode,'pending'); return 7; },
    getFeeData: async () => ({maxFeePerGas:2n,maxPriorityFeePerGas:1n}),
    getBlock: async () => ({timestamp:1999999700}),
    getCode: async () => '0x',
    estimateGas: async () => 21000n
  };
  const result = await prepareWithProvider(rpc,{op:'native_transfer',chain_id:'84532',recipient:wallet,amount:'1'},wallet);
  assert.equal(result.request.gas_limit,'21000');
  assert.equal(result.request.nonce,'7');
});
