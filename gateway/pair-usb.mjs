import {createECDH, createHash, createHmac, timingSafeEqual} from 'node:crypto';
import {SigningKey, getBytes} from 'ethers';
import {spawnSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import {WindowsUart} from './windows-uart.mjs';

const digest = b => createHash('sha256').update(b).digest();
const mac = (k,b) => createHmac('sha256',k).update(b).digest();

export function beginPair() {
  const host=createECDH('secp256k1');
  const pub=host.generateKeys(undefined,'compressed');
  return {
    request:'P1 '+digest(pub).toString('hex')+'\n',
    receive(frame) {
      if (!/^P2 0[23][a-f0-9]{64}$/.test(frame)) throw Error('Invalid USB response.');
      const peer=Buffer.from(frame.slice(3),'hex');
      // libwally ECDH returns SHA256 of the compressed shared point.
      const point=getBytes(new SigningKey(host.getPrivateKey()).computeSharedSecret(peer));
      const shared=digest(getBytes(SigningKey.computePublicKey(point,true)));
      const key=mac(shared,Buffer.concat([pub,peer]));
      point.fill(0); shared.fill(0);
      const code=mac(key,'BotWallet/check/v1').subarray(0,4).toString('hex');
      return {
        code:code.slice(0,4)+'-'+code.slice(4),
        request:'P3 '+pub.toString('hex')+'\n',
        finish(reply,save) {
          try {
            if(!/^P4 [a-f0-9]{64}$/.test(reply) ||
                !timingSafeEqual(mac(key,'BotWallet/saved/v1'),Buffer.from(reply.slice(3),'hex')))
              throw Error('Pairing cancelled or unconfirmed.');
            save(key);
          } finally { key.fill(0); }
        }
      };
    }
  };
}

export function saveProfile(path,key) {
  mkdirSync(dirname(path),{recursive:true});
  const script = "$ErrorActionPreference='Stop'; $s=ConvertTo-SecureString ([Console]::ReadLine()) -AsPlainText -Force; try { $s | ConvertFrom-SecureString | Set-Content -Encoding ASCII -NoNewline -LiteralPath $env:PIXRO_OUTPUT } finally { $s.Dispose() }";
  const env={...process.env,PIXRO_OUTPUT:path};
  for(const name of Object.keys(env)) if(name.toLowerCase()==="psmodulepath") delete env[name];
  const r=spawnSync('powershell.exe',['-NoProfile','-Command',script],{
    input:key.toString('hex')+'\n',env,windowsHide:true
  });
  if(r.status!==0) throw Error('Failed to save the Windows profile. Repeat PAIR USB.');
}

async function pair(port,path) {
  if(!/^COM\d+$/i.test(port) || !path) throw Error('Specify the port and profile.');
  const uart=new WindowsUart(port,115200);
  const initial=beginPair();
  console.log('Unlock Pixro and select PAIR USB. Waiting on '+port+'...');
  try {
    await new Promise((resolve,reject)=>{
      let pending='',session;
      const timer=setTimeout(()=>reject(Error('Timed out.')),430000);
      uart.on('error',reject);
      uart.once('close',()=>{clearTimeout(timer); reject(Error('Port closed or timed out.'));});
      uart.on('data',chunk=>{
        pending+=chunk.toString('ascii');
        if(!pending.includes('\n')) return;
        const frame=pending.trim(); pending='';
        try {
          if(!session) {
            session=initial.receive(frame);
            console.log('\n   CODE:  '+session.code+'\n\nCompare with the device. If the codes match, hold Bottom for one second and release.\nIf they differ, cancel with Top.');
            uart.write(session.request);
          } else {
            session.finish(frame,key=>saveProfile(path,key));
            clearTimeout(timer);
            resolve();
          }
        } catch(e){ reject(e); }
      });
      uart.open(()=>uart.write(initial.request));
    });
    console.log('Pairing saved. Unlock Pixro again.');
  } finally { if(uart.isOpen) uart.close(()=>{}); }
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  pair(...process.argv.slice(2)).catch(e=>{console.error(e.message); process.exitCode=1;});
