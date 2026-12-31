import {WindowsUart} from './windows-uart.mjs';
import {createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual} from 'node:crypto';
import {SerialPort} from 'serialport';
import {TcpUart, parseSerialUrl} from './tcp-uart.mjs';

const prefix = 'wallet-serial-v1/';
const mac = (key, role, host, device) => createHmac('sha256', key).update(prefix + role).update(host).update(device).digest();
export function parsePsk(value) {
  if (!/^[0-9a-fA-F]{64}$/.test(value ?? '')) throw new Error('WALLET_SERIAL_PSK_HEX must contain exactly 32 hex bytes');
  return Buffer.from(value, 'hex');
}
export function deriveKey(psk, host, device, direction) {
  return Buffer.from(hkdfSync('sha256', psk, Buffer.concat([host, device]), prefix + direction, 32));
}
function counter(seq) {
  const out = Buffer.alloc(8); out.writeBigUInt64BE(BigInt(seq)); return out;
}
export function seal(key, direction, seq, plaintext) {
  const n = counter(seq), cipher = createCipheriv('aes-256-gcm', key, Buffer.concat([Buffer.alloc(4), n]));
  cipher.setAAD(Buffer.concat([Buffer.from(prefix + direction), n]));
  return Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}
export function open(key, direction, seq, data) {
  if (data.length < 16) throw new Error('Invalid encrypted frame');
  const n = counter(seq), decipher = createDecipheriv('aes-256-gcm', key, Buffer.concat([Buffer.alloc(4), n]));
  decipher.setAAD(Buffer.concat([Buffer.from(prefix + direction), n]));
  decipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]);
}
let serialQueue = Promise.resolve();
function withSerialLock(fn) {
  const next = serialQueue.then(fn, fn);
  serialQueue = next.catch(() => {});
  return next;
}

export function resolveSerialTarget(opts = {}) {
  const url = opts.url ?? opts.serialUrl ?? process.env.PIXRO_SERIAL_URL;
  if (url) return {kind: 'tcp', ...parseSerialUrl(url), token: opts.relayToken ?? process.env.PIXRO_RELAY_TOKEN};
  const port = opts.port ?? process.env.WALLET_SERIAL_PORT;
  if (!port) throw new Error('WALLET_SERIAL_PORT or PIXRO_SERIAL_URL is required');
  return {kind: 'local', port};
}

function createTransport(target, baudRate, serialFactory) {
  if (serialFactory) return serialFactory();
  if (target.kind === 'tcp') {
    if (!target.token) throw new Error('PIXRO_RELAY_TOKEN is required for tcp:// serial URLs');
    return new TcpUart({host: target.host, port: target.port, token: target.token});
  }
  if (process.platform === 'win32') return new WindowsUart(target.port, baudRate);
  return new SerialPort({path: target.port, baudRate, autoOpen: false});
}

export function requestDevice(opts, payload) {
  return withSerialLock(() => requestDeviceUnlocked(opts, payload));
}
async function requestDeviceUnlocked({port, psk, baudRate = 115200, timeoutMs = 15000, serialFactory, url, serialUrl, relayToken}, payload) {
  const target = resolveSerialTarget({port, url, serialUrl, relayToken});
  const serial = createTransport(target, baudRate, serialFactory);
  const lines = []; let waiter, pending = '', failure;
  const fail = e => { failure = e; if (waiter) { const w = waiter; waiter = null; w.reject(e); } };
  serial.on('error', fail); serial.on('close', () => fail(new Error(target.kind === 'tcp' ? 'TCP serial relay closed' : 'Serial port closed')));
  serial.on('data', chunk => {
    pending += chunk.toString('ascii');
    if (pending.length > 131072) return fail(new Error('Serial frame too large'));
    for (let i; (i = pending.indexOf('\n')) >= 0;) {
      const line = pending.slice(0, i).replace(/\r$/, ''); pending = pending.slice(i + 1);
      if (waiter) { const w = waiter; waiter = null; w.resolve(line); } else lines.push(line);
    }
  });
  const read = stage => {
    if (failure) return Promise.reject(failure);
    if (lines.length) return Promise.resolve(lines.shift());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { waiter = null; reject(new Error('Serial response timed out: ' + stage)); }, timeoutMs);
      waiter = {resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); }};
    });
  };
  const write = line => new Promise((resolve, reject) => serial.write(line + '\n', e => e ? reject(e) : resolve()));
  try {
    await new Promise((resolve, reject) => serial.open(e => e ? reject(e) : resolve()));
    const host = randomBytes(32);
    await write('H1 ' + host.toString('hex'));
    const d = /^D1 ([0-9a-fA-F]{64}) ([0-9a-fA-F]{64})$/.exec(await read('handshake'));
    if (!d) throw new Error('Invalid device handshake');
    const device = Buffer.from(d[1], 'hex'), received = Buffer.from(d[2], 'hex');
    if (!timingSafeEqual(received, mac(psk, 'device', host, device))) throw new Error('Device authentication failed');
    await write('H2 ' + mac(psk, 'host', host, device).toString('hex'));
    const txKey = deriveKey(psk, host, device, 'h2d'), rxKey = deriveKey(psk, host, device, 'd2h');
    const encrypted = seal(txKey, 'h2d', 0, Buffer.from(JSON.stringify(payload)));
    await write('E1 0 ' + encrypted.toString('hex'));
    const response = /^E1 0 ([0-9a-fA-F]+)$/.exec(await read('response'));
    if (!response || response[1].length % 2) throw new Error('Invalid encrypted response or sequence');
    return JSON.parse(open(rxKey, 'd2h', 0, Buffer.from(response[1], 'hex')).toString('utf8'));
  } finally { if (serial.isOpen) await new Promise(resolve => serial.close(() => resolve())); }
}
