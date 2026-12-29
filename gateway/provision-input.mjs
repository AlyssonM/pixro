import {Mnemonic} from 'ethers';

export function normalizeMnemonic(input) {
  const mnemonic = input.normalize('NFKD').trim().split(/\s+/).join(' ');
  if (![12,24].includes(mnemonic.split(' ').length) || !Mnemonic.isValidMnemonic(mnemonic)) throw new Error('Invalid 12/24-word English mnemonic');
  return mnemonic;
}
export function normalizePassphrase(input) {
  const passphrase = input.normalize('NFKD');
  if (!passphrase || Buffer.byteLength(passphrase, 'utf8') > 128 || /[\p{Cc}\p{Cs}]/u.test(passphrase))
    throw new Error('Passphrase must be nonempty, at most 128 UTF-8 bytes after normalization, and contain no control characters');
  return passphrase;
}
