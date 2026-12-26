/*
 * Review of a Tron WalletConnect transaction (pure, never throws). TronWeb's
 * trx.sign rejects a transaction whose raw_data does not match raw_data_hex and
 * txID, so the JSON read here is what gets signed. AccountPermissionUpdate
 * (hands the account to other keys), a contract call given without its data
 * and a transaction of another account are refused; approvals are graded like EVM approvals; contract calls, types
 * and amounts the wallet cannot read are danger.
 */
import bs58 from 'bs58';
import {getBytes, sha256} from 'ethers';
import {isUnlimitedAmount} from 'dok-wallet-blockchain-networks/helper/unlimitedAmount';

const LEVEL_RANK = {none: 0, warn: 1, danger: 2};
const TAKEOVER_TYPES = ['AccountPermissionUpdateContract'];
// The most a contract call may burn in fees. The wallet's own token sends use
// up to 1,000 TRX; a higher limit is unusual.
const HIGH_FEE_LIMIT_SUN = 1000000000n;
// Staking and resource management: they never move funds to another owner.
const RESOURCE_TYPES = [
  'FreezeBalanceContract',
  'UnfreezeBalanceContract',
  'FreezeBalanceV2Contract',
  'UnfreezeBalanceV2Contract',
  'WithdrawExpireUnfreezeContract',
  'CancelAllUnfreezeV2Contract',
  'DelegateResourceContract',
  'UnDelegateResourceContract',
  'VoteWitnessContract',
  'WithdrawBalanceContract',
];

const contractsOf = tx =>
  Array.isArray(tx?.raw_data?.contract) ? tx.raw_data.contract : null;

export const getTronTakeoverReason = tx => {
  const contracts = contractsOf(tx) || [];
  return contracts.some(c => TAKEOVER_TYPES.includes(c?.type))
    ? 'This request changes who controls your Tron account (AccountPermissionUpdate).'
    : null;
};

// Freezing the first way (Stake 1.0). Tron closed it when Stake 2.0 came, so
// no site has a use for it; unfreezing what was frozen that way still works.
export const getTronOldFreezeReason = tx =>
  (contractsOf(tx) || []).some(c => c?.type === 'FreezeBalanceContract')
    ? 'This request freezes TRX in the old way (FreezeBalance), which Tron no longer accepts.'
    : null;

// With no `data`, TronWeb signs the call it works out from
// `function_selector` and `parameter`, while this review, the preview and the
// fee read `data`. TronWeb always fills in `data` when it builds a
// transaction, so only a hand-made request looks like this.
export const getTronHiddenCallReason = tx => {
  const contracts = contractsOf(tx) || [];
  return contracts.some(contract => {
    const value = contract?.parameter?.value;
    return (
      contract?.type === 'TriggerSmartContract' &&
      !value?.data &&
      !!value?.function_selector
    );
  })
    ? 'This request gives its contract call in a form the wallet cannot show.'
    : null;
};

// An amount as every reader takes it: a whole number, or plain digits, within
// the 64 bits Tron stores. A missing one is 0. Null for anything else: TronWeb
// signs "1e9" as 1,000,000,000 while BigInt cannot read it.
const MAX_TRON_AMOUNT = 2n ** 63n - 1n;
export const readTronAmount = value => {
  if (value === undefined || value === null || value === '') {
    return 0n;
  }
  const isPlain =
    typeof value === 'number'
      ? Number.isInteger(value) && value >= 0
      : typeof value === 'string' && /^\d+$/.test(value);
  const amount = isPlain ? BigInt(value) : null;
  return amount !== null && amount <= MAX_TRON_AMOUNT ? amount : null;
};
// The same, for the review: it turns a throw into danger.
const amountOf = value => {
  const amount = readTronAmount(value);
  if (amount === null) {
    throw new Error('Unreadable Tron amount');
  }
  return amount;
};

// 41-prefixed hex → base58check "T…" address; anything else as given.
export const toTronAddress = value => {
  if (typeof value !== 'string' || !/^41[0-9a-fA-F]{40}$/.test(value)) {
    return String(value);
  }
  try {
    const payload = getBytes(`0x${value}`);
    const checksum = getBytes(sha256(sha256(payload))).slice(0, 4);
    return bs58.encode(Uint8Array.from([...payload, ...checksum]));
  } catch (e) {
    return value;
  }
};

// The wallet signs for its own account only. Without `walletAddress` (the
// screen before it knows the signer) nothing is compared.
export const getTronOtherOwnerReason = (tx, walletAddress) => {
  if (!walletAddress) {
    return null;
  }
  const other = (contractsOf(tx) || [])
    .map(contract => toTronAddress(contract?.parameter?.value?.owner_address))
    .find(owner => owner !== walletAddress);
  return other
    ? `This request acts for another Tron account (${other}), not for yours.`
    : null;
};

// Call data is read only when it is plain hex in whole bytes: that is the one
// form every reader (this review, TronWeb, the node) turns into the same
// bytes. Returns the lower-case hex without a prefix, or null.
const PLAIN_HEX = /^[0-9a-fA-F]*$/;
export const readTronCallData = value => {
  if (value === undefined || value === null || value === '') {
    return '';
  }
  if (typeof value !== 'string') {
    return null;
  }
  const hex = value.startsWith('0x') ? value.slice(2) : value;
  return PLAIN_HEX.test(hex) && hex.length % 2 === 0 ? hex.toLowerCase() : null;
};

const WORD_LENGTH = 64;
const wordAt = (data, index) =>
  data.slice(8 + index * WORD_LENGTH, 8 + (index + 1) * WORD_LENGTH);
// A 32-byte argument, or null when the call data is too short to hold it.
const fullWordAt = (data, index) => {
  const word = wordAt(data, index);
  return word.length === WORD_LENGTH ? word : null;
};
const addressWord = (data, index) => {
  const word = fullWordAt(data, index);
  return word ? toTronAddress(`41${word.slice(24)}`) : null;
};
const uintWord = (data, index) => {
  const word = fullWordAt(data, index);
  return word ? BigInt(`0x${word}`) : null;
};

const formatTrx = sun => {
  const value = BigInt(sun || 0);
  const fraction = (value % 1000000n)
    .toString()
    .padStart(6, '0')
    .replace(/0+$/, '');
  return `${value / 1000000n}${fraction ? `.${fraction}` : ''} TRX`;
};

// A delegation's lock is counted in blocks of 3 seconds; 3 days when the
// request names none.
const DEFAULT_LOCK_BLOCKS = 86400n;
const BLOCKS_PER_DAY = 28800;
const describeLock = period => {
  const blocks = amountOf(period) || DEFAULT_LOCK_BLOCKS;
  const days = Number((Number(blocks) / BLOCKS_PER_DAY).toFixed(1));
  return `${blocks} blocks (about ${days} days)`;
};

// What a staking or resource request does with the TRX: how much, for which
// resource, and whom it lends to.
const resourceRows = (type, value) => {
  const rows = [];
  const amount =
    value.frozen_balance ?? value.unfreeze_balance ?? value.balance;
  if (amount !== undefined && amount !== null) {
    rows.push({label: 'Amount', value: formatTrx(amountOf(amount))});
    rows.push({
      label: 'Resource',
      value: String(value.resource || 'BANDWIDTH'),
    });
  }
  if (value.receiver_address) {
    rows.push({
      label: 'Receiver',
      value: toTronAddress(value.receiver_address),
    });
  }
  if (type === 'DelegateResourceContract' && value.lock) {
    rows.push({label: 'Locked for', value: describeLock(value.lock_period)});
  }
  (Array.isArray(value.votes) ? value.votes : []).forEach(vote =>
    rows.push({
      label: 'Votes',
      value: `${vote?.vote_count} for ${toTronAddress(vote?.vote_address)}`,
    }),
  );
  return rows;
};

export const reviewTronTransaction = (tx, walletAddress) => {
  const result = {level: 'none', reasons: [], rows: [], blocked: false};
  const raise = (level, reason) => {
    if (LEVEL_RANK[level] > LEVEL_RANK[result.level]) {
      result.level = level;
    }
    if (reason && !result.reasons.includes(reason)) {
      result.reasons.push(reason);
    }
  };
  const contracts = contractsOf(tx);
  if (!contracts?.length) {
    raise('danger', 'This Tron transaction could not be read.');
    return result;
  }
  const otherOwner = getTronOtherOwnerReason(tx, walletAddress);
  if (otherOwner) {
    result.blocked = true;
    raise('danger', `${otherOwner} It cannot be signed.`);
  }
  const takeover = getTronTakeoverReason(tx);
  if (takeover) {
    result.blocked = true;
    raise('danger', `${takeover} It cannot be signed.`);
  }
  const oldFreeze = getTronOldFreezeReason(tx);
  if (oldFreeze) {
    result.blocked = true;
    raise('danger', `${oldFreeze} It cannot be signed.`);
  }
  const hiddenCall = getTronHiddenCallReason(tx);
  if (hiddenCall) {
    result.blocked = true;
    raise('danger', `${hiddenCall} It cannot be signed.`);
  }
  // fee_limit caps what a contract call may burn; other types have none.
  const feeLimit = tx?.raw_data?.fee_limit;
  if (feeLimit !== undefined && feeLimit !== null) {
    try {
      const limit = BigInt(feeLimit);
      result.rows.push({
        label: 'Fee limit',
        value: `up to ${formatTrx(limit)}`,
      });
      if (limit > HIGH_FEE_LIMIT_SUN) {
        raise(
          'warn',
          `This transaction may use up to ${formatTrx(
            limit,
          )} in network fees. That is higher than usual.`,
        );
      }
    } catch (e) {
      result.rows.push({label: 'Fee limit', value: 'Unknown'});
      raise(
        'danger',
        'The wallet could not read the fee limit of this transaction.',
      );
    }
  }
  try {
    contracts.forEach(contract => {
      const type = contract?.type;
      const value = contract?.parameter?.value || {};
      result.rows.push({label: 'Type', value: String(type)});
      if (value.owner_address !== undefined) {
        result.rows.push({
          label: 'Account',
          value: toTronAddress(value.owner_address),
        });
      }
      // 0 is the owner's own right; another number is a shared one.
      if (contract.Permission_id) {
        result.rows.push({
          label: 'Signs with permission',
          value: `#${contract.Permission_id}`,
        });
      }
      if (TAKEOVER_TYPES.includes(type)) {
        return;
      }
      if (RESOURCE_TYPES.includes(type)) {
        result.rows.push(...resourceRows(type, value));
        if (type === 'DelegateResourceContract') {
          raise(
            'warn',
            'This request lends the energy or bandwidth of your staked TRX to another account.',
          );
        }
        return;
      }
      if (type === 'TransferContract') {
        result.rows.push(
          {label: 'To', value: toTronAddress(value.to_address)},
          {label: 'Amount', value: formatTrx(amountOf(value.amount))},
        );
        return;
      }
      if (type === 'TransferAssetContract') {
        result.rows.push(
          {label: 'To', value: toTronAddress(value.to_address)},
          {
            label: 'Amount',
            value: `${amountOf(value.amount)} (token ${value.asset_name})`,
          },
        );
        return;
      }
      if (type !== 'TriggerSmartContract') {
        raise(
          'danger',
          `This Tron transaction type (${type}) is not checked by the wallet.`,
        );
        return;
      }
      result.rows.push({
        label: 'Contract',
        value: toTronAddress(value.contract_address),
      });
      const data = readTronCallData(value.data);
      if (data === null) {
        result.rows.push({
          label: 'Call data (raw)',
          value: String(value.data).slice(0, 200),
        });
        raise(
          'danger',
          'The call data of this transaction is not plain hex, so the wallet cannot tell what it does. Only continue if you trust this site.',
        );
        return;
      }
      const selector = data.slice(0, 8);
      const callValue = amountOf(value.call_value);
      if (callValue > 0n) {
        result.rows.push({label: 'Also sends', value: formatTrx(callValue)});
      }
      // TRC-10 tokens attached to the call go to the contract as well.
      const tokenValue = amountOf(value.call_token_value);
      if (tokenValue > 0n) {
        result.rows.push({
          label: 'Also sends TRC-10',
          value: `${tokenValue} of token ${value.token_id}`,
        });
        raise('warn', 'This call also sends TRC-10 tokens to the contract.');
      }
      const isTransfer = selector === 'a9059cbb';
      const isApprove = selector === '095ea7b3';
      const party = addressWord(data, 0);
      const amount = uintWord(data, 1);
      if ((isTransfer || isApprove) && (party === null || amount === null)) {
        // Too short to hold the address and the amount: never shown as 0.
        result.rows.push({
          label: isTransfer ? 'Transfer' : 'Approval',
          value: 'Address or amount could not be read',
        });
        raise(
          'danger',
          'The wallet could not read the address or the amount of this token call. Only continue if you trust this site.',
        );
      } else if (isTransfer) {
        result.rows.push(
          {label: 'To', value: party},
          {label: 'Amount', value: amount.toString()},
        );
      } else if (isApprove) {
        const spender = party;
        result.rows.push(
          {label: 'Spender', value: spender},
          {
            label: 'Amount',
            value: isUnlimitedAmount(amount) ? 'Unlimited' : amount.toString(),
          },
        );
        if (isUnlimitedAmount(amount)) {
          raise(
            'danger',
            `Gives ${spender} unlimited access to this token. It can move your entire balance at any time.`,
          );
        } else if (amount > 0n) {
          raise(
            'warn',
            `Lets ${spender} spend this amount of the token on your behalf.`,
          );
        } else {
          // The same call on an NFT contract gives access to NFT number 0.
          raise(
            'warn',
            `For a normal token this removes the access of ${spender}. For an NFT it gives access to the NFT with number 0.`,
          );
        }
      } else {
        result.rows.push({label: 'Function selector', value: `0x${selector}`});
        raise(
          'danger',
          'This transaction calls a contract function the wallet cannot check. Only continue if you trust this site.',
        );
      }
    });
  } catch (e) {
    raise('danger', 'This Tron transaction could not be read.');
  }
  return result;
};
