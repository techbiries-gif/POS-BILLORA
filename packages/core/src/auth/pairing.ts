import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { CoreError } from '../errors.js';

const CROCKFORD = /^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]*$/;

export const normalizePairingCode = (code: string): string => {
  const n = code.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  if (!CROCKFORD.test(n))
    throw new CoreError('INVALID_MASTER_DATA', 'invalid pairing code character');
  return n;
};

export const pairingCodeHash = (code: string): string =>
  bytesToHex(sha256(utf8ToBytes(normalizePairingCode(code))));
