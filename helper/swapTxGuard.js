/*
 * Checks a swap transaction that an exchange provider built, before the
 * wallet prices or signs it (pure, throws with the reason). The swap screen
 * shows one amount of one coin or token. The transaction may spend no more
 * than that, may not call the wallet's own account, and may not give access
 * to the wallet's tokens: the app asks for approvals in its own step.
 */
import BigNumber from 'bignumber.js';
import {toTronAddress} from 'dok-wallet-blockchain-networks/helper/tronTxReview';

// Calls that give another address access to tokens, or move tokens in a way
// the screen does not show. A swap never needs one.
const ACCESS_CALLS = {
  '095ea7b3': 'approve',
  39509351: 'increaseAllowance',
  d73dd623: 'increaseApproval',
  cae9ca51: 'approveAndCall',
  '3177029f': 'approveAndCall',
  a22cb465: 'setApprovalForAll',
  d505accf: 'permit',
  '8fcbaf0c': 'permit',
  '87517c45': 'approve (Permit2)',
  '23b872dd': 'transferFrom',
  '42842e0e': 'safeTransferFrom',
  b88d4fde: 'safeTransferFrom',
  f242432a: 'safeTransferFrom',
  '2eb2c2d6': 'safeBatchTransferFrom',
  '4000aea0': 'transferAndCall',
  '1296ee62': 'transferAndCall',
  d8fbe994: 'transferFromAndCall',
  c1d34b89: 'transferFromAndCall',
  '9bd9bbc6': 'send',
  '959b8c3f': 'authorizeOperator',
  '62ad1b83': 'operatorSend',
};
const TRANSFER = 'a9059cbb';
// transfer(address,uint256): selector and two 32-byte words.
const TRANSFER_HEX_LENGTH = 8 + 2 * 64;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const EVM_ZERO = `0x${'0'.repeat(40)}`;
const TRON_ZERO = toTronAddress(`41${'0'.repeat(40)}`);

// Starts with "The" so the Transfer screen shows it when the fee estimate
// stops (calculateEstimateFee).
export const SWAP_REFUSED_PREFIX = 'The swap was stopped:';

const refuse = reason => {
  throw new Error(`${SWAP_REFUSED_PREFIX} ${reason}`);
};

// The amount shown, in the smallest unit; rounded up so the limit is never
// below what the provider worked out from the same amount.
const toUnits = (amount, decimals) => {
  const value = new BigNumber(amount);
  const places = Number(decimals);
  if (!value.isFinite() || value.isNegative() || !Number.isInteger(places)) {
    return null;
  }
  return BigInt(
    value.shiftedBy(places).integerValue(BigNumber.ROUND_CEIL).toFixed(),
  );
};

// A whole number of the smallest unit: decimal or 0x hex text, or a safe
// integer. Null for anything else ("1e18", negatives).
const readUnits = value => {
  if (value === undefined || value === null || value === '') {
    return 0n;
  }
  if (typeof value === 'number' && !Number.isSafeInteger(value)) {
    return null;
  }
  if (typeof value === 'string' && !/^(0x[0-9a-fA-F]+|\d+)$/.test(value)) {
    return null;
  }
  try {
    const units = BigInt(value);
    return units < 0n ? null : units;
  } catch (e) {
    return null;
  }
};

const readCallData = data => {
  if (data === undefined || data === null || data === '' || data === '0x') {
    return '';
  }
  const hex = typeof data === 'string' ? data.replace(/^0x/i, '') : null;
  return hex !== null && /^[0-9a-fA-F]*$/.test(hex) && hex.length % 2 === 0
    ? hex.toLowerCase()
    : null;
};

const checkCall = ({
  to,
  from,
  data,
  value,
  amount,
  contractAddress,
  decimal,
  coinDecimals,
  same,
  zero,
}) => {
  if (!to) {
    refuse('it has no contract to call.');
  }
  if (same(to, from)) {
    refuse('it calls your own account instead of a swap contract.');
  }
  if (same(to, zero)) {
    refuse('it calls the zero address.');
  }
  const hex = readCallData(data);
  if (hex === null) {
    refuse('its call data cannot be read.');
  }
  const selector = hex.slice(0, 8);
  if (ACCESS_CALLS[selector]) {
    refuse(
      `it calls ${ACCESS_CALLS[selector]}, which gives access to your tokens. The app asks for approvals in its own step.`,
    );
  }
  const isToken = Boolean(contractAddress);
  const limit = toUnits(amount, isToken ? decimal : coinDecimals);
  if (limit === null) {
    refuse('the swap amount cannot be read.');
  }
  // The only call allowed on the token being swapped is a transfer of at
  // most the amount shown; a transfer of any other token is refused.
  if (selector === TRANSFER || (isToken && same(to, contractAddress))) {
    const sent =
      selector === TRANSFER && hex.length === TRANSFER_HEX_LENGTH
        ? BigInt(`0x${hex.slice(72)}`)
        : null;
    if (
      !isToken ||
      !same(to, contractAddress) ||
      sent === null ||
      sent > limit
    ) {
      refuse('it sends a token other than the one shown, or more of it.');
    }
  }
  const coins = readUnits(value);
  if (isToken && coins !== 0n) {
    refuse(
      'it also spends coins that the swap screen does not show. Choose another provider.',
    );
  }
  if (coins === null || coins > limit) {
    refuse('it spends more than the amount shown. Choose another provider.');
  }
};

const sameEvm = (a, b) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  a.toLowerCase() === b.toLowerCase();

// Base58 is case-sensitive; 41-hex in any case becomes base58 first.
const sameTron = (a, b) =>
  typeof a === 'string' &&
  typeof b === 'string' &&
  toTronAddress(a) === toTronAddress(b);

// swapData = {to, data, value}; `contractAddress`/`decimal` are the token
// being swapped, absent for the chain's coin.
export const refuseUnsafeEvmSwap = ({
  swapData,
  from,
  amount,
  contractAddress,
  decimal,
}) => {
  const to = swapData?.to;
  if (to !== undefined && to !== null && !EVM_ADDRESS.test(String(to))) {
    refuse('its contract address cannot be read.');
  }
  checkCall({
    to,
    from,
    data: swapData?.data,
    value: swapData?.value,
    amount,
    contractAddress,
    decimal,
    coinDecimals: 18,
    same: sameEvm,
    zero: EVM_ZERO,
  });
};

// call = the TriggerSmartContract value: {owner_address, contract_address,
// data, call_value, call_token_value, token_id}.
export const refuseUnsafeTronSwapCall = ({
  call,
  from,
  amount,
  contractAddress,
  decimal,
}) => {
  if (!sameTron(call?.owner_address, from)) {
    refuse('it acts for another Tron account, not for yours.');
  }
  if (readUnits(call?.call_token_value) !== 0n) {
    refuse('it also sends a TRC-10 token that the swap screen does not show.');
  }
  checkCall({
    to: call?.contract_address,
    from,
    data: call?.data,
    value: call?.call_value,
    amount,
    contractAddress,
    decimal,
    coinDecimals: 6,
    same: sameTron,
    zero: TRON_ZERO,
  });
};

// The app's own Tron contract calls set at most this fee limit; a failed
// call can burn up to the limit.
const MAX_TRON_FEE_LIMIT_SUN = 1000000000n;

// `decoded` = raw_data as TronWeb decodes the provider's raw transaction, or
// null when it could not be decoded.
export const refuseUnsafeTronRawSwap = ({decoded, ...shown}) => {
  const contracts = decoded?.contract;
  if (!Array.isArray(contracts) || contracts.length !== 1) {
    refuse('its transaction cannot be read.');
  }
  const feeLimit = readUnits(decoded.fee_limit);
  if (feeLimit === null || feeLimit > MAX_TRON_FEE_LIMIT_SUN) {
    refuse('its fee limit is above 1,000 TRX.');
  }
  refuseUnsafeTronSwapCall({call: contracts[0]?.parameter?.value, ...shown});
};

// Uniswap swaps give the router access through Permit2. Only the Permit2
// contract itself is called, with this ABI, whatever the quote names.
export const PERMIT2_ADDRESS = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
export const PERMIT2_ABI = [
  'function allowance(address owner, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)',
  'function approve(address token, address spender, uint160 amount, uint48 expiration)',
];

export const requirePermit2 = address => {
  if (!sameEvm(address, PERMIT2_ADDRESS)) {
    refuse('the address it names is not the Permit2 contract.');
  }
};
