import test from 'node:test';
import assert from 'node:assert/strict';
import {createECDH,createHash,createHmac} from 'node:crypto';
import {beginPair} from './pair-usb.mjs';
import {SigningKey,getBytes} from 'ethers';

test('USB pairing commits before the device responds and saves only on proof',()=>{
  const host=beginPair();
  const dev=createECDH('secp256k1');
  const pub=dev.generateKeys(undefined,'compressed');
  const session=host.receive('P2 '+pub.toString('hex'));
  const peer=Buffer.from(session.request.slice(3).trim(),'hex');
  const sha=b=>createHash('sha256').update(b).digest();
  const h=(k,b)=>createHmac('sha256',k).update(b).digest();
  assert.equal(host.request,'P1 '+sha(peer).toString('hex')+'\n');
  const point=new SigningKey(dev.getPrivateKey()).computeSharedSecret(peer);
  const key=h(sha(getBytes(SigningKey.computePublicKey(point,true))),Buffer.concat([peer,pub]));
  assert.equal(session.code.replace('-',''),h(key,'BotWallet/check/v1').toString('hex').slice(0,8));
  let saved=false;
  session.finish('P4 '+h(key,'BotWallet/saved/v1').toString('hex'),k=>{assert.deepEqual(k,key); saved=true;});
  assert.equal(saved,true);
});
test('USB pairing rejects invalid peer, cancellation and wrong confirmation',()=>{
  const dev=createECDH('secp256k1');
  const frame='P2 '+dev.generateKeys('hex','compressed');
  assert.throws(()=>beginPair().receive('P2 invalid'));
  for(const reply of ['P4 CANCEL','P4 '+'00'.repeat(32)]) {
    let saved=false;
    assert.throws(()=>beginPair().receive(frame).finish(reply,()=>{saved=true;}));
    assert.equal(saved,false);
  }
});
