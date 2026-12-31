/*
 * The approval amount the user may set on a WalletConnect request (pure, never
 * throws while reading). Four shapes can be edited, and only the amount:
 *   - EVM approve(address,uint256): exactly the 68-byte call, amount > 0;
 *   - EIP-2612 Permit with a declared uint256 `value` (DAI's `allowed` form
 *     has no amount);
 *   - Permit2 PermitSingle (uint160 `details.amount`);
 *   - an unsigned Tron transaction with one TriggerSmartContract whose data
 *     is exactly approve(address,uint256).
 * Revokes, Permit2 batches and transfer permits, calls inside a batch and
 * anything else are not offered. ERC-721 approve(to, tokenId) shares the EVM
 * selector, so callers must also check that the token is fungible before
 * offering an edit (walletConnectApprovalToken).
 *
 * The edit happens on the request as the dApp sent it: the screen re-reviews
 * the edited copy, and the walletConnect thunk applies the same edit to the
 * store's copy after its review checks. A Tron edit leaves raw_data_hex and
 * txID stale: rebuildTronTransaction (helper/tronTxRebuild) recomputes them.
 */
import {ethers} from 'ethers';
import {
  parseEvmTypedDataParam,
  signedDomainOf,
} from 'dok-wallet-blockchain-networks/helper/evmTypedDataReview';
import {
  readTronCallData,
  toTronAddress,
} from 'dok-wallet-blockchain-networks/helper/tronTxReview';
import {isUnlimitedAmount} from 'dok-wallet-blockchain-networks/helper/unlimitedAmount';

export const UINT256_MAX = 2n ** 256n - 1n;
export const UINT160_MAX = 2n ** 160n - 1n;

const EVM_TX_METHODS = ['eth_sendTransaction', 'eth_signTransaction'];
const TYPED_DATA_METHODS = [
  'eth_signTypedData',
  'eth_signTypedData_v3',
  'eth_signTypedData_v4',
];
const TRON_TX_METHODS = ['tron_signTransaction', 'tron_sendTransaction'];

const APPROVE_SELECTOR = '095ea7b3';
const WORD = 64;
// selector + spender word + amount word
const APPROVE_HEX_LENGTH = 8 + 2 * WORD;
const ADDRESS_WORD = /^0{24}[0-9a-f]{40}$/;
const DIGITS = /^[0-9]+$/;
const HEX_QUANTITY = /^0x[0-9a-fA-F]+$/;

const editError = (field, message) =>
  Object.assign(new Error(message || 'Approval amount not valid'), {field});

const isPlainObject = value =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

// A uint as a dApp may write it: a safe JSON integer, decimal or 0x hex.
// Anything else (a number past 2^53, a fraction) is not read, so the screen
// never shows an amount other than the one that would be signed.
const toUint = value => {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : null;
  }
  if (typeof value !== 'string') {
    return null;
  }
  return DIGITS.test(value) || HEX_QUANTITY.test(value) ? BigInt(value) : null;
};

const toWord = amount => amount.toString(16).padStart(WORD, '0');

// Hex of a 68-byte approve(address,uint256) call, lower case without 0x,
// with a clean address word and an amount above 0; else null.
const readApproveHex = hex => {
  if (
    typeof hex !== 'string' ||
    hex.length !== APPROVE_HEX_LENGTH ||
    !hex.startsWith(APPROVE_SELECTOR)
  ) {
    return null;
  }
  const spenderWord = hex.slice(8, 8 + WORD);
  const amount = BigInt(`0x${hex.slice(8 + WORD)}`);
  return ADDRESS_WORD.test(spenderWord) && amount > 0n
    ? {spenderHex: spenderWord.slice(24), amount}
    : null;
};

const findEvmApprove = tx => {
  if (!isPlainObject(tx) || typeof tx.to !== 'string' || !tx.to) {
    return null;
  }
  const data = typeof tx.data === 'string' ? tx.data.toLowerCase() : '';
  if (!/^0x[0-9a-f]*$/.test(data)) {
    return null;
  }
  const call = readApproveHex(data.slice(2));
  return call
    ? {
        kind: 'evmApprove',
        token: tx.to,
        spender: ethers.getAddress(`0x${call.spenderHex}`),
        amount: call.amount,
        max: UINT256_MAX,
      }
    : null;
};

// The type a struct declares for one of its fields, or null.
const declaredType = (types, struct, field) => {
  const fields = isPlainObject(types) ? types[struct] : null;
  const found = Array.isArray(fields)
    ? fields.find(item => item?.name === field)
    : null;
  return typeof found?.type === 'string' ? found.type : null;
};

const isAddress = value => typeof value === 'string' && ethers.isAddress(value);

const findTypedApproval = signTypeData => {
  const parsed = parseEvmTypedDataParam(signTypeData);
  if (!parsed || parsed.version !== 'V4') {
    return null;
  }
  const {types, primaryType, message} = parsed.data;
  const domain = signedDomainOf(parsed.data);
  if (!isPlainObject(message)) {
    return null;
  }
  if (primaryType === 'Permit') {
    const amount = toUint(message.value);
    const ok =
      declaredType(types, 'Permit', 'allowed') === null &&
      declaredType(types, 'Permit', 'value') === 'uint256' &&
      declaredType(types, 'Permit', 'spender') === 'address' &&
      isAddress(domain.verifyingContract) &&
      isAddress(message.spender) &&
      amount !== null &&
      amount > 0n;
    return ok
      ? {
          kind: 'permit',
          token: domain.verifyingContract,
          spender: message.spender,
          amount,
          max: UINT256_MAX,
        }
      : null;
  }
  if (primaryType === 'PermitSingle') {
    const detailsType = declaredType(types, 'PermitSingle', 'details');
    const details = message.details;
    const amount = isPlainObject(details) ? toUint(details.amount) : null;
    const ok =
      !!detailsType &&
      declaredType(types, detailsType, 'amount') === 'uint160' &&
      declaredType(types, detailsType, 'token') === 'address' &&
      declaredType(types, 'PermitSingle', 'spender') === 'address' &&
      isAddress(details?.token) &&
      isAddress(message.spender) &&
      amount !== null &&
      amount > 0n &&
      amount <= UINT160_MAX;
    return ok
      ? {
          kind: 'permit2',
          token: details.token,
          spender: message.spender,
          amount,
          max: UINT160_MAX,
        }
      : null;
  }
  return null;
};

const findTronApprove = tx => {
  const contracts = tx?.raw_data?.contract;
  if (
    !isPlainObject(tx) ||
    typeof tx.raw_data_hex !== 'string' ||
    (Array.isArray(tx.signature) && tx.signature.length > 0) ||
    !Array.isArray(contracts) ||
    contracts.length !== 1 ||
    contracts[0]?.type !== 'TriggerSmartContract'
  ) {
    return null;
  }
  const value = contracts[0].parameter?.value;
  const call = readApproveHex(readTronCallData(value?.data));
  if (!call || typeof value?.contract_address !== 'string') {
    return null;
  }
  return {
    kind: 'tronApprove',
    token: toTronAddress(value.contract_address),
    spender: toTronAddress(`41${call.spenderHex}`),
    amount: call.amount,
    max: UINT256_MAX,
  };
};

/**
 * @param {{method:string, tx?:object, signTypeData?:any, tronTx?:object}} request
 *   `tx` is the EVM transaction (the dApp's params or the canonical tx),
 *   `signTypeData` the typed data, `tronTx` the Tron transaction.
 * @returns {{kind:'evmApprove'|'permit'|'permit2'|'tronApprove',
 *   token:string, spender:string, amount:bigint, max:bigint}|null}
 */
export const findEditableApproval = request => {
  try {
    const method = request?.method;
    if (EVM_TX_METHODS.includes(method)) {
      return findEvmApprove(request.tx);
    }
    if (TYPED_DATA_METHODS.includes(method)) {
      return findTypedApproval(request.signTypeData);
    }
    if (TRON_TX_METHODS.includes(method)) {
      return findTronApprove(request.tronTx);
    }
  } catch (e) {
    // A request the reader cannot handle is simply not editable.
  }
  return null;
};

// A deep copy through JSON: typed data and Tron raw_data are JSON already,
// and the signer reads typed data through the same JSON.parse.
const jsonCopy = value => JSON.parse(JSON.stringify(value));

// JSON with every object's keys in order, so two copies of the same typed
// data compare equal however their keys were written.
const sortedJson = value =>
  JSON.stringify(value, (key, item) =>
    isPlainObject(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map(name => [name, item[name]]),
        )
      : item,
  );
const hexOf = value =>
  typeof value === 'string' && value.length > 0
    ? value.toLowerCase().replace(/^0x/, '')
    : null;

/**
 * Whether the store's copy of a signature or Tron request (`stored`) is the
 * copy the user reviewed (`reviewed`), for an approval of `kind` from
 * findEditableApproval. The walletConnect thunk edits only its own stored copy,
 * so it must first know that copy is the reviewed one. Typed data: the same
 * parsed data (key order ignored). Tron: the same raw_data_hex and txID.
 * An EVM approve is bound by the review digest instead: false here.
 */
export const isSameReviewedRequest = (kind, stored, reviewed) => {
  if (kind === 'permit' || kind === 'permit2') {
    const a = parseEvmTypedDataParam(stored)?.data;
    const b = parseEvmTypedDataParam(reviewed)?.data;
    return !!a && !!b && sortedJson(a) === sortedJson(b);
  }
  if (kind === 'tronApprove') {
    const hex = hexOf(stored?.raw_data_hex);
    const txID = hexOf(stored?.txID);
    return (
      !!hex &&
      !!txID &&
      hex === hexOf(reviewed?.raw_data_hex) &&
      txID === hexOf(reviewed?.txID)
    );
  }
  return false;
};

/**
 * The request with only its approval amount changed: the EVM tx, the typed
 * data (a string stays a string) or the Tron transaction (raw_data_hex and
 * txID stale, see rebuildTronTransaction). Throws `{field:'request'}` when
 * the request is not editable and `{field:'amount'}` for an amount that is
 * not a bigint in 1..max.
 */
export const withApprovalAmount = (request, amount) => {
  const editable = findEditableApproval(request);
  if (!editable) {
    throw editError('request');
  }
  if (typeof amount !== 'bigint' || amount <= 0n || amount > editable.max) {
    throw editError('amount');
  }
  if (editable.kind === 'evmApprove') {
    const hex = request.tx.data.toLowerCase().slice(2);
    return {
      ...request.tx,
      data: `0x${hex.slice(0, 8 + WORD)}${toWord(amount)}`,
    };
  }
  if (editable.kind === 'tronApprove') {
    const tx = request.tronTx;
    const rawData = jsonCopy(tx.raw_data);
    const value = rawData.contract[0].parameter.value;
    const hex = readTronCallData(value.data);
    value.data = `${hex.slice(0, 8 + WORD)}${toWord(amount)}`;
    return {...tx, raw_data: rawData};
  }
  const {signTypeData} = request;
  const data = jsonCopy(parseEvmTypedDataParam(signTypeData).data);
  if (editable.kind === 'permit') {
    data.message.value = amount.toString();
  } else {
    data.message.details.amount = amount.toString();
  }
  return typeof signTypeData === 'string' ? JSON.stringify(data) : data;
};

const AMOUNT_TEXT = /^(\d*)(?:\.(\d*))?$/;

/**
 * Token units typed by the user → base units. Throws `{field, message}`:
 * empty, invalid, decimals, zero or max.
 */
export const parseApprovalAmount = (text, decimals, max) => {
  const value = String(text ?? '').trim();
  if (!value) {
    throw editError('empty', 'Enter an amount.');
  }
  const match = AMOUNT_TEXT.exec(value);
  if (!match || (!match[1] && !match[2])) {
    throw editError('invalid', 'Enter a number, like 100 or 0.5.');
  }
  const whole = match[1] || '0';
  const fraction = match[2] || '';
  if (fraction.length > decimals) {
    throw editError(
      'decimals',
      decimals === 0
        ? 'This token has no decimal places.'
        : `This token has at most ${decimals} decimal places.`,
    );
  }
  const amount =
    BigInt(whole) * 10n ** BigInt(decimals) +
    BigInt(fraction.padEnd(decimals, '0') || '0');
  if (amount === 0n) {
    throw editError('zero', 'Enter an amount above 0.');
  }
  if (amount > max) {
    throw editError('max', 'This amount is larger than this approval allows.');
  }
  return amount;
};

/** The site's amount as the edit screen shows it: "Unlimited" or "2.5 USDT". */
export const describeApprovalAmount = (amount, {decimals, symbol}) =>
  isUnlimitedAmount(amount)
    ? 'Unlimited'
    : `${formatApprovalAmount(amount, decimals)}${symbol ? ` ${symbol}` : ''}`;

/** Typed text → digits and one decimal point (a comma counts as one). */
export const cleanApprovalAmountText = text => {
  const kept = String(text ?? '')
    .replace(/,/g, '.')
    .replace(/[^0-9.]/g, '');
  const [whole, ...fraction] = kept.split('.');
  return fraction.length ? `${whole}.${fraction.join('')}` : whole;
};

/** Base units → token units, without trailing zeros. */
export const formatApprovalAmount = (amount, decimals) => {
  const text = ethers.formatUnits(amount, decimals);
  return text.endsWith('.0') ? text.slice(0, -2) : text;
};

/**
 * The `approvalAmount` the walletConnect thunk accepts: a decimal integer
 * string in 1..2^256-1. The bound of the request itself is checked by
 * withApprovalAmount.
 */
export const validateWalletConnectApprovalAmount = value => {
  if (typeof value !== 'string' || !DIGITS.test(value) || value.length > 78) {
    throw editError('amount');
  }
  const amount = BigInt(value);
  if (amount <= 0n || amount > UINT256_MAX) {
    throw editError('amount');
  }
  return amount;
};
