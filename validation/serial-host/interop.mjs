import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {spawn} from 'node:child_process';
import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import {createInterface} from 'node:readline';
import {requestDevice, parsePsk, deriveKey, seal, open} from '../../gateway/serial.mjs';

// Runs the unmodified firmware transport over a local child-process pipe.
class PipeSerial extends EventEmitter {
  constructor(tamper = false) { super(); this.tamper = tamper; this.isOpen = false; }
  open(done) {
    this.child = spawn(process.env.SERIAL_HARNESS, [], {stdio:['pipe','pipe','inherit']});
    this.child.stdout.on('data', data => this.emit('data',data));
    this.child.on('error', e => this.emit('error',e));
    this.child.stdin.on('error', e => this.emit('error',e));
    this.isOpen = true; done();
  }
  write(line, done) {
    if (this.tamper && line.startsWith('E1 ')) {
      const i = line.length - 3;
      line = line.slice(0,i) + (line[i] === '0' ? '1' : '0') + line.slice(i+1);
    }
    this.child.stdin.write(line, done);
  }
  close(done) { this.isOpen = false; this.child.stdin.end(); done(); }
}
const psk = parsePsk('ab'.repeat(32));
const run = (payload, key = psk, tamper = false) => requestDevice({
  port:'pipe-test', psk:key, timeoutMs:1000, serialFactory:() => new PipeSerial(tamper)
}, payload);
if (!process.env.SERIAL_HARNESS) throw new Error('Set SERIAL_HARNESS to the compiled local test binary');
for (const passphrase of ['plain test', 'é漢字🗝'.normalize('NFKD'), 'é'.normalize('NFKD').repeat(40)]) {
  const payload = {op:'provision', mnemonic:'abandon '.repeat(11)+'about', passphrase};
  assert.deepEqual(await run(payload), payload);
}
await assert.rejects(run({op:'status'}, Buffer.alloc(32,1)), /authentication failed/);
await assert.rejects(run({op:'status'}, psk, true), /timed out/);
// Exercise a multi-frame session and confirm that a replay invalidates it.
const child = spawn(process.env.SERIAL_HARNESS, [], {stdio:['pipe','pipe','inherit']});
const reader = createInterface({input:child.stdout});
const iterator = reader[Symbol.asyncIterator]();
const write = line => child.stdin.write(line + '\n');
async function line(ms = 1000) {
  let timer;
  try {
    return await Promise.race([iterator.next().then(r => {
      if (r.done) throw new Error('Unexpected EOF'); return r.value;
    }), new Promise((_,reject) => { timer=setTimeout(() => reject(new Error('timeout')),ms); })]);
  } finally { clearTimeout(timer); }
}
try {
  const host=randomBytes(32);
  write('H1 '+host.toString('hex'));
  const match=/^D1 ([0-9a-f]{64}) ([0-9a-f]{64})$/.exec(await line());
  assert.ok(match);
  const dev=Buffer.from(match[1],'hex');
  const mac = role => createHmac('sha256',psk).update('wallet-serial-v1/'+role).update(host).update(dev).digest();
  assert.ok(timingSafeEqual(mac('device'),Buffer.from(match[2],'hex')));
  write('H2 '+mac('host').toString('hex'));
  const tx=deriveKey(psk,host,dev,'h2d'), rx=deriveKey(psk,host,dev,'d2h');
  const frames=[];
  for (let seq=0; seq<2; seq++) {
    const plain=Buffer.from(JSON.stringify({seq}));
    const frame='E1 '+seq+' '+seal(tx,'h2d',seq,plain).toString('hex'); frames.push(frame); write(frame);
    const reply=await line(), m=/^E1 (\d+) ([0-9a-f]+)$/.exec(reply);
    assert.ok(m); assert.equal(Number(m[1]),seq);
    assert.deepEqual(open(rx,'d2h',seq,Buffer.from(m[2],'hex')),plain);
  }
  write(frames[1]); write('E1 2 '+seal(tx,'h2d',2,Buffer.from('{}')).toString('hex'));
  await assert.rejects(line(150), /timeout/);
} finally { child.stdin.end(); reader.close(); }
console.log('Firmware C / Node serial transport interop passed, including UTF-8, tampering and replay');
