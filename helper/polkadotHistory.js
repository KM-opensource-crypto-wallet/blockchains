import {encodeAddress} from '@polkadot/util-crypto';
import {
  groupOwnTransfers,
  sumOwnTransfers,
} from 'dok-wallet-blockchain-networks/helper/ownTransfers';

// The most transfers Subscan gives at once.
export const POLKADOT_LIST_ROWS = 100;

// Subscan writes accounts as hex or as an address of any prefix.
const toDotAddress = value => {
  const id = typeof value === 'object' ? value?.Id : value;
  try {
    return id ? encodeAddress(id, 0) : null;
  } catch {
    return id;
  }
};

const readParams = params => {
  let list = params;
  if (typeof params === 'string') {
    try {
      list = JSON.parse(params);
    } catch {
      list = [];
    }
  }
  return Object.fromEntries(
    (Array.isArray(list) ? list : []).map(({name, value}) => [name, value]),
  );
};

// Anyone can make a token on Asset Hub and call it DOT. The balances pallet
// moves only the network's own coin; other rows must name it as their asset.
const isDot = ({module, asset_unique_id: id, asset_type, asset_symbol}) =>
  module === 'balances' ||
  (id
    ? id === 'DOT'
    : asset_symbol === 'DOT' && ['', 'native', undefined].includes(asset_type));

/**
 * The history out of Subscan's transfers, one row per transaction (a batch has
 * one transfer per payment): [{item, isDone, from, to, amount}].
 */
export const readDotTransfers = (transfers, address) =>
  groupOwnTransfers(transfers.filter(isDot), {
    address,
    // A transfer that came from another chain has no transaction hash.
    keyOf: item => item.hash || item.transfer_id || item,
    partsOf: ({from, to, amount_v2}) => [{from, to, amount: amount_v2}],
    isDone: ({success}) => success,
    cutAt: transfers[POLKADOT_LIST_ROWS - 1],
  });

const isEvent = (event, module, name) =>
  event?.module_id?.toLowerCase() === module && event.event_id === name;

const movedParts = events =>
  events
    .filter(event => isEvent(event, 'balances', 'Transfer'))
    .map(event => {
      const {from, to, amount} = readParams(event.params);
      return {from: toDotAddress(from), to: toDotAddress(to), amount};
    });

// What the transaction asked for: a plain payment, or a batch of them.
const askedParts = extrinsic => {
  const params = readParams(extrinsic.params);
  const calls = Array.isArray(params.calls)
    ? params.calls
        .filter(({call_module}) => call_module?.toLowerCase() === 'balances')
        .map(call => readParams(call.params))
    : [params];
  return calls
    .map(({dest, value}) => ({
      from: toDotAddress(extrinsic.account_id),
      to: toDotAddress(dest),
      amount: String(value ?? ''),
    }))
    .filter(({to}) => to);
};

/**
 * One transaction as Subscan gives it (`/api/scan/extrinsic`), for `address`:
 * {isDone, own}, `own` = {from, to, amount} or null when none of its payments
 * is of this address.
 *
 * A batch counts as done although some of its payments failed, so the events
 * decide: they name what really moved. Without the own payment among them, and
 * with a failure in the batch, the own one is not done.
 */
export const readDotExtrinsic = (extrinsic, address) => {
  const events = Array.isArray(extrinsic.event) ? extrinsic.event : [];
  const moved = sumOwnTransfers(movedParts(events), address);
  if (moved) {
    return {isDone: !!extrinsic.success, own: moved};
  }
  const hasFailure = events.some(
    event =>
      isEvent(event, 'utility', 'BatchInterrupted') ||
      isEvent(event, 'utility', 'ItemFailed'),
  );
  return {
    isDone: !!extrinsic.success && !hasFailure,
    own: sumOwnTransfers(askedParts(extrinsic), address),
  };
};
