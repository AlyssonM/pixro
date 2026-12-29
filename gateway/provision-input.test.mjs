import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeMnemonic, normalizePassphrase} from './provision-input.mjs';

test('validates mnemonic checksum and normalizes whitespace', () => {
  assert.equal(normalizeMnemonic(('abandon '.repeat(11)+'about').replaceAll(' ','  ')), 'abandon '.repeat(11)+'about');
  assert.throws(() => normalizeMnemonic('abandon '.repeat(12)));
});
test('normalizes UTF-8 passphrase and limits its byte length', () => {
  assert.equal(normalizePassphrase('é'), 'e\u0301');
  assert.equal(Buffer.byteLength(normalizePassphrase('é'.repeat(42)), 'utf8'),126);
  assert.throws(() => normalizePassphrase('é'.repeat(43)));
  assert.throws(() => normalizePassphrase(''));
  assert.throws(() => normalizePassphrase('x\u0000y'));
  assert.throws(() => normalizePassphrase('x\u0085y'));
});
