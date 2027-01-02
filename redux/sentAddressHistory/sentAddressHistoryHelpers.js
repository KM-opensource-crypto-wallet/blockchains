import {
  getAddressGroupKey,
  toComparableAddress,
} from 'dok-wallet-blockchain-networks/helper/addressPoisoning';

// Pure, redux-free logic for the sentAddressHistory slice. Kept separate so it
// can be unit-tested without importing @reduxjs/toolkit (and its ESM-only immer
// dependency, which the jest config does not transform).

// Given the current `addresses` map and a raw recordSentAddress payload, return
// the next map. The recipient is normalized (toComparableAddress),
// stored newest-first, deduped, and capped at `max`. Returns the same map
// reference (a no-op) when the payload should be ignored.
export const computeNextAddresses = (addresses, payload, max) => {
  const chainName = payload?.chain_name;
  const rawAddress = payload?.address;
  if (!chainName || !rawAddress) {
    return addresses;
  }
  const normalized = toComparableAddress(rawAddress, chainName);
  if (!normalized) {
    return addresses;
  }
  const groupKey = getAddressGroupKey(chainName);
  const current = addresses || {};
  const bucket = Array.isArray(current[groupKey]) ? current[groupKey] : [];
  const deduped = bucket.filter(item => item !== normalized);
  deduped.unshift(normalized); // newest-first
  return {...current, [groupKey]: deduped.slice(0, max)};
};
