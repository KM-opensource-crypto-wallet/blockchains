import {getAddress, isAddress} from 'ethers';
import {
  isBitcoinChain,
  isEVMChain,
} from 'dok-wallet-blockchain-networks/helper';

// Group key under which a chain's trusted addresses are compared. EVM chains
// share a single 'evm' bucket because they all use the same (case-insensitive)
// address space, and the kinds of Bitcoin address share one; other chains are
// keyed by their own chain_name.
export const getAddressGroupKey = chain_name => {
  if (isEVMChain(chain_name)) {
    return 'evm';
  }
  return isBitcoinChain(chain_name) ? 'bitcoin' : chain_name;
};

export const PREFIX_LENGTH = 6;
export const SUFFIX_LENGTH = 6;
const MIN_ADDRESS_LENGTH = PREFIX_LENGTH + SUFFIX_LENGTH;
// Base58 has many more characters than hex, so a fake can copy fewer of them.
const BASE58_PREFIX_LENGTH = 3;
const BASE58_SUFFIX_LENGTH = 4;

// Length of the actual matching prefix/suffix shared by two addresses
// (case-insensitive). Used by the UI to highlight exactly how much overlaps —
// which is usually more than the detection threshold.
export const getCommonAffixLengths = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return {prefixLength: 0, suffixLength: 0};
  }
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  const minLength = Math.min(x.length, y.length);
  let prefixLength = 0;
  while (prefixLength < minLength && x[prefixLength] === y[prefixLength]) {
    prefixLength += 1;
  }
  let suffixLength = 0;
  // Stop before overlapping the prefix so the same chars aren't highlighted twice.
  while (
    suffixLength < minLength - prefixLength &&
    x[x.length - 1 - suffixLength] === y[y.length - 1 - suffixLength]
  ) {
    suffixLength += 1;
  }
  return {prefixLength, suffixLength};
};

// The send form also accepts an EVM address without its 0x and in the ICAP form
// ("XE.."): they are compared, kept and shown in the usual form.
export const toUsualEvmAddress = address => {
  const trimmed = String(address ?? '').trim();
  return isAddress(trimmed) ? getAddress(trimmed) : trimmed;
};

// Letter case counts in some forms (base58), but not in hex, nor in bech32,
// which can also be written in capitals only. Stellar has no other form.
export const toComparableAddress = (address, chain_name) => {
  if (isEVMChain(chain_name)) {
    return toUsualEvmAddress(address).toLowerCase();
  }
  const text = String(address ?? '')
    .trim()
    .replace(/^bitcoincash:/i, '');
  const isCapitals = chain_name !== 'stellar' && text === text.toUpperCase();
  return /^0x/i.test(text) || isCapitals ? text.toLowerCase() : text;
};

const isLookalike = (candidate, input) => {
  const [start, end] = /[A-Z]/.test(input)
    ? [BASE58_PREFIX_LENGTH, BASE58_SUFFIX_LENGTH]
    : [PREFIX_LENGTH, SUFFIX_LENGTH];
  return (
    candidate !== input &&
    candidate.slice(0, start) === input.slice(0, start) &&
    candidate.slice(-end) === input.slice(-end)
  );
};

/**
 * Detects an address-poisoning lookalike: a previously-trusted address that
 * shares the first 6 and last 6 characters of `inputAddress` (3 and 4 when it
 * has capital letters) but is not the same address.
 *
 * @returns the matched trusted address (original casing from the source) or null.
 */
export const findLookalikeAddress = ({
  inputAddress,
  chain_name,
  sentHistory,
  addressBook,
}) => {
  if (!chain_name || typeof inputAddress !== 'string') {
    return null;
  }
  const input = toComparableAddress(inputAddress, chain_name);
  if (input.length < MIN_ADDRESS_LENGTH) {
    return null;
  }
  const groupKey = getAddressGroupKey(chain_name);

  // Previously-sent addresses. Older versions kept them as they were typed, and
  // each kind of Bitcoin address in a bucket of its own.
  const sentAddresses = Object.entries(sentHistory || {})
    .filter(
      ([key, bucket]) =>
        getAddressGroupKey(key) === groupKey && Array.isArray(bucket),
    )
    .flatMap(([, bucket]) => bucket);
  for (const candidate of sentAddresses) {
    const address = toComparableAddress(candidate, chain_name);
    if (isLookalike(address, input)) {
      return address;
    }
  }

  // Address Book entries on the same group.
  const book = Array.isArray(addressBook) ? addressBook : [];
  for (const entry of book) {
    const entryAddress = entry?.address;
    if (
      typeof entryAddress === 'string' &&
      getAddressGroupKey(entry?.chain_name) === groupKey &&
      isLookalike(toComparableAddress(entryAddress, chain_name), input)
    ) {
      return entryAddress;
    }
  }

  return null;
};
