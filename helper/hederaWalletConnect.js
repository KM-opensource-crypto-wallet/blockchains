/*
 * Human-readable summary of a HIP-820 WalletConnect request for the
 * transaction modal. Requests arrive as base64 protobuf, which is meaningless
 * to the user; this decodes what can be shown (transaction type, payer, memo,
 * fee cap, HBAR transfers) and never throws — undecodable input is returned as
 * the raw params. The SDK is required lazily so the modal bundle does not
 * load it for other chains.
 */
import {decodeEvmCalldata} from 'dok-wallet-blockchain-networks/helper/evmCalldata';

const signerOf = params => params?.signerAccountId?.split(':')?.pop();

// eslint-disable-next-line no-undef
const fromBase64 = value => Buffer.from(value, 'base64');

// Senders (negative) first, then recipients, so the list reads top-down.
const sortTransfers = transfers =>
  transfers.sort((a, b) => a.sortKey - b.sortKey).map(({sortKey, ...t}) => t);

const describeTransactionBytes = ({Transaction}, bytes) => {
  const tx = Transaction.fromBytes(bytes);
  const summary = {
    type: tx.constructor.name,
    payer: tx.transactionId?.accountId?.toString(),
    memo: tx.transactionMemo || '',
  };
  const maxFee = tx.maxTransactionFee?.toString();
  if (maxFee) {
    summary.maxFee = maxFee;
  }
  const hbarTransfers = tx.hbarTransfers;
  if (hbarTransfers && typeof hbarTransfers.keys === 'function') {
    const transfers = [...hbarTransfers.keys()].map(account => {
      const amount = hbarTransfers.get(account);
      return {
        account: account.toString(),
        amount: amount.toString(),
        sortKey: Number(amount.toTinybars().toString()),
      };
    });
    if (transfers.length) {
      summary.hbarTransfers = sortTransfers(transfers);
    }
  }
  return summary;
};

const describeQueryBytes = ({Query}, bytes) => {
  const query = Query.fromBytes(bytes);
  const summary = {type: query.constructor.name};
  const accountId = query.accountId?.toString();
  if (accountId) {
    summary.accountId = accountId;
  }
  return summary;
};

const DESCRIBERS = {
  hedera_signAndExecuteTransaction: (sdk, params) =>
    describeTransactionBytes(sdk, fromBase64(params.transactionList)),
  hedera_executeTransaction: (sdk, params) =>
    describeTransactionBytes(sdk, fromBase64(params.transactionList)),
  hedera_signAndExecuteQuery: (sdk, params) =>
    describeQueryBytes(sdk, fromBase64(params.query)),
};

export const describeHederaRequest = (method, params) => {
  const signer = signerOf(params);
  const withSigner = summary => (signer ? {signer, ...summary} : summary);
  const describe = DESCRIBERS[method];
  if (!describe) {
    return withSigner({raw: params});
  }
  try {
    const {Transaction, Query} = require('@hiero-ledger/sdk');
    return withSigner(describe({Transaction, Query}, params));
  } catch (e) {
    return withSigner({raw: params});
  }
};

const LEVEL_RANK = {none: 0, warn: 1, danger: 2};

// The most a query may cost the account that runs it; HederaChain sets it on
// every query it runs (hedera_signAndExecuteQuery).
export const HEDERA_MAX_QUERY_PAYMENT_HBAR = 1;
// Queries in plain words, matched with instanceof like the transactions.
const QUERY_NAMES = [
  ['AccountBalanceQuery', 'Account balance'],
  ['AccountInfoQuery', 'Account information'],
  ['AccountRecordsQuery', 'Account records'],
  ['ContractCallQuery', 'Contract call (read only)'],
  ['ContractInfoQuery', 'Contract information'],
  ['ContractByteCodeQuery', 'Contract code'],
  ['FileContentsQuery', 'File contents'],
  ['FileInfoQuery', 'File information'],
  ['TokenInfoQuery', 'Token information'],
  ['TokenNftInfoQuery', 'NFT information'],
  ['TopicInfoQuery', 'Topic information'],
  ['ScheduleInfoQuery', 'Schedule information'],
  ['TransactionReceiptQuery', 'Transaction receipt'],
  ['TransactionRecordQuery', 'Transaction record'],
  ['NetworkVersionInfoQuery', 'Network version'],
];
// What a query reads, by the getter that names it.
const QUERY_TARGETS = [
  ['accountId', 'Account'],
  ['contractId', 'Contract'],
  ['tokenId', 'Token'],
  ['nftId', 'NFT'],
  ['topicId', 'Topic'],
  ['fileId', 'File'],
  ['scheduleId', 'Schedule'],
  ['transactionId', 'Transaction'],
];

// A query only reads, but the signing account pays for it.
const reviewQuery = (sdk, query, result, raise) => {
  const name = QUERY_NAMES.find(
    ([type]) => sdk[type] && query instanceof sdk[type],
  );
  result.rows.push({label: 'Query', value: name ? name[1] : 'Other query'});
  QUERY_TARGETS.forEach(([getter, label]) => {
    if (query[getter] != null) {
      result.rows.push({label, value: String(query[getter])});
    }
  });
  result.rows.push({
    label: 'Query fee',
    value: `Paid by you, up to ${HEDERA_MAX_QUERY_PAYMENT_HBAR} HBAR`,
  });
  raise(
    'warn',
    `This asks the Hedera network for information. Your account pays the query fee, up to ${HEDERA_MAX_QUERY_PAYMENT_HBAR} HBAR.`,
  );
};

// The transaction a decoded ScheduleCreate carries. The SDK keeps it only in
// this field (set by ScheduleCreateTransaction._fromProtobuf); there is no
// public getter.
const scheduledTransactionOf = transaction =>
  transaction?._scheduledTransaction || null;

const toHex = bytes =>
  // eslint-disable-next-line no-undef
  `0x${Buffer.from(bytes ?? []).toString('hex')}`;

// What the bytes that get signed hold (of a ScheduleCreate: what it
// schedules), or null when nothing was decoded from bytes. The SDK does not
// read every field.
const rawBodyOf = transaction => {
  const bodyBytes = transaction?._signedTransactions?.list?.[0]?.bodyBytes;
  if (!bodyBytes?.length) {
    return null;
  }
  const {proto} = require('@hiero-ledger/proto');
  const body = proto.TransactionBody.decode(bodyBytes);
  return body.scheduleCreate?.scheduledTransactionBody ?? body;
};

// The account change as it stands in the bytes that get signed, or null. Some
// of it (hooks, a delegation address) is only visible here. An empty object
// when nothing was decoded from bytes.
const rawAccountUpdateOf = transaction => {
  const body = rawBodyOf(transaction);
  return body ? body.cryptoUpdateAccount || null : {};
};

// On a decoded Transaction, as HederaChain signs it. Classes are matched with
// instanceof: release builds may minify constructor names. A ScheduleCreate is
// checked through the transaction it schedules, because the signatures on the
// ScheduleCreate also count for the scheduled transaction.
export const getHederaTakeoverReason = transaction => {
  const {
    AccountUpdateTransaction,
    ScheduleCreateTransaction,
  } = require('@hiero-ledger/sdk');
  const target =
    transaction instanceof ScheduleCreateTransaction
      ? scheduledTransactionOf(transaction)
      : transaction;
  if (!(target instanceof AccountUpdateTransaction)) {
    return null;
  }
  if (target.key != null) {
    return 'This request changes the key that controls a Hedera account.';
  }
  const raw = rawAccountUpdateOf(transaction);
  return raw?.hookCreationDetails?.length ||
    /[1-9a-f]/.test(toHex(raw?.delegationAddress).slice(2))
    ? 'This request lets a smart contract act for a Hedera account.'
    : null;
};

// What an AccountUpdate can change besides the key: its field in the signed
// bytes, the row's label and the SDK's reading of it.
const ACCOUNT_UPDATE_FIELDS = [
  ['stakedAccountId', 'Staked to account', tx => tx.stakedAccountId],
  ['stakedNodeId', 'Staked to node', tx => tx.stakedNodeId],
  ['declineReward', 'Refuse staking rewards', tx => tx.declineStakingRewards],
  [
    'receiverSigRequiredWrapper',
    'Your signature needed to receive',
    tx => tx.receiverSignatureRequired,
  ],
  [
    'maxAutomaticTokenAssociations',
    'Tokens added without asking (max)',
    tx => tx.maxAutomaticTokenAssociations,
  ],
  ['memo', 'Account memo', tx => tx.accountMemo],
  ['autoRenewPeriod', 'Renewal period (seconds)', tx => tx.autoRenewPeriod],
  ['expirationTime', 'Account expires', tx => tx.expirationTime],
  ['proxyAccountID', 'Proxy account', tx => tx.proxyAccountId],
];

const reviewAccountUpdate = (tx, raw, result, raise) => {
  result.rows.push({label: 'Account', value: String(tx.accountId)});
  const shown = ['accountIDToUpdate'];
  ACCOUNT_UPDATE_FIELDS.forEach(([field, label, read]) => {
    const value = read(tx);
    if (value !== null && value !== undefined) {
      shown.push(field);
      const text =
        typeof value.toDate === 'function'
          ? value.toDate().toISOString()
          : value._seconds ?? value.seconds ?? value;
      result.rows.push({label, value: String(text) || '(empty)'});
    }
  });
  // Anything else in the signed bytes.
  const others = Object.keys(raw || {}).filter(
    field =>
      !shown.includes(field) && raw[field] != null && raw[field].length !== 0,
  );
  raise('warn', 'This changes the settings of your Hedera account.');
  if (tx.stakedAccountId != null || tx.stakedNodeId != null) {
    raise('warn', 'It changes who your HBAR is staked to.');
  }
  if (others.length) {
    result.rows.push({label: 'Also changes', value: others.join(', ')});
    raise('danger', 'It also changes settings the wallet cannot explain.');
  }
};

const MESSAGE_LIMIT = 500;
const clip = text =>
  text.length > MESSAGE_LIMIT
    ? `${text.slice(0, MESSAGE_LIMIT)}… (${text.length} characters)`
    : text;

const ENTITY_FIELDS = [
  'accountNum',
  'contractNum',
  'tokenNum',
  'topicNum',
  'fileNum',
  'scheduleNum',
];
// A field of the signed bytes as text: ids as 0.0.N, bytes as hex.
const describeField = value => {
  if (value === null || value === undefined) {
    return '';
  }
  if (value instanceof Uint8Array) {
    return value.length ? toHex(value) : '(empty)';
  }
  if (Array.isArray(value)) {
    return value.map(describeField).join(', ');
  }
  // A number of the protobuf library (low, high) writes itself as text.
  if (typeof value !== 'object' || 'low' in value) {
    return String(value);
  }
  // The number beside the address of a contract is 0.
  const entity =
    !value.evmAddress?.length &&
    ENTITY_FIELDS.find(field => value[field] != null);
  if (entity) {
    return [value.shardNum ?? 0, value.realmNum ?? 0, value[entity]].join('.');
  }
  const fields = Object.keys(value);
  // A wrapped optional value.
  if (fields.length === 1 && fields[0] === 'value') {
    return describeField(value.value);
  }
  return `(${fields
    .map(field => `${field}: ${describeField(value[field])}`)
    .join(', ')})`;
};

// `transferAccountID` as "Transfer account ID".
const toWords = field =>
  field
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .replace(/ ([A-Z])(?=[a-z])/g, (_, letter) => ` ${letter.toLowerCase()}`)
    .replace(/^./, letter => letter.toUpperCase());

// Fields that hold an amount of HBAR in its smallest unit.
const HBAR_FIELDS = ['initialBalance', 'maxGasAllowance'];

// Everything a transaction of a type without a review of its own says.
const reviewOtherType = (sdk, tx, body, result, raise) => {
  const kind = tx._getTransactionDataCase?.() ?? null;
  const data = body?.[kind] ?? (kind ? tx._makeTransactionData() : null) ?? {};
  Object.keys(data).forEach(field => {
    const text = describeField(data[field]);
    const value =
      text && HBAR_FIELDS.includes(field)
        ? String(sdk.Hbar.fromTinybars(text))
        : text;
    if (value) {
      result.rows.push({label: toWords(field), value: clip(value)});
    }
  });
  raise(
    'danger',
    `This Hedera transaction type${
      kind ? ` (${kind})` : ''
    } is not checked by the wallet.`,
  );
};

// The function of a contract call with its values, as far as the wallet knows
// it, and the data itself.
const reviewContractCall = (tx, body, result) => {
  const data = toHex(tx.functionParameters);
  const decoded = decodeEvmCalldata(data);
  // The SDK drops a contract that is named by its EVM address.
  const {evmAddress} = body?.contractCall?.contractID ?? {};
  result.rows.push({
    label: 'Contract',
    value: evmAddress?.length ? toHex(evmAddress) : String(tx.contractId),
  });
  if (tx.payableAmount) {
    result.rows.push({label: 'Also sends', value: String(tx.payableAmount)});
  }
  if (decoded.kind === 'empty') {
    result.rows.push({label: 'Function', value: 'None'});
  } else {
    result.rows.push(
      {
        label: 'Function',
        value: decoded.method ?? decoded.selector ?? 'Could not be read',
      },
      ...Object.entries(decoded.args ?? {}).map(([name, value]) => ({
        label: name,
        value: clip(typeof value === 'string' ? value : JSON.stringify(value)),
      })),
      {label: 'Function data', value: clip(data)},
    );
  }
  result.rows.push({label: 'Gas limit', value: String(tx.gas ?? 'Not set')});
};

// A topic message: text as text, anything else as hex.
const describeTopicMessage = message => {
  // eslint-disable-next-line no-undef
  const bytes = Buffer.from(message ?? []);
  const text = bytes.toString('utf8');
  const isText =
    // eslint-disable-next-line no-undef
    Buffer.from(text, 'utf8').equals(bytes) &&
    !/[^\P{Cc}\n\t]|\p{Cf}/u.test(text);
  return clip(isText ? text : toHex(bytes));
};

// How many transactions one approval sends: the SDK splits a long message (or
// file content), and signs and sends every part. A final (frozen) transaction
// holds its parts already, any other is split when it is signed.
export const partsOf = tx =>
  Math.max(
    tx._transactionIds?.list?.length || 1,
    typeof tx.getRequiredChunks === 'function' ? tx.getRequiredChunks() : 1,
  );
/**
 * The parts of one transaction are paid by one account. The SDK compares the
 * parts in every other field; the payer is read from the first one only.
 */
export const getHederaMixedPayersReason = tx =>
  new Set((tx._transactionIds?.list || []).map(id => String(id?.accountId)))
    .size > 1
    ? 'The parts of this request are paid by different accounts.'
    : null;

// Whether a message has two members of one choice, for example an account with
// a number and an address: it is not clear then which one counts. A number of 0
// beside an address is how the SDK writes a contract id.
const hasTwoOfOneChoice = (proto, value) => {
  if (Array.isArray(value)) {
    return value.some(item => hasTwoOfOneChoice(proto, item));
  }
  if (!value || typeof value !== 'object' || value instanceof Uint8Array) {
    return false;
  }
  // The proto library has a getter for each choice: the name of the member
  // that was set last.
  const type = Object.getPrototypeOf(value);
  const choices = Object.entries(Object.getOwnPropertyDescriptors(type));
  const isDoubled = choices.some(([choice, {get}]) => {
    if (!get || !value[choice]) {
      return false;
    }
    const rest = Object.assign(Object.create(type), value);
    delete rest[value[choice]];
    return rest[choice] && String(rest[rest[choice]]) !== '0';
  });
  return (
    isDoubled ||
    // An account named by its key: the key stands in the alias as bytes.
    (value instanceof proto.AccountID &&
      value.alias?.length > 0 &&
      value.alias.length !== 20 &&
      !isReadOneWay(proto, proto.Key, value.alias)) ||
    Object.values(value).some(item => hasTwoOfOneChoice(proto, item))
  );
};
// Written again, a message gives the same bytes only when it has no field
// twice and none that is unknown.
const isReadOneWay = (proto, type, bytes) => {
  const message = type.decode(bytes);
  return (
    toHex(type.encode(message).finish()) === toHex(bytes) &&
    !hasTwoOfOneChoice(proto, message)
  );
};
/**
 * The screen reads the bytes that get signed, so these must say one thing only.
 */
export const getHederaUnclearReason = tx => {
  const {proto} = require('@hiero-ledger/proto');
  // A transaction that is not final yet has its body in the first list.
  return [...tx._transactions.list, ...tx._signedTransactions.list].some(
    ({bodyBytes}) =>
      bodyBytes?.length &&
      !isReadOneWay(proto, proto.TransactionBody, bodyBytes),
  )
    ? 'This request can be read in two ways, or has parts the wallet does not know.'
    : null;
};

// Of a final transaction the SDK gives the text of the first part only.
const isFirstPartOnly = (tx, parts) => parts > 1 && tx.isFrozen();

// An amount that counts for each part, as what it can add up to.
const perPart = (amount, parts, describe) =>
  parts > 1
    ? `${describe(BigInt(String(amount)) * BigInt(parts))} (${describe(
        amount,
        true,
      )} for each part)`
    : describe(amount);

const describeHbar = sdk => tinybars =>
  String(sdk.Hbar.fromTinybars(String(tinybars)));

// The network fee limit of each part of a final transaction, as it stands in
// the bytes that get signed (the highest of a part's copies for different
// nodes), or null when the parts are not in the bytes yet.
const partFeesOf = (tx, parts) => {
  const list = tx?._signedTransactions?.list || [];
  if (parts < 2 || !list.length) {
    return null;
  }
  const {proto} = require('@hiero-ledger/proto');
  const byPart = new Map();
  list.forEach(({bodyBytes}) => {
    const body = proto.TransactionBody.decode(bodyBytes);
    const id = toHex(
      proto.TransactionID.encode(body.transactionID || {}).finish(),
    );
    const fee = BigInt(String(body.transactionFee ?? 0));
    if (!byPart.has(id) || fee > byPart.get(id)) {
      byPart.set(id, fee);
    }
  });
  return byPart.size === parts ? [...byPart.values()] : null;
};

// The network fee limit of all parts together.
const describeNetworkFee = (sdk, tx, parts) => {
  const describe = describeHbar(sdk);
  const fees = partFeesOf(tx, parts);
  if (!fees || fees.every(fee => fee === fees[0])) {
    return perPart(
      fees?.[0] ?? tx.maxTransactionFee.toTinybars(),
      parts,
      describe,
    );
  }
  const total = fees.reduce((sum, fee) => sum + fee, 0n);
  const highest = fees.reduce((max, fee) => (fee > max ? fee : max), 0n);
  return `${describe(total)} (up to ${describe(highest)} for one part)`;
};

const reviewTopicMessage = (sdk, tx, result, raise, {parts, payer}) => {
  result.rows.push(
    {label: 'Topic', value: String(tx.topicId)},
    {
      label: isFirstPartOnly(tx, parts)
        ? `Message (part 1 of ${parts})`
        : 'Message',
      value: describeTopicMessage(tx.message) || '(empty)',
    },
  );
  // A topic can charge for each message. The protocol: with no limit set, the
  // sender accepts any fee. A limit counts only for the account it names.
  const limits = (tx.getCustomFeeLimits() || [])
    .filter(limit => String(limit.getAccountId()) === payer)
    .flatMap(limit => limit.getFees() || []);
  if (!limits.length) {
    result.rows.push({label: 'Topic fee limit', value: 'None'});
    raise(
      'danger',
      'The topic can charge you a fee for this message, and this request sets no limit for it. The fee can be your whole balance.',
    );
    return;
  }
  limits.forEach(fee =>
    result.rows.push({
      label: 'Topic fee limit',
      value: fee.denominatingTokenId
        ? perPart(fee.amount, parts, (amount, isShort) =>
            isShort ? amount : `${amount} of token ${fee.denominatingTokenId}`,
          )
        : perPart(fee.hbarAmount.toTinybars(), parts, describeHbar(sdk)),
    }),
  );
  raise(
    'warn',
    'The topic can charge you a fee for this message, up to the limit shown.',
  );
};

const movedTokensOf = tx => [
  ...[...tx.tokenTransfers].map(([tokenId]) => String(tokenId)),
  ...[...tx.nftTransfers].map(([tokenId]) => String(tokenId)),
];

// Hedera allows 10 token lists in one transfer.
const MAX_MOVED_TOKENS = 20;

/**
 * The ids of the tokens and NFTs a request moves, for looking up the fees
 * they charge. Also inside a scheduled transaction. Never throws.
 */
export const getHederaMovedTokens = params => {
  try {
    const sdk = require('@hiero-ledger/sdk');
    const tx = sdk.Transaction.fromBytes(fromBase64(params.transactionList));
    const moved =
      tx instanceof sdk.ScheduleCreateTransaction
        ? scheduledTransactionOf(tx)
        : tx;
    return moved instanceof sdk.TransferTransaction ||
      moved instanceof sdk.TokenAirdropTransaction
      ? [...new Set(movedTokensOf(moved))].slice(0, MAX_MOVED_TOKENS)
      : [];
  } catch (e) {
    return [];
  }
};

const describeFeeAmount = (sdk, fee) =>
  fee.denominating_token_id
    ? `${fee.amount} of token ${fee.denominating_token_id}`
    : String(sdk.Hbar.fromTinybars(fee.amount));
const describeShare = ({numerator, denominator} = {}) =>
  `${Number(((100 * numerator) / denominator).toFixed(4))}%`;

// The issuer of a token can charge a fee on each transfer. It is kept with the
// token, not in the transaction, and no limit can be set for it, so it comes
// from a lookup (`tokenFees`, service/walletConnectDecode).
const reviewTokenFees = (sdk, tokenIds, tokenFees, {result, raise}) => {
  tokenIds.forEach(tokenId => {
    const label = `Token ${tokenId} fee`;
    const fees = tokenFees?.[tokenId];
    if (!fees) {
      result.rows.push({label, value: 'Not checked'});
      raise(
        'danger',
        'A Hedera token can charge its own fee on a transfer, up to your whole balance. The wallet could not check the fee of this token.',
      );
      return;
    }
    (fees.fixed_fees || []).forEach(fee => {
      result.rows.push({
        label,
        value: `${describeFeeAmount(sdk, fee)} to ${
          fee.collector_account_id
        }, paid by the sender`,
      });
      raise(
        'danger',
        'This token charges its sender a fee of its own, on top of what is sent.',
      );
    });
    (fees.fractional_fees || []).forEach(fee => {
      const limits = [
        fee.minimum ? `at least ${fee.minimum}` : null,
        fee.maximum ? `at most ${fee.maximum}` : null,
      ].filter(Boolean);
      result.rows.push({
        label,
        value: `${describeShare(fee.amount)} of the amount${
          limits.length ? ` (${limits.join(', ')})` : ''
        } to ${fee.collector_account_id}, ${
          fee.net_of_transfers ? 'paid by the sender' : 'taken from it'
        }`,
      });
      raise('warn', 'This token charges a part of each transfer as a fee.');
    });
    (fees.royalty_fees || []).forEach(fee => {
      result.rows.push({
        label,
        value: `${describeShare(fee.amount)} of the price to ${
          fee.collector_account_id
        }${
          fee.fallback_fee
            ? `, or ${describeFeeAmount(
                sdk,
                fee.fallback_fee,
              )} from the receiver when nothing is paid`
            : ''
        }`,
      });
      raise(
        fee.fallback_fee ? 'danger' : 'warn',
        'This NFT charges a fee of its own when it changes hands.',
      );
    });
  });
};

// Types reviewed without a warning beyond their rows (AccountUpdate gets here
// only without a new key).
const KNOWN_TRANSACTION_TYPES = [
  'TransferTransaction',
  'TokenAirdropTransaction',
  'TokenAssociateTransaction',
  'TokenDissociateTransaction',
  'TopicMessageSubmitTransaction',
  'AccountUpdateTransaction',
];

const reviewTransaction = (
  sdk,
  tx,
  result,
  raise,
  {raw, body, tokenFees, parts, payer},
) => {
  const takeover = getHederaTakeoverReason(tx);
  if (takeover) {
    result.blocked = true;
    raise('danger', `${takeover} It cannot be signed.`);
    return;
  }
  if (tx instanceof sdk.AccountAllowanceApproveTransaction) {
    tx.hbarApprovals.forEach(a =>
      result.rows.push({
        label: 'HBAR allowance',
        value: `${a.spenderAccountId}: ${a.amount}`,
      }),
    );
    tx.tokenApprovals.forEach(a =>
      result.rows.push({
        label: `Token ${a.tokenId} allowance`,
        value: `${a.spenderAccountId}: ${a.amount}`,
      }),
    );
    tx.tokenNftApprovals.forEach(a =>
      result.rows.push({
        label: `NFT ${a.tokenId} allowance`,
        value: `${a.spenderAccountId}: ${
          a.allSerials ? 'all serials' : (a.serialNumbers || []).join(', ')
        }`,
      }),
    );
    raise(
      'danger',
      'This lets another account spend your HBAR, tokens or NFTs without asking again.',
    );
  } else if (tx instanceof sdk.AccountDeleteTransaction) {
    result.rows.push({label: 'Account', value: String(tx.accountId)});
    raise(
      'danger',
      `This deletes the account and sends its balance to ${tx.transferAccountId}.`,
    );
  } else if (tx instanceof sdk.ContractExecuteTransaction) {
    reviewContractCall(tx, body, result);
    raise(
      'danger',
      'This calls a smart contract the wallet cannot check. Only continue if you trust this site.',
    );
  } else if (tx instanceof sdk.ScheduleCreateTransaction) {
    const scheduled = scheduledTransactionOf(tx);
    if (scheduled && !(scheduled instanceof sdk.ScheduleCreateTransaction)) {
      reviewTransaction(sdk, scheduled, result, raise, {
        raw,
        body,
        tokenFees,
        parts: 1,
        // Pays when it runs: the account named for it, or else the creator.
        payer: tx.payerAccountId ? String(tx.payerAccountId) : payer,
      });
      if (scheduled.transactionMemo) {
        result.rows.push({
          label: 'Memo of the scheduled transaction',
          value: clip(scheduled.transactionMemo),
        });
      }
    }
    raise(
      'danger',
      'This schedules a transaction to run later, and your signature also approves it. Only continue if you trust this site.',
    );
  } else if (tx instanceof sdk.ScheduleSignTransaction) {
    result.rows.push({label: 'Schedule', value: String(tx.scheduleId)});
    raise(
      'danger',
      'This adds your signature to a scheduled transaction the wallet cannot show. Only continue if you trust this site.',
    );
  } else if (!KNOWN_TRANSACTION_TYPES.some(name => tx instanceof sdk[name])) {
    reviewOtherType(sdk, tx, body, result, raise);
  } else if (
    tx instanceof sdk.TransferTransaction ||
    tx instanceof sdk.TokenAirdropTransaction
  ) {
    if (tx instanceof sdk.TokenAirdropTransaction) {
      raise(
        'warn',
        'This is an airdrop: you also pay for adding the token to the account of a receiver who does not have it yet.',
      );
    } else if (tx.hbarTransfers.size) {
      result.rows.push({
        label: 'HBAR',
        value: [...tx.hbarTransfers]
          .map(([account, amount]) => ({account, amount}))
          .sort((a, b) => a.amount.toTinybars().compare(b.amount.toTinybars()))
          .map(({account, amount}) => `${account}: ${amount}`)
          .join(', '),
      });
    }
    for (const [tokenId, transfers] of tx.tokenTransfers) {
      result.rows.push({
        label: `Token ${tokenId}`,
        value: [...transfers]
          .map(([account, amount]) => ({account, amount}))
          .sort((a, b) => Number(a.amount) - Number(b.amount))
          .map(({account, amount}) => `${account}: ${amount}`)
          .join(', '),
      });
    }
    for (const [tokenId, transfers] of tx.nftTransfers) {
      result.rows.push({
        label: `NFT ${tokenId}`,
        value: transfers
          .map(t => `#${t.serial} ${t.sender} → ${t.recipient}`)
          .join(', '),
      });
    }
    reviewTokenFees(sdk, movedTokensOf(tx), tokenFees, {result, raise});
  } else if (tx instanceof sdk.TopicMessageSubmitTransaction) {
    reviewTopicMessage(sdk, tx, result, raise, {parts, payer});
  } else if (tx instanceof sdk.AccountUpdateTransaction) {
    reviewAccountUpdate(tx, raw, result, raise);
  } else {
    // Token associate / dissociate.
    result.rows.push(
      {label: 'Account', value: String(tx.accountId)},
      {
        label:
          tx instanceof sdk.TokenAssociateTransaction
            ? 'Adds tokens to the account'
            : 'Removes tokens from the account',
        value: (tx.tokenIds || []).join(', '),
      },
    );
  }
};

// Risk review for the requests this wallet signs (hedera_signAndExecute-
// Transaction, hedera_signAndExecuteQuery); null for the others. Never throws.
// `decoded`: {tokenFees} from service/walletConnectDecode; a token without its
// fees there needs the tick.
export const reviewHederaRequest = (method, params, decoded) => {
  if (
    method !== 'hedera_signAndExecuteTransaction' &&
    method !== 'hedera_signAndExecuteQuery'
  ) {
    return null;
  }
  const result = {level: 'none', reasons: [], rows: [], blocked: false};
  const raise = (level, reason) => {
    if (LEVEL_RANK[level] > LEVEL_RANK[result.level]) {
      result.level = level;
    }
    if (reason && !result.reasons.includes(reason)) {
      result.reasons.push(reason);
    }
  };
  if (method === 'hedera_signAndExecuteQuery') {
    try {
      const sdk = require('@hiero-ledger/sdk');
      const query = sdk.Query.fromBytes(fromBase64(params.query));
      reviewQuery(sdk, query, result, raise);
    } catch (e) {
      raise('danger', 'This Hedera query could not be read.');
    }
    return result;
  }
  try {
    const sdk = require('@hiero-ledger/sdk');
    const tx = sdk.Transaction.fromBytes(fromBase64(params.transactionList));
    const refusal =
      getHederaMixedPayersReason(tx) || getHederaUnclearReason(tx);
    if (refusal) {
      result.blocked = true;
      raise('danger', refusal);
    }
    const parts = partsOf(tx);
    if (parts > 1) {
      result.rows.push({label: 'Sent in', value: `${parts} parts`});
      raise(
        'danger',
        `This is sent as ${parts} transactions with one approval, each with its own fees.${
          isFirstPartOnly(tx, parts) ? ' Only the first part is shown.' : ''
        }`,
      );
    }
    reviewTransaction(sdk, tx, result, raise, {
      raw: rawAccountUpdateOf(tx),
      body: rawBodyOf(tx),
      tokenFees: decoded?.tokenFees,
      parts,
      // Without an id of its own the signer becomes the payer.
      payer: String(tx.transactionId?.accountId ?? signerOf(params)),
    });
    if (tx.transactionMemo) {
      result.rows.push({label: 'Memo', value: clip(tx.transactionMemo)});
    }
    if (tx.maxTransactionFee) {
      result.rows.push({
        label: 'Network fee (max)',
        value: describeNetworkFee(sdk, tx, parts),
      });
    }
  } catch (e) {
    raise('danger', 'This Hedera transaction could not be read.');
  }
  return result;
};
