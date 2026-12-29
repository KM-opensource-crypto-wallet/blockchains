// The bech32 library Mesh itself uses (hoisted from @meshsdk/common).
import {bech32} from 'bech32';

// Cardano payment addresses (CIP-19), mainnet only, as the wallet's
// Cardano coin is. Byron and stake addresses are not payment targets here.
const MAINNET_PREFIX = 'addr';
const MAINNET_ID = 1;
// Above bech32's default 90 characters: a base address has 103.
const MAX_ADDRESS_LENGTH = 1023;
const HASH_BYTES = 28;
// Bytes after the header, by address type (the header's high four bits):
// base addresses carry two hashes, enterprise addresses one.
const PAYLOAD_BYTES = {0: 56, 1: 56, 2: 56, 3: 56, 6: 28, 7: 28};
const POINTER_TYPES = [4, 5];
const POINTER_NATURALS = 3;
const MAX_NATURAL_BYTES = 10;

// A pointer: exactly three naturals, 7 bits per byte, high bit = more.
const isPointer = bytes => {
  let index = 0;
  for (let n = 0; n < POINTER_NATURALS; n++) {
    let length = 0;
    let more = true;
    while (more) {
      if (index >= bytes.length || length >= MAX_NATURAL_BYTES) {
        return false;
      }
      more = bytes[index] >= 0x80;
      index++;
      length++;
    }
  }
  return index === bytes.length;
};

// Base addresses: the payment hash, then the stake key's (types 0, 1) or the
// stake script's (2, 3).
const KEY_STAKE_HEADER = 0xe1;
const SCRIPT_STAKE_HEADER = 0xf1;

/** The stake address of a payment address, or null when it has none. */
export const getCardanoStakeAddress = address => {
  if (!isValidCardanoAddress(address)) {
    return null;
  }
  const bytes = bech32.fromWords(
    bech32.decode(address, MAX_ADDRESS_LENGTH).words,
  );
  const type = Math.floor(bytes[0] / 16);
  if (type > 3) {
    return null;
  }
  return bech32.encode(
    'stake',
    bech32.toWords([
      type < 2 ? KEY_STAKE_HEADER : SCRIPT_STAKE_HEADER,
      ...bytes.slice(1 + HASH_BYTES),
    ]),
  );
};

export const isValidCardanoAddress = address => {
  // Lower case only, as wallets and Koios write it.
  if (typeof address !== 'string' || address !== address.toLowerCase()) {
    return false;
  }
  let bytes;
  try {
    const {prefix, words} = bech32.decode(address, MAX_ADDRESS_LENGTH);
    if (prefix !== MAINNET_PREFIX) {
      return false;
    }
    bytes = bech32.fromWords(words);
  } catch (e) {
    return false;
  }
  if (!bytes.length || bytes[0] % 16 !== MAINNET_ID) {
    return false;
  }
  const type = Math.floor(bytes[0] / 16);
  if (POINTER_TYPES.includes(type)) {
    return (
      bytes.length > 1 + HASH_BYTES && isPointer(bytes.slice(1 + HASH_BYTES))
    );
  }
  return (
    PAYLOAD_BYTES[type] !== undefined &&
    bytes.length === 1 + PAYLOAD_BYTES[type]
  );
};
