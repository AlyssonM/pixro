import {createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import {connect} from 'node:net';
import {EventEmitter} from 'node:events';

export const RELAY_DEFAULT_PORT = 28788;
export const RELAY_AUTH_TIMEOUT_MS = 10000;

export function parseSerialUrl(url) {
  if (typeof url !== 'string' || !url.trim()) throw new Error('PIXRO_SERIAL_URL is empty');
  let u;
  try { u = new URL(url.trim()); }
  catch { throw new Error('PIXRO_SERIAL_URL must be a valid URL (e.g. tcp://100.x.x.x:28788)'); }
  if (u.protocol !== 'tcp:') throw new Error('PIXRO_SERIAL_URL must use the tcp:// scheme');
  const host = u.hostname;
  if (!host) throw new Error('PIXRO_SERIAL_URL is missing a host');
  const port = u.port ? Number(u.port) : RELAY_DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PIXRO_SERIAL_URL has an invalid port');
  return {host, port};
}

export function relayAuthResponse(token, challengeHex) {
  if (typeof token !== 'string' || !token) throw new Error('PIXRO_RELAY_TOKEN is required');
  if (!/^[0-9a-fA-F]+$/.test(challengeHex ?? '') || challengeHex.length < 32 || challengeHex.length % 2) {
    throw new Error('Invalid relay challenge');
  }
  return createHmac('sha256', token).update('pixro-relay-v1').update(Buffer.from(challengeHex, 'hex')).digest('hex');
}

export function verifyRelayAuth(token, challengeHex, responseHex) {
  const expected = Buffer.from(relayAuthResponse(token, challengeHex), 'hex');
  let got;
  try { got = Buffer.from(String(responseHex ?? ''), 'hex'); }
  catch { return false; }
  if (got.length !== expected.length) return false;
  return timingSafeEqual(got, expected);
}

/**
 * TCP client that speaks the Pixro serial-relay auth handshake, then exposes a
 * SerialPort-like duplex byte stream for gateway/serial.mjs.
 */
export class TcpUart extends EventEmitter {
  constructor({host, port, token, connectTimeoutMs = RELAY_AUTH_TIMEOUT_MS}) {
    super();
    this.host = host;
    this.port = port;
    this.token = token;
    this.connectTimeoutMs = connectTimeoutMs;
    this.isOpen = false;
    this._socket = null;
    this._pending = Buffer.alloc(0);
    this._phase = 'connecting';
  }

  open(done) {
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        this._cleanup();
        done(err instanceof Error ? err : new Error(String(err)));
      } else {
        this.isOpen = true;
        this._phase = 'forward';
        done();
      }
    };
    const timer = setTimeout(() => finish(new Error('TCP serial relay connection timed out')), this.connectTimeoutMs);
    const socket = connect({host: this.host, port: this.port});
    this._socket = socket;
    socket.setNoDelay(true);
    socket.on('error', (e) => {
      if (!this.isOpen) finish(e);
      else this.emit('error', e);
    });
    socket.on('close', () => {
      const wasOpen = this.isOpen;
      this.isOpen = false;
      this._socket = null;
      if (!settled) finish(new Error('TCP serial relay closed before auth completed'));
      else if (wasOpen) this.emit('close');
    });
    socket.on('data', (chunk) => this._onData(chunk, finish));
  }

  _onData(chunk, finish) {
    if (this._phase === 'forward') {
      this.emit('data', chunk);
      return;
    }
    this._pending = Buffer.concat([this._pending, chunk]);
    while (this._phase !== 'forward') {
      const nl = this._pending.indexOf(0x0a);
      if (nl < 0) {
        if (this._pending.length > 4096) finish(new Error('Relay handshake frame too large'));
        return;
      }
      const line = this._pending.subarray(0, nl).toString('utf8').replace(/\r$/, '');
      this._pending = this._pending.subarray(nl + 1);
      try { this._handleHandshakeLine(line, finish); }
      catch (e) { finish(e); return; }
      if (this._phase === 'forward' && this._pending.length) {
        const rest = this._pending;
        this._pending = Buffer.alloc(0);
        this.emit('data', rest);
      }
    }
  }

  _handleHandshakeLine(line, finish) {
    if (this._phase === 'connecting') {
      if (line === 'RELAY v1') {
        this._phase = 'wait-challenge';
        return;
      }
      throw new Error('Unexpected relay greeting');
    }
    if (this._phase === 'wait-challenge') {
      const m = /^CHALLENGE ([0-9a-fA-F]+)$/.exec(line);
      if (!m) throw new Error('Invalid relay challenge');
      const response = relayAuthResponse(this.token, m[1]);
      this._phase = 'wait-ok';
      this._socket.write('AUTH ' + response + '\n');
      return;
    }
    if (this._phase === 'wait-ok') {
      if (line === 'OK') {
        finish();
        return;
      }
      throw new Error('Relay authentication failed');
    }
  }

  write(data, done) {
    if (!this._socket || !this.isOpen) {
      const err = new Error('TCP serial relay is not open');
      if (done) done(err);
      else this.emit('error', err);
      return;
    }
    this._socket.write(data, done);
  }

  close(done) {
    const sock = this._socket;
    this.isOpen = false;
    if (!sock || sock.destroyed) {
      this._socket = null;
      if (done) done();
      return;
    }
    const finish = () => {
      this._socket = null;
      if (done) done();
    };
    sock.once('close', finish);
    // Prefer end()+destroy so the peer observes FIN before we reuse the relay.
    try { sock.end(); } catch {}
    sock.destroy();
  }

  _cleanup() {
    this.isOpen = false;
    if (this._socket) {
      try { this._socket.destroy(); } catch {}
      this._socket = null;
    }
  }
}

export function createChallengeHex(bytes = 32) {
  return randomBytes(bytes).toString('hex');
}
