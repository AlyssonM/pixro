import test from 'node:test';
import assert from 'node:assert/strict';
import {chmod, mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {loadSecret, loadSerialPsk, loadBridgeToken, readSecretFile, isLoopbackHost} from './secrets.mjs';

const HEX = 'ab'.repeat(32);

test('isLoopbackHost recognizes loopback forms', () => {
  assert.equal(isLoopbackHost('127.0.0.1'), true);
  assert.equal(isLoopbackHost('localhost'), true);
  assert.equal(isLoopbackHost('::1'), true);
  assert.equal(isLoopbackHost('0.0.0.0'), false);
  assert.equal(isLoopbackHost('100.93.136.8'), false);
});

test('loadSecret reads from env', async () => {
  const v = await loadSecret('WALLET_SERIAL_PSK_HEX', {
    env: {WALLET_SERIAL_PSK_HEX: HEX},
    required: true,
    pattern: /^[0-9a-fA-F]{64}$/
  });
  assert.equal(v, HEX);
});

test('loadSecret prefers file over env and enforces mode 600 on Linux', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'pixro-secret-'));
  const file = path.join(dir, 'psk');
  try {
    await writeFile(file, HEX + '\n', {mode: 0o600});
    await chmod(file, 0o600);
    const v = await loadSecret('WALLET_SERIAL_PSK_HEX', {
      env: {WALLET_SERIAL_PSK_HEX: 'cd'.repeat(32), WALLET_SERIAL_PSK_FILE: file},
      fileEnv: 'WALLET_SERIAL_PSK_FILE',
      required: true,
      pattern: /^[0-9a-fA-F]{64}$/
    });
    assert.equal(v, HEX);

    if (process.platform !== 'win32') {
      await chmod(file, 0o644);
      await assert.rejects(() => readSecretFile(file, {checkMode: true}), /permissions are too open/);
    }
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('loadSerialPsk / loadBridgeToken reject invalid formats without echoing the value', async () => {
  await assert.rejects(
    () => loadSerialPsk({WALLET_SERIAL_PSK_HEX: 'too-short'}),
    (e) => {
      assert.match(e.message, /invalid format|required/i);
      assert.equal(e.message.includes('too-short'), false);
      return true;
    }
  );
  await assert.rejects(
    () => loadBridgeToken({PIXRO_BRIDGE_TOKEN: 'GG'.repeat(32)}),
    /invalid format/
  );
});

test('loadSecret required missing throws a generic error', async () => {
  await assert.rejects(() => loadSecret('MISSING_SECRET', {env: {}, required: true}), /MISSING_SECRET is required/);
});
