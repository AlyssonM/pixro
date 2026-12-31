#!/usr/bin/env node
/**
 * Pixro COM↔TCP serial relay (PC side).
 *
 * Holds a local serial port exclusively and exposes it over TCP bound ONLY to a
 * configured address (typically the PC Tailscale IP — never 0.0.0.0). Clients must
 * be on an allowlisted source IP and complete a challenge-response auth with
 * PIXRO_RELAY_TOKEN (distinct from WALLET_SERIAL_PSK_HEX).
 *
 * After auth, bytes are forwarded bidirectionally. Only one authenticated client
 * is served at a time; additional connections are refused.
 */
import {createServer} from 'node:net';
import {pathToFileURL} from 'node:url';
import {parseArgs} from 'node:util';
import {SerialPort} from 'serialport';
import {WindowsUart} from './windows-uart.mjs';
import {createChallengeHex, verifyRelayAuth, RELAY_DEFAULT_PORT} from './tcp-uart.mjs';
import {loadRelayToken, isLoopbackHost} from './secrets.mjs';

export function normalizeIp(addr) {
  if (typeof addr !== 'string') return '';
  let a = addr.trim().toLowerCase();
  if (a.startsWith('::ffff:')) a = a.slice(7);
  if (a === '::1') return '127.0.0.1';
  return a;
}

export function parseAllowlist(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map(normalizeIp).filter(Boolean);
  return String(value).split(/[,\s]+/).map(normalizeIp).filter(Boolean);
}

export function isAllowedSource(remoteAddress, allowlist) {
  const ip = normalizeIp(remoteAddress);
  if (!ip || !allowlist.length) return false;
  return allowlist.includes(ip);
}

export function assertBindAddress(host) {
  if (typeof host !== 'string' || !host.trim()) throw new Error('Relay bind address is required');
  const h = host.trim();
  if (h === '0.0.0.0' || h === '::' || h === '[::]' || h === '*') {
    throw new Error('Refusing to bind the serial relay to all interfaces; set PIXRO_RELAY_BIND to the PC Tailscale IP');
  }
  return h;
}

function openLocalSerial(port, baudRate) {
  if (process.platform === 'win32') return new WindowsUart(port, baudRate);
  return new SerialPort({path: port, baudRate, autoOpen: false});
}

/**
 * Create the relay. serialFactory is injectable for tests.
 */
export function createSerialRelay(options = {}) {
  const log = options.log ?? ((...a) => console.error(...a));
  const bindHost = assertBindAddress(options.bindHost);
  const bindPort = options.bindPort ?? RELAY_DEFAULT_PORT;
  const allowlist = parseAllowlist(options.allowlist);
  if (!allowlist.length) throw new Error('PIXRO_RELAY_ALLOWLIST must list at least one source IP (the Pi Tailscale IP)');
  const token = options.token;
  if (typeof token !== 'string' || token.length < 16) throw new Error('PIXRO_RELAY_TOKEN must be a shared secret of at least 16 characters');
  const serialPort = options.serialPort;
  if (!serialPort) throw new Error('WALLET_SERIAL_PORT / --port is required');
  const baudRate = options.baudRate ?? 115200;
  const serialFactory = options.serialFactory ?? (() => openLocalSerial(serialPort, baudRate));

  let serial = null;
  let activeSocket = null;
  let serialReady = Promise.resolve();

  async function ensureSerial() {
    if (serial && serial.isOpen) return serial;
    serial = serialFactory();
    await new Promise((resolve, reject) => {
      serial.once('error', reject);
      serial.open((e) => e ? reject(e) : resolve());
    });
    serial.on('error', (e) => log('[relay] serial error: ' + (e?.message ?? e)));
    serial.on('close', () => {
      log('[relay] serial port closed');
      if (activeSocket) {
        try { activeSocket.destroy(); } catch {}
        activeSocket = null;
      }
    });
    serial.on('data', (chunk) => {
      // Only forward after the active client has finished relay auth.
      if (activeSocket && !activeSocket.destroyed && activeAuthed) {
        try { activeSocket.write(chunk); } catch {}
      }
    });
    log('[relay] opened serial ' + serialPort + ' @ ' + baudRate);
    return serial;
  }

  let activeAuthed = false;

  function dropClient(socket, reason) {
    log('[relay] dropping client ' + normalizeIp(socket.remoteAddress) + ': ' + reason);
    try { socket.destroy(); } catch {}
    if (activeSocket === socket) {
      activeSocket = null;
      activeAuthed = false;
    }
  }

  const server = createServer((socket) => {
    socket.setNoDelay(true);
    const remote = normalizeIp(socket.remoteAddress);
    if (!isAllowedSource(socket.remoteAddress, allowlist)) {
      log('[relay] refused connection from ' + remote + ' (not in allowlist)');
      socket.destroy();
      return;
    }
    if (activeSocket && activeSocket.destroyed) {
      activeSocket = null;
      activeAuthed = false;
    }
    if (activeSocket) {
      log('[relay] refused connection from ' + remote + ' (client already connected)');
      socket.write('ERR busy\n');
      socket.destroy();
      return;
    }

    let phase = 'greeting';
    let pending = Buffer.alloc(0);
    let challenge = null;
    let authed = false;

    const fail = (reason) => {
      try { socket.write('ERR\n'); } catch {}
      dropClient(socket, reason);
    };

    activeSocket = socket;
    activeAuthed = false;
    socket.write('RELAY v1\n');
    challenge = createChallengeHex(32);
    socket.write('CHALLENGE ' + challenge + '\n');
    phase = 'auth';

    socket.on('data', (chunk) => {
      if (authed) {
        if (serial && serial.isOpen) {
          try { serial.write(chunk); } catch (e) { log('[relay] serial write failed: ' + (e?.message ?? e)); }
        }
        return;
      }
      pending = Buffer.concat([pending, chunk]);
      const nl = pending.indexOf(0x0a);
      if (nl < 0) {
        if (pending.length > 4096) fail('auth frame too large');
        return;
      }
      const line = pending.subarray(0, nl).toString('utf8').replace(/\r$/, '');
      pending = pending.subarray(nl + 1);
      if (phase !== 'auth') return fail('unexpected data');
      const m = /^AUTH ([0-9a-fA-F]+)$/.exec(line);
      if (!m || !verifyRelayAuth(token, challenge, m[1])) return fail('authentication failed');
      phase = 'opening';
      serialReady = ensureSerial().then(() => {
        if (activeSocket !== socket) return;
        socket.write('OK\n');
        authed = true;
        activeAuthed = true;
        phase = 'forward';
        log('[relay] client ' + remote + ' authenticated; forwarding');
        // Any bytes that arrived after AUTH before OK are part of the serial stream.
        if (pending.length && serial && serial.isOpen) {
          try { serial.write(pending); } catch {}
          pending = Buffer.alloc(0);
        }
      }).catch((e) => {
        fail('serial open failed: ' + (e?.message ?? e));
      });
    });

    socket.on('error', (e) => log('[relay] client error: ' + (e?.message ?? e)));
    socket.on('close', () => {
      if (activeSocket === socket) {
        activeSocket = null;
        activeAuthed = false;
        log('[relay] client ' + remote + ' disconnected');
      }
    });
  });

  server.on('error', (e) => log('[relay] server error: ' + (e?.message ?? e)));

  function listen() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen({host: bindHost, port: bindPort, exclusive: true}, () => {
        server.off('error', reject);
        const addr = server.address();
        log('[relay] listening on ' + addr.address + ':' + addr.port + ' (allowlist: ' + allowlist.join(', ') + ')');
        if (isLoopbackHost(bindHost)) log('[relay] warning: bound to loopback; the Pi cannot reach this relay over Tailscale');
        resolve(addr);
      });
    });
  }

  async function close() {
    await new Promise((resolve) => server.close(() => resolve()));
    if (activeSocket) {
      try { activeSocket.destroy(); } catch {}
      activeSocket = null;
    }
    if (serial && serial.isOpen) {
      await new Promise((resolve) => serial.close(() => resolve()));
    }
    serial = null;
  }

  return {server, listen, close, ensureSerial, get active() { return !!activeSocket; }};
}

export const HELP = [
  'Pixro serial relay: expose a local COM/tty port over Tailscale TCP',
  '',
  'Usage:',
  '  node gateway/serial-relay.mjs --port COM8 --bind 100.x.x.x --allowlist 100.y.y.y [--listen-port 28788]',
  '',
  'Environment:',
  '  PIXRO_RELAY_TOKEN / PIXRO_RELAY_TOKEN_FILE   shared relay auth secret (not the serial PSK)',
  '  PIXRO_RELAY_BIND                            bind address (PC Tailscale IP; never 0.0.0.0)',
  '  PIXRO_RELAY_ALLOWLIST                       comma-separated allowed client IPs (Pi Tailscale IP)',
  '  PIXRO_RELAY_PORT                            TCP listen port (default 28788)',
  '  WALLET_SERIAL_PORT                          local serial device (or pass --port)',
  '',
  'The board protocol still authenticates with WALLET_SERIAL_PSK_HEX on the gateway side.'
].join('\n');

export function parseRelayCliArgs(argv) {
  const {values} = parseArgs({args: argv, allowPositionals: false, strict: true, options: {
    port: {type: 'string'},
    bind: {type: 'string'},
    allowlist: {type: 'string'},
    'listen-port': {type: 'string'},
    baud: {type: 'string'},
    help: {type: 'boolean', short: 'h', default: false}
  }});
  return values;
}

export async function runRelayCli(argv = process.argv.slice(2), io = {}) {
  const out = io.out ?? (s => process.stdout.write(s + '\n'));
  const err = io.err ?? (s => process.stderr.write(s + '\n'));
  let args;
  try { args = parseRelayCliArgs(argv); }
  catch (e) { err('Error: ' + e.message + '\n\n' + HELP); return 1; }
  if (args.help) { out(HELP); return 0; }

  const bindHost = args.bind ?? process.env.PIXRO_RELAY_BIND;
  const allowlist = args.allowlist ?? process.env.PIXRO_RELAY_ALLOWLIST;
  const listenPort = Number(args['listen-port'] ?? process.env.PIXRO_RELAY_PORT ?? RELAY_DEFAULT_PORT);
  const serialPort = args.port ?? process.env.WALLET_SERIAL_PORT;
  const baudRate = Number(args.baud ?? 115200);

  let token;
  try { token = await loadRelayToken(); }
  catch (e) { err('Error: ' + e.message); return 1; }
  if (!token) { err('Error: set PIXRO_RELAY_TOKEN (or PIXRO_RELAY_TOKEN_FILE)'); return 1; }

  let relay;
  try {
    relay = createSerialRelay({
      bindHost, bindPort: listenPort, allowlist, token, serialPort, baudRate, log: err
    });
  } catch (e) { err('Error: ' + e.message); return 1; }

  try { await relay.listen(); }
  catch (e) { err('Error: cannot listen: ' + e.message); return 1; }

  // Open serial eagerly so misconfiguration fails fast.
  try { await relay.ensureSerial(); }
  catch (e) { err('Error: cannot open serial port: ' + e.message); await relay.close(); return 1; }

  const stop = async () => {
    err('[relay] stopping');
    try { await relay.close(); } catch {}
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runRelayCli().then((code) => { process.exitCode = code; })
    .catch((e) => { process.stderr.write('Error: ' + e.message + '\n'); process.exitCode = 1; });
}
