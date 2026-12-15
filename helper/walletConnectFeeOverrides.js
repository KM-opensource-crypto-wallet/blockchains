/*
 * Fee and nonce settings the user changes on a dApp's EVM transaction
 * (Advanced on the WalletConnect request screen). Only the fee fields and
 * the nonce may change; everything the dApp asked for (receiver, amount,
 * data, chain, type) is kept byte for byte. The walletConnect thunk applies
 * them to the store-rebuilt transaction after its review check passed, so
 * the reviewed digest is still the dApp's own request.
 */
import {ethers} from 'ethers';
import {EvmWalletConnectTxError} from 'dok-wallet-blockchain-networks/helper/evmTxReview';

const LEGACY_FIELDS = ['gasPrice'];
const EIP1559_FIELDS = ['maxFeePerGas', 'maxPriorityFeePerGas'];
const ALLOWED_FIELDS = [
  'gasLimit',
  'nonce',
  ...LEGACY_FIELDS,
  ...EIP1559_FIELDS,
];
export const WALLET_CONNECT_MIN_GAS_LIMIT = 21000n;
export const WALLET_CONNECT_MAX_GAS_LIMIT = 30000000n;
// EIP-2681: a nonce is below 2^64 - 1.
const MAX_NONCE = 2n ** 64n - 2n;

const fail = (message, field) => {
  throw new EvmWalletConnectTxError(message, field, -32602);
};

// A non-negative integer given as a decimal string, a hex string or a safe
// integer; anything else (fractions, exponents, negatives) is refused.
const toBigInt = (raw, field) => {
  if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw) || raw < 0) {
      fail(`Invalid ${field}`, field);
    }
    return BigInt(raw);
  }
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (/^\d+$/.test(text) || /^0x[0-9a-f]+$/i.test(text)) {
      return BigInt(text);
    }
  }
  return fail(`Invalid ${field}`, field);
};

// 'legacy', 'eip1559', or null when the dApp set no fee and no type.
const feeFamilyOf = tx => {
  if (tx.type === 0 || tx.type === 1) {
    return 'legacy';
  }
  if (tx.type === 2 || tx.maxFeePerGas != null) {
    return 'eip1559';
  }
  if (tx.gasPrice != null) {
    return 'legacy';
  }
  return tx.maxPriorityFeePerGas != null ? 'eip1559' : null;
};

/**
 * The settings in `overrides` checked against the canonical `tx`, as hex
 * quantities ({gasLimit?, gasPrice?, maxFeePerGas?, maxPriorityFeePerGas?,
 * nonce?}). Throws EvmWalletConnectTxError (-32602, naming the field) for
 * any other key, a value that is not a non-negative integer, a gas limit
 * outside 21000–30000000, a nonce above 2^64 - 2, the fee family the
 * transaction does not use (or both families), a priority fee above the
 * max fee, or a batch.
 */
export const validateWalletConnectFeeOverrides = (overrides, tx) => {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
    fail('Invalid fee settings', 'feeOverrides');
  }
  if (!tx || typeof tx !== 'object' || Array.isArray(tx.calls)) {
    fail('Fee settings are not supported for this request', 'feeOverrides');
  }
  const values = {};
  for (const [field, raw] of Object.entries(overrides)) {
    if (!ALLOWED_FIELDS.includes(field)) {
      fail(`Unsupported fee setting: ${field}`, field);
    }
    if (raw != null) {
      values[field] = toBigInt(raw, field);
    }
  }
  if (
    values.gasLimit != null &&
    (values.gasLimit < WALLET_CONNECT_MIN_GAS_LIMIT ||
      values.gasLimit > WALLET_CONNECT_MAX_GAS_LIMIT)
  ) {
    fail('gasLimit must be between 21000 and 30000000', 'gasLimit');
  }
  if (values.nonce != null && values.nonce > MAX_NONCE) {
    fail('nonce is too large', 'nonce');
  }

  const legacy = LEGACY_FIELDS.filter(field => values[field] != null);
  const eip1559 = EIP1559_FIELDS.filter(field => values[field] != null);
  const family = feeFamilyOf(tx);
  if (family === 'legacy' && eip1559.length) {
    fail(`${eip1559[0]} is not used by this transaction`, eip1559[0]);
  }
  if (family === 'eip1559' && legacy.length) {
    fail(`${legacy[0]} is not used by this transaction`, legacy[0]);
  }
  if (legacy.length && eip1559.length) {
    fail(`${eip1559[0]} cannot be set with gasPrice`, eip1559[0]);
  }

  const maxFee =
    values.maxFeePerGas ??
    (tx.maxFeePerGas != null ? BigInt(tx.maxFeePerGas) : null);
  const priority =
    values.maxPriorityFeePerGas ??
    (tx.maxPriorityFeePerGas != null ? BigInt(tx.maxPriorityFeePerGas) : null);
  if (maxFee != null && priority != null && priority > maxFee) {
    fail(
      'maxPriorityFeePerGas cannot be above maxFeePerGas',
      'maxPriorityFeePerGas',
    );
  }

  const valid = {};
  for (const field of ALLOWED_FIELDS) {
    if (values[field] != null) {
      valid[field] = ethers.toQuantity(values[field]);
    }
  }
  return valid;
};

/**
 * A new transaction: `tx` with the checked settings from
 * validateWalletConnectFeeOverrides. Every other field is copied unchanged.
 */
export const applyWalletConnectFeeOverrides = (tx, valid) => {
  const next = {...tx};
  for (const field of ALLOWED_FIELDS) {
    if (valid?.[field] != null) {
      next[field] = valid[field];
    }
  }
  return next;
};
