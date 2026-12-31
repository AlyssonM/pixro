import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {EventEmitter} from 'node:events';
import {
  parseSerialUrl, relayAuthResponse, verifyRelayAuth, createChallengeHex, TcpUart, RELAY_DEFAULT_PORT
} from './tcp-uart.mjs';
import {
  createSerialRelay, normalizeIp, parseAllowlist, isAllowedSource, assertBindAddress
} from './serial-relay.mjs';
import {parsePsk, requestDevice, seal, open, deriveKey} from './serial.mjs';
import {createHmac, randomBytes} from 'node:crypto';

test('parseSerialUrl accepts tcp://host:port and defaults the port', () => {
  assert.deepEqual(parseSerialUrl('tcp://100.64.0.1:28788'), {host: '100.64.0.1', port: 28788});
  assert.deepEqual(parseSerialUrl('tcp://pc.tailnet.ts.net'), {host: 'pc.tailnet.ts.net', port: RELAY_DEFAULT_PORT});
  assert.throws(() => parseSerialUrl('http://example'), /tcp:\/\//);
  assert.throws(() => parseSerialUrl(''), /empty/);
});

test('relay challenge-response auth is stable and rejects wrong tokens', () => {
  const token = 'relay-secret-token-value';
  const challenge = createChallengeHex(32);
  const ok = relayAuthResponse(token, challenge);
  assert.equal(verifyRelayAuth(token, challenge, ok), true);
  assert.equal(verifyRelayAuth('other-token-value!!!', challenge, ok), false);
  assert.equal(verifyRelayAuth(token, challenge, '00'.repeat(32)), false);
});

test('allowlist / bind guards', () => {
  assert.equal(normalizeIp('::ffff:100.93.136.8'), '100.93.136.8');
  assert.deepEqual(parseAllowlist('100.93.136.8, 127.0.0.1'), ['100.93.136.8', '127.0.0.1']);
  assert.equal(isAllowedSource('::ffff:100.93.136.8', ['100.93.136.8']), true);
  assert.equal(isAllowedSource('1.2.3.4', ['100.93.136.8']), false);
  assert.equal(assertBindAddress('100.64.0.1'), '100.64.0.1');
  assert.throws(() => assertBindAddress('0.0.0.0'), /all interfaces/);
  assert.throws(() => assertBindAddress('::'), /all interfaces/);
});

class FakeSerial extends EventEmitter {
  constructor(handler) {
    super();
    this.isOpen = false;
    this.handler = handler;
    this._buf = '';
  }
  open(done) { this.isOpen = true; done(); }
  write(data, done) {
    this._buf += typeof data === 'string' ? data : data.toString('utf8');
    queueMicrotask(() => {
      try {
        while (this._buf.includes('\n')) {
          const i = this._buf.indexOf('\n');
          const line = this._buf.slice(0, i).replace(/\r$/, '');
          this._buf = this._buf.slice(i + 1);
          const reply = this.handler(line);
          if (reply) this.emit('data', Buffer.from(reply + '\n'));
        }
      } catch (e) { this.emit('error', e); }
      if (done) done();
    });
  }
  close(done) { this.isOpen = false; this.emit('close'); if (done) done(); }
}

function mockBoardHandler(psk) {
  const prefix = 'wallet-serial-v1/';
  const mac = (key, role, host, device) => createHmac('sha256', key).update(prefix + role).update(host).update(device).digest();
  let hostNonce, deviceNonce, txKey, rxKey;
  return (line) => {
    if (line.startsWith('H1 ')) {
      hostNonce = Buffer.from(line.slice(3), 'hex');
      deviceNonce = randomBytes(32);
      return 'D1 ' + deviceNonce.toString('hex') + ' ' + mac(psk, 'device', hostNonce, deviceNonce).toString('hex');
    }
    if (line.startsWith('H2 ')) {
      const expected = mac(psk, 'host', hostNonce, deviceNonce).toString('hex');
      assert.equal(line.slice(3), expected);
      txKey = deriveKey(psk, hostNonce, deviceNonce, 'h2d');
      rxKey = deriveKey(psk, hostNonce, deviceNonce, 'd2h');
      return null;
    }
    if (line.startsWith('E1 0 ')) {
      const plain = open(txKey, 'h2d', 0, Buffer.from(line.slice(5), 'hex'));
      const req = JSON.parse(plain.toString('utf8'));
      assert.equal(req.op, 'status');
      const body = Buffer.from(JSON.stringify({ok: true, address: '0x9858EfFD232B4033E47d90003D41EC34EcaEda94'}));
      return 'E1 0 ' + seal(rxKey, 'd2h', 0, body).toString('hex');
    }
    throw new Error('unexpected ' + line);
  };
}

test('serial relay + TcpUart + requestDevice end-to-end over TCP', async () => {
  const token = 'test-relay-token-32bytes-minimum!!';
  const psk = parsePsk('11'.repeat(32));
  const relay = createSerialRelay({
    bindHost: '127.0.0.1',
    bindPort: 0,
    allowlist: ['127.0.0.1'],
    token,
    serialPort: 'FAKE',
    serialFactory: () => new FakeSerial(mockBoardHandler(psk)),
    log: () => {}
  });
  const addr = await relay.listen();
  try {
    const result = await requestDevice({
      url: 'tcp://127.0.0.1:' + addr.port,
      relayToken: token,
      psk,
      timeoutMs: 5000
    }, {op: 'status'});
    assert.equal(result.ok, true);
    assert.equal(result.address, '0x9858EfFD232B4033E47d90003D41EC34EcaEda94');
  } finally {
    await relay.close();
  }
});

test('serial relay rejects wrong auth and non-allowlisted peers', async () => {
  const token = 'test-relay-token-32bytes-minimum!!';
  const relay = createSerialRelay({
    bindHost: '127.0.0.1',
    bindPort: 0,
    allowlist: ['127.0.0.1'],
    token,
    serialPort: 'FAKE',
    serialFactory: () => new FakeSerial(() => null),
    log: () => {}
  });
  const addr = await relay.listen();
  try {
    await assert.rejects(() => new Promise((resolve, reject) => {
      const uart = new TcpUart({host: '127.0.0.1', port: addr.port, token: 'wrong-token-value!!!!!!!!', connectTimeoutMs: 3000});
      uart.open((e) => e ? reject(e) : resolve());
    }), /auth|failed|closed|Unexpected|Relay/i);
  } finally {
    await relay.close();
  }
});

test('TcpUart reconnects cleanly for a second requestDevice session', async () => {
  const token = 'test-relay-token-32bytes-minimum!!';
  const psk = parsePsk('22'.repeat(32));
  const relay = createSerialRelay({
    bindHost: '127.0.0.1',
    bindPort: 0,
    allowlist: ['127.0.0.1'],
    token,
    serialPort: 'FAKE',
    serialFactory: () => new FakeSerial(mockBoardHandler(psk)),
    log: () => {}
  });
  const addr = await relay.listen();
  const url = 'tcp://127.0.0.1:' + addr.port;
  try {
    for (let i = 0; i < 2; i++) {
      const result = await requestDevice({url, relayToken: token, psk, timeoutMs: 5000}, {op: 'status'});
      assert.equal(result.ok, true);
      // Allow the relay to observe TCP close before the next exclusive client connects.
      await new Promise((r) => setTimeout(r, 20));
    }
  } finally {
    await relay.close();
  }
});

test('requestDevice fails when the TCP relay is offline without hanging forever', async () => {
  // Bind a port then close it so connect gets ECONNREFUSED.
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  await assert.rejects(
    () => requestDevice({
      url: 'tcp://127.0.0.1:' + port,
      relayToken: 'test-relay-token-32bytes-minimum!!',
      psk: parsePsk('33'.repeat(32)),
      timeoutMs: 2000
    }, {op: 'status'}),
    /ECONNREFUSED|relay|connect|TCP|closed|timed out/i
  );
});
