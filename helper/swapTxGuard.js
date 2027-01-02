/*
 * Checks a swap transaction that an exchange provider built, before the
 * wallet prices or signs it (pure, throws with the reason). The swap screen
 * shows one amount of one coin or token. The transaction may spend no more
 * than that, may not call the wallet's own account, and may not give access
 * to the wallet's tokens: the app asks for approvals in its own step.
 */
import BigNumber from 'bignumber.js';
import {AbiCoder} from 'ethers';
import {getLeastPayout} from 'dok-wallet-blockchain-networks/helper/slippage';
import {WRAPPED_SOL_MINT} from 'dok-wallet-blockchain-networks/helper/solanaTxReview';
import {toTronAddress} from 'dok-wallet-blockchain-networks/helper/tronTxReview';
import {createTally} from 'dok-wallet-blockchain-networks/helper/walletConnectAssetChanges';

// Calls that give another address access to tokens or to the wallet's
// lending positions, or move tokens in a way the screen does not show. A swap
// never needs one.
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
  // Aave credit delegation, Compound III managers, Morpho Blue and Balancer
  // relayer rights.
  c04a8a10: 'approveDelegation',
  '110496e5': 'allow',
  bb24d994: 'allowBySig',
  eecea000: 'setAuthorization',
  fa6e671d: 'setRelayerApproval',
};
// Calls that take tokens out of the wallet's positions or destroy them:
// vault and lending withdrawals and borrows to a named receiver, collateral
// moved to another account, liquidity taken out of a Uniswap V3 or V4
// position, calls made for the wallet's lending accounts, and burns.
const OUTFLOW_CALLS = {
  ba087652: 'redeem',
  b460af94: 'withdraw',
  '69328dec': 'withdraw',
  '42966c68': 'burn',
  '79cc6790': 'burnFrom',
  // Compound III
  c3b35a7e: 'withdrawTo',
  26441318: 'withdrawFrom',
  '439e2e45': 'transferAsset',
  c1ee2c18: 'transferAssetFrom',
  // Morpho Blue
  '50d8cd4b': 'borrow',
  '5c2bea49': 'withdraw',
  '8720316d': 'withdrawCollateral',
  // Uniswap V3 positions
  '0c49ccbe': 'decreaseLiquidity',
  fc6f7865: 'collect',
  // Uniswap V4 PositionManager
  dd46508f: 'modifyLiquidities',
  // Euler EVC
  c16ae7a4: 'batch',
  '1f8b5215': 'call',
};
// multicall(bytes[]), multicall(uint256 deadline, bytes[]) and
// multicall(bytes32 previousBlockhash, bytes[]): the contract runs each call
// of the list as if the wallet called it directly, so each is checked like
// the call itself.
const MULTICALLS = {
  ac9650d8: ['bytes[]'],
  '5ae401dc': ['uint256', 'bytes[]'],
  '1f0464d1': ['bytes32', 'bytes[]'],
};
// Multicalls inside a multicall are opened down to this depth.
const MAX_MULTICALL_DEPTH = 3;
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

const refuseListedCall = selector => {
  if (ACCESS_CALLS[selector]) {
    refuse(
      `it calls ${ACCESS_CALLS[selector]}, which gives access to your tokens. The app asks for approvals in its own step.`,
    );
  }
  if (OUTFLOW_CALLS[selector]) {
    refuse(
      `it calls ${OUTFLOW_CALLS[selector]}, which takes tokens out of your wallet or its positions.`,
    );
  }
};

// The calls a multicall lists (hex without 0x), or null when its data cannot
// be read.
const multicallCallsOf = (hex, selector) => {
  try {
    const decoded = AbiCoder.defaultAbiCoder().decode(
      MULTICALLS[selector],
      `0x${hex.slice(8)}`,
    );
    const calls = Array.from(decoded[decoded.length - 1], readCallData);
    return calls.includes(null) ? null : calls;
  } catch (e) {
    return null;
  }
};

const checkCallData = ({hex, depth, ...call}) => {
  const {to, contractAddress, isToken, limit, same} = call;
  const selector = hex.slice(0, 8);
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
  if (!MULTICALLS[selector]) {
    return;
  }
  const calls =
    depth < MAX_MULTICALL_DEPTH ? multicallCallsOf(hex, selector) : null;
  if (calls === null) {
    refuse('its call data cannot be read.');
  }
  calls.forEach(inner => {
    refuseListedCall(inner.slice(0, 8));
    checkCallData({...call, hex: inner, depth: depth + 1});
  });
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
  refuseListedCall(hex.slice(0, 8));
  const isToken = Boolean(contractAddress);
  const limit = toUnits(amount, isToken ? decimal : coinDecimals);
  if (limit === null) {
    refuse('the swap amount cannot be read.');
  }
  checkCallData({hex, to, contractAddress, isToken, limit, same, depth: 0});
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

const refuseUnreadable = result => {
  if (result.status !== 'success' || !Array.isArray(result.changes)) {
    refuse(
      'the simulation of it could not be read, so what it moves is not known. Choose another provider.',
    );
  }
};

// What a node's simulation of the swap says leaves the wallet: a SimResult
// (helper/walletConnectAssetChanges) for the wallet's account, or null. Only
// the coin or token shown may leave, and no more than the amount shown.
// Without a run (no node could run it) or after a reverted one, the call
// checks above are the only ones; a run whose answer cannot be read is
// refused, since what it moves is not known.
const refuseOutflows = ({
  result,
  amount,
  contractAddress,
  decimal,
  coinDecimals,
  tokenType,
  same,
}) => {
  if (!result || result.status === 'reverted') {
    return;
  }
  refuseUnreadable(result);
  const isToken = Boolean(contractAddress);
  const limit = toUnits(amount, isToken ? decimal : coinDecimals);
  for (const {asset, delta} of result.changes) {
    const moved = BigInt(delta);
    if (moved >= 0n) {
      continue;
    }
    const isShown = isToken
      ? asset?.type === tokenType && same(asset.contract, contractAddress)
      : asset?.type === 'native';
    if (!isShown) {
      refuse(
        'it would also move a coin or token other than the one shown out of your wallet.',
      );
    }
    if (limit === null || -moved > limit) {
      refuse('it would move more than the amount shown out of your wallet.');
    }
  }
};

/**
 * What the swap pays out must arrive where the swap screen says: at `address`,
 * the wallet's own or the one the user chose. `payout`: {address, symbol,
 * amount, slippage, contractAddress, decimal} of the coin that is bought;
 * `units`: what the test run paid to that address, a BigInt.
 */
export const refuseMissingPayout = ({payout, units}) => {
  if (units <= 0n) {
    refuse(
      `the ${payout.symbol} would not arrive at ${payout.address}. Choose another provider.`,
    );
  }
  // Without the amount or the digits of the coin only its arrival counts.
  if (
    !payout.amount ||
    !Number.isInteger(Number(payout.decimal ?? Number.NaN))
  ) {
    return;
  }
  const shown = new BigNumber(payout.amount);
  const received = new BigNumber(units.toString()).shiftedBy(
    -Number(payout.decimal),
  );
  if (received.lt(getLeastPayout(payout))) {
    refuse(
      `only ${received.toFixed()} of the ${shown.toFixed()} ${
        payout.symbol
      } shown would arrive at ${payout.address}. Choose another provider.`,
    );
  }
};

// `result`: the run as the payout address sees it, judged like the outflows
// above: no run or a failed one shows nothing, one that cannot be read is
// refused.
const refuseUnpaidSwap = ({result, payout, coinType, tokenType, same}) => {
  if (!payout || !result || result.status === 'reverted') {
    return;
  }
  refuseUnreadable(result);
  const units = result.changes
    .filter(({asset}) =>
      payout.contractAddress
        ? asset?.type === tokenType &&
          same(asset.contract, payout.contractAddress)
        : asset?.type === coinType,
    )
    .reduce((sum, {delta}) => sum + BigInt(delta), 0n);
  refuseMissingPayout({payout, units});
};

export const refuseUnpaidEvmSwap = ({result, payout}) =>
  refuseUnpaidSwap({
    result,
    payout,
    coinType: 'native',
    tokenType: 'erc20',
    same: sameEvm,
  });

export const refuseUnpaidTronSwap = ({result, payout}) =>
  refuseUnpaidSwap({
    result,
    payout,
    coinType: 'native',
    tokenType: 'trc20',
    same: sameTron,
  });

// EVM: `result` from parseEvmSimulation.
export const refuseSwapOutflows = shown =>
  refuseOutflows({
    ...shown,
    coinDecimals: 18,
    tokenType: 'erc20',
    same: sameEvm,
  });

// Tron: `result` from parseTronSimulation; TRX has 6 decimals.
export const refuseTronSwapOutflows = shown =>
  refuseOutflows({
    ...shown,
    coinDecimals: 6,
    tokenType: 'trc20',
    same: sameTron,
  });

const SOL = {type: 'native', contract: null};

// Solana: `results` from parseSolanaSimulation, one for each transaction up to
// this one, added up: a later one may spend what an earlier one brought. SOL
// and wrapped SOL are one coin; `allowance` of it may leave for rent and tips.
export const refuseSolanaSwapOutflows = ({
  results,
  allowance,
  contractAddress,
  ...shown
}) => {
  if (results.some(({status}) => status === 'reverted')) {
    return;
  }
  results.forEach(refuseUnreadable);
  const tally = createTally();
  tally.add(SOL, allowance);
  for (const {asset, delta} of results.flatMap(({changes}) => changes)) {
    tally.add(asset.contract === WRAPPED_SOL_MINT ? SOL : asset, BigInt(delta));
  }
  refuseOutflows({
    ...shown,
    contractAddress:
      contractAddress === WRAPPED_SOL_MINT ? null : contractAddress,
    result: {status: 'success', changes: tally.changes()},
    coinDecimals: 9,
    tokenType: 'spl',
    same: (a, b) => a === b,
  });
};

// `pre` / `post`: the jsonParsed accounts of a Solana test run. A program can
// let somebody spend from a token account of the wallet, or close it (which
// pays out wrapped SOL), without moving anything.
export const refuseNewSpender = ({pre, post}, wallet) => {
  const infoOf = account => account?.data?.parsed?.info;
  const isNamed = post.some((account, i) => {
    const info = infoOf(account);
    return (
      info?.owner === wallet &&
      ['delegate', 'closeAuthority'].some(
        right =>
          info[right] &&
          info[right] !== wallet &&
          info[right] !== infoOf(pre[i])?.[right],
      )
    );
  });
  if (isNamed) {
    refuse('it would let another address spend tokens from your wallet.');
  }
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
  if (contracts[0]?.type !== 'TriggerSmartContract') {
    refuse('it is not a contract call.');
  }
  const feeLimit = readUnits(decoded.fee_limit);
  if (feeLimit === null || feeLimit > MAX_TRON_FEE_LIMIT_SUN) {
    refuse('its fee limit is above 1,000 TRX.');
  }
  refuseUnsafeTronSwapCall({call: contracts[0]?.parameter?.value, ...shown});
};

// The transaction a node built (wallet/triggersmartcontract) from the checked
// call `call`; it is what gets signed. It must pass the raw checks above and
// be that call: same account, contract, data and coin value, with the fee limit
// that was asked for. Its TRC-10 value is zero by the raw checks, as the
// checked call's is.
export const refuseChangedTronSwap = ({
  transaction,
  call,
  feeLimit,
  ...shown
}) => {
  const decoded = transaction?.raw_data;
  refuseUnsafeTronRawSwap({decoded, ...shown});
  const built = decoded.contract[0].parameter?.value;
  const isSame =
    sameTron(built?.owner_address, call?.owner_address) &&
    sameTron(built?.contract_address, call?.contract_address) &&
    readCallData(built?.data) === readCallData(call?.data) &&
    readUnits(built?.call_value) === readUnits(call?.call_value) &&
    readUnits(decoded.fee_limit) === readUnits(feeLimit);
  if (!isSame) {
    refuse('the transaction the node built is not the swap that was checked.');
  }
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
