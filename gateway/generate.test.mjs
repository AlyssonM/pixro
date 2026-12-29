import test from 'node:test';
import assert from 'node:assert/strict';
import {chain,curbyPulse,generateWallet} from './generate.mjs';
import {normalizeMnemonic} from './provision-input.mjs';

const pulse = {stage:'randomness',round:1,timestamp:'2025-08-22T19:42:38Z',
  randomness:{'/':{bytes:Buffer.alloc(64,7).toString('base64url')}}};
const response = (index,payload,id=chain) => ({ok:true,json:async()=>({
  data:{content:{chain:{'/':id},index,payload}}
})});
test('CURBy skips unfinished pulse and rejects wrong chain or invalid payload',async()=>{
  const p=await curbyPulse(async url=>url.endsWith('/latest')?
    response(5,{stage:'precommit'}):response(4,pulse));
  assert.equal(p.index,4);
  assert.equal(p.digest.length,64);
  await assert.rejects(curbyPulse(async()=>response(4,pulse,'other')));
  await assert.rejects(curbyPulse(async()=>response(4,{...pulse,randomness:null})));
  await assert.rejects(curbyPulse(async()=>({ok:false})));
});
test('only device receives generation inputs and terminal output is limited to address',async()=>{
  const pcValues=new Set();
  const address='0x'+'11'.repeat(20);
  const mock=async request=>{
    assert.deepEqual(Object.keys(request).sort(),['curby','op','passphrase','pc','words']);
    assert.ok([12,24].includes(request.words));
    assert.match(request.pc,/^[0-9a-f]{64}$/);
    pcValues.add(request.pc);
    return {address,mnemonic:'discard',seed:'discard'};
  };
  for (const n of [12,24]) {
    assert.deepEqual(await generateWallet(n,'test',{digest:'ab'.repeat(32)},mock),{address});
  }
  assert.equal(pcValues.size,2);
  await assert.rejects(generateWallet(18,'test',{},mock));
  const words='abandon '.repeat(23)+'art';
  assert.equal(normalizeMnemonic(words),words);
});
