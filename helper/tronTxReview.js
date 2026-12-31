/*
 * Review of a Tron WalletConnect transaction (pure, never throws). TronWeb's
 * trx.sign rejects a transaction whose raw_data does not match raw_data_hex and
 * txID, so the JSON read here is what gets signed. AccountPermissionUpdate
 * (hands the account to other keys), a contract call given without its data
 * and a transaction of another account are refused; approvals are graded like
 * EVM approvals; contract calls, types and amounts the wallet cannot read are
 * danger. TronWeb ignores fields it does not know, so a field is only shown
 * when its type really has it: a site could add any other one.
 */
import bs58 from 'bs58';
import {getBytes, sha256} from 'ethers';
import {
  describeTime,
  PERMIT2_ENDS_AT_ONCE,
} from 'dok-wallet-blockchain-networks/helper/describeTime';
import {AMOUNT_OR_TOKEN_ID} from 'dok-wallet-blockchain-networks/helper/evmTxReview';
import {memoRow} from 'dok-wallet-blockchain-networks/helper/memoRow';
import {
  UNKNOWN_TOKEN_NOTE,
  UNKNOWN_TOKEN_REASON,
} from 'dok-wallet-blockchain-networks/helper/tokenReview';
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

// Types with a fixed price that Tron burns (the network's own settings
// getAccountUpgradeCost, getAssetIssueFee and getExchangeCreateFee).
const COSTLY_TYPES = {
  WitnessCreateContract:
    'This request makes your account a candidate for Super Representative. Tron burns 9,999 TRX of your balance for it.',
  AssetIssueContract:
    'This request creates a new TRC-10 token. Tron burns 1,024 TRX of your balance for it.',
  ExchangeCreateContract:
    'This request opens an exchange pair with your tokens. Tron burns 1,024 TRX of your balance for it.',
};
// Contract functions besides approve that let someone spend tokens.
const ADDS_ALLOWANCE = ['39509351', 'd73dd623'];
const PERMIT2_APPROVE = '87517c45';
const TRANSFER_FROM = '23b872dd';
const SET_APPROVAL_FOR_ALL = 'a22cb465';
const MAX_FIELD_LENGTH = 200;

// The amount field of each staking type (the others have none).
const RESOURCE_AMOUNTS = {
  FreezeBalanceContract: 'frozen_balance',
  FreezeBalanceV2Contract: 'frozen_balance',
  UnfreezeBalanceV2Contract: 'unfreeze_balance',
  DelegateResourceContract: 'balance',
  UnDelegateResourceContract: 'balance',
};
const RESOURCE_RECEIVERS = [
  'FreezeBalanceContract',
  'UnfreezeBalanceContract',
  'DelegateResourceContract',
  'UnDelegateResourceContract',
];
// What TronWeb signs of every other type it knows, and how to show it.
const TOKEN_FIELDS = {exchange_id: 'number', token_id: 'text', quant: 'number'};
const SIGNED_FIELDS = {
  ParticipateAssetIssueContract: {
    to_address: 'address',
    asset_name: 'text',
    amount: 'trx',
  },
  WitnessCreateContract: {url: 'text'},
  WitnessUpdateContract: {update_url: 'text'},
  CreateSmartContract: {
    name: 'plain',
    call_value: 'trx',
    call_token_value: 'number',
    token_id: 'plain',
    consume_user_resource_percent: 'number',
    origin_energy_limit: 'number',
    bytecode: 'plain',
    parameter: 'plain',
  },
  ClearABIContract: {contract_address: 'address'},
  UpdateBrokerageContract: {brokerage: 'number'},
  AssetIssueContract: {
    name: 'text',
    abbr: 'text',
    description: 'text',
    url: 'text',
    total_supply: 'number',
    trx_num: 'number',
    num: 'number',
    precision: 'number',
    start_time: 'number',
    end_time: 'number',
    free_asset_net_limit: 'number',
    public_free_asset_net_limit: 'number',
    frozen_supply: 'plain',
  },
  AccountCreateContract: {account_address: 'address'},
  AccountUpdateContract: {account_name: 'text'},
  SetAccountIdContract: {account_id: 'text'},
  ProposalCreateContract: {parameters: 'plain'},
  ProposalDeleteContract: {proposal_id: 'number'},
  ProposalApproveContract: {proposal_id: 'number', is_add_approval: 'plain'},
  ExchangeCreateContract: {
    first_token_id: 'text',
    first_token_balance: 'number',
    second_token_id: 'text',
    second_token_balance: 'number',
  },
  ExchangeInjectContract: TOKEN_FIELDS,
  ExchangeWithdrawContract: TOKEN_FIELDS,
  ExchangeTransactionContract: {...TOKEN_FIELDS, expected: 'number'},
  UpdateSettingContract: {
    contract_address: 'address',
    consume_user_resource_percent: 'number',
  },
  UpdateEnergyLimitContract: {
    contract_address: 'address',
    origin_energy_limit: 'number',
  },
  UpdateAssetContract: {
    description: 'text',
    url: 'text',
    new_limit: 'number',
    new_public_limit: 'number',
  },
};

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
  // A Tron transaction holds one; TronWeb signs the first and drops the rest.
  if (contracts.length > 1) {
    return 'This request lists several actions, but Tron would only sign the first one.';
  }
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
  if (RESOURCE_AMOUNTS[type]) {
    rows.push({
      label: 'Amount',
      value: formatTrx(amountOf(value[RESOURCE_AMOUNTS[type]])),
    });
    rows.push({
      label: 'Resource',
      // Any other text is signed as bandwidth.
      value: ['ENERGY', 'TRON_POWER'].includes(value.resource)
        ? value.resource
        : 'BANDWIDTH',
    });
  }
  if (RESOURCE_RECEIVERS.includes(type) && value.receiver_address) {
    rows.push({
      label: 'Receiver',
      value: toTronAddress(value.receiver_address),
    });
  }
  if (type === 'DelegateResourceContract' && value.lock) {
    rows.push({label: 'Locked for', value: describeLock(value.lock_period)});
  }
  if (type === 'VoteWitnessContract') {
    (Array.isArray(value.votes) ? value.votes : []).forEach(vote =>
      rows.push({
        label: 'Votes',
        value: `${amountOf(vote?.vote_count)} for ${toTronAddress(
          vote?.vote_address,
        )}`,
      }),
    );
  }
  return rows;
};

const FIELD_READERS = {
  address: toTronAddress,
  number: value => amountOf(value).toString(),
  trx: value => formatTrx(amountOf(value)),
  // Tron keeps its texts as hex.
  text: value =>
    typeof value === 'string' && PLAIN_HEX.test(value)
      ? memoRow(value).value
      : String(value),
  plain: value =>
    typeof value === 'object' ? JSON.stringify(value) : String(value),
};
const clip = text =>
  text.length > MAX_FIELD_LENGTH ? `${text.slice(0, MAX_FIELD_LENGTH)}…` : text;

// What is signed of a type the wallet does not check.
const fieldRows = (type, value) => {
  // A new contract has its fields one level deeper, as TronWeb reads them. In
  // any other type TronWeb ignores such a field, so it must not be shown.
  const fields =
    type === 'CreateSmartContract' && value.new_contract
      ? {
          call_token_value: value.call_token_value,
          token_id: value.token_id,
          ...value.new_contract,
        }
      : value;
  return Object.entries(SIGNED_FIELDS[type] ?? {})
    .filter(([name]) => ![undefined, null, ''].includes(fields[name]))
    .map(([name, kind]) => ({
      label: name,
      value: clip(FIELD_READERS[kind](fields[name])),
    }));
};

// What the approvals of all kinds say about their amount.
const raiseAllowance = (spender, amount, raise, {isMore, mayBeNft} = {}) => {
  if (isUnlimitedAmount(amount)) {
    raise(
      'danger',
      `Gives ${spender} unlimited access to this token. It can move your entire balance at any time.`,
    );
  } else if (amount > 0n) {
    raise(
      'warn',
      mayBeNft
        ? `Lets ${spender} spend this amount of the token, or transfer this NFT, on your behalf.`
        : `Lets ${spender} spend this amount of the token on your behalf${
            isMore ? ', on top of what it may spend already' : ''
          }.`,
    );
  }
};
const describeAllowance = amount =>
  isUnlimitedAmount(amount) ? 'Unlimited' : amount.toString();

/** `knownTokens`: getKnownTokenContracts of the signing wallet. */
export const reviewTronTransaction = (tx, walletAddress, knownTokens) => {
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
  // The memo: a few payments are only booked for the right person with it.
  const memo = tx?.raw_data?.data;
  if (memo) {
    result.rows.push(memoRow(memo));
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
        if (COSTLY_TYPES[type]) {
          raise('danger', COSTLY_TYPES[type]);
        }
        raise(
          'danger',
          `This Tron transaction type (${type}) is not checked by the wallet.`,
        );
        result.rows.push(...fieldRows(type, value));
        return;
      }
      const token = toTronAddress(value.contract_address);
      const isKnownToken = (knownTokens ?? []).includes(token.toLowerCase());
      // Shown in whole units for a token of the wallet.
      const assetOf = amount =>
        isKnownToken ? {asset: {contract: token, amount: String(amount)}} : {};
      result.rows.push({label: 'Contract', value: token});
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
      const addsAllowance = ADDS_ALLOWANCE.includes(selector);
      const party = addressWord(data, 0);
      const amount = uintWord(data, 1);
      if (
        (isTransfer || isApprove || addsAllowance) &&
        (party === null || amount === null)
      ) {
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
          {label: 'Amount', value: amount.toString(), ...assetOf(amount)},
        );
        if (!isKnownToken) {
          raise('warn', UNKNOWN_TOKEN_REASON);
        }
      } else if (addsAllowance) {
        result.rows.push(
          {label: 'Spender', value: party},
          {
            label: 'Added amount',
            value: describeAllowance(amount),
            ...(isUnlimitedAmount(amount) ? {} : assetOf(amount)),
          },
        );
        raiseAllowance(party, amount, raise, {isMore: true});
        if (!isKnownToken) {
          raise('warn', UNKNOWN_TOKEN_NOTE);
        }
      } else if (isApprove) {
        // TRC-20 and TRC-721 share this call: a contract that is not a token
        // of the wallet may be an NFT collection.
        const spender = party;
        result.rows.push(
          {label: 'Spender', value: spender},
          {
            label: isKnownToken ? 'Amount' : AMOUNT_OR_TOKEN_ID,
            value: describeAllowance(amount),
          },
        );
        raiseAllowance(spender, amount, raise, {mayBeNft: !isKnownToken});
        if (amount === 0n) {
          // The same call on an NFT contract gives access to NFT number 0.
          raise(
            'warn',
            `For a normal token this removes the access of ${spender}. For an NFT it gives access to the NFT with number 0.`,
          );
        }
      } else {
        result.rows.push({label: 'Function selector', value: `0x${selector}`});
        const [spender, allowed, expires] = [
          addressWord(data, 1),
          uintWord(data, 2),
          uintWord(data, 3),
        ];
        if (
          selector === PERMIT2_APPROVE &&
          party &&
          spender &&
          allowed !== null &&
          expires !== null
        ) {
          // The form of a Permit2 approval. No Permit2 address of Tron is
          // known to the wallet, so the contract stays unchecked (below).
          result.rows.push(
            {label: 'Token', value: party},
            {label: 'Spender', value: spender},
            {label: 'Amount', value: describeAllowance(allowed)},
            {
              label: 'Valid until',
              value: describeTime(expires, PERMIT2_ENDS_AT_ONCE),
            },
          );
          raiseAllowance(spender, allowed, raise);
        } else if (selector === TRANSFER_FROM && party && spender) {
          result.rows.push(
            {label: 'From', value: party},
            {label: 'To', value: spender},
            ...(allowed === null
              ? []
              : [{label: AMOUNT_OR_TOKEN_ID, value: allowed.toString()}]),
          );
        } else if (selector === SET_APPROVAL_FOR_ALL && party && amount) {
          result.rows.push({label: 'Operator', value: party});
          raise(
            'danger',
            `Gives ${party} control over every token you own in this collection.`,
          );
        }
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
