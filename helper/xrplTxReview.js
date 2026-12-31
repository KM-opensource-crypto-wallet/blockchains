/*
 * Review of an XRPL WalletConnect transaction (pure, never throws). Refused:
 * SetRegularKey that sets a key, SignerListSet that adds signers and
 * DelegateSet that gives rights, all of which let others sign or act for the
 * account; AccountSet that switches off the account's own key; a Batch with
 * one of these inside; a transaction that names another account as its
 * sender; and one that names a network (NetworkID). AccountDelete (sends the
 * whole balance away), NFT offers (the price is not checked) and any type
 * outside KNOWN_TYPES are danger. Payments, DEX offers and trust lines are
 * summarised (a trust line that allows rippling, freezes or changes its rate
 * is a warning); AMM deposits, burning an NFT, changing account settings,
 * tickets (each locks a reserve) and a DepositPreauth that lets others pay
 * this account are summarised with a warning. Whatever a summary leaves out
 * gets a row of its own (FIELD_LABELS, FLAGS), and fields the ledger format
 * does not have are named as not signed: the signer leaves them out.
 */
import BigNumber from 'bignumber.js';
import {DEFAULT_DEFINITIONS, decode, encode} from 'ripple-binary-codec';
import {deriveAddress} from 'ripple-keypairs';
import {memoRow} from 'dok-wallet-blockchain-networks/helper/memoRow';

const LEVEL_RANK = {none: 0, warn: 1, danger: 2};

// Types reviewed without a warning (beyond the rows and checks below).
const KNOWN_TYPES = [
  'Payment',
  'TrustSet',
  'OfferCreate',
  'OfferCancel',
  'AccountSet',
  'SetRegularKey',
  'SignerListSet',
  'AccountDelete',
  'CheckCash',
  'CheckCancel',
  'EscrowFinish',
  'EscrowCancel',
  'NFTokenMint',
  'NFTokenBurn',
  'NFTokenCancelOffer',
  'AMMDeposit',
  'AMMWithdraw',
  'TicketCreate',
  'DepositPreauth',
];
const TF_SELL_NFTOKEN = 1;
const TF_PARTIAL_PAYMENT = 0x00020000;
const TF_IMMEDIATE_OR_CANCEL = 0x00020000;
const TF_FILL_OR_KILL = 0x00040000;

const ASF_DISABLE_MASTER = 4;
// AccountSet switches (SetFlag / ClearFlag) in plain words.
const ACCOUNT_FLAG_NAMES = Object.freeze({
  1: 'A destination tag is needed for every payment to you',
  2: 'Your approval is needed for every trust line to you',
  3: 'Asks others not to send you XRP',
  4: "The account's main key cannot sign",
  5: 'Keeps the ID of your last transaction',
  6: 'You can never freeze trust lines again (permanent)',
  7: 'Freezes every token you issued',
  8: 'Tokens can move through your trust lines',
  9: 'Only payments you approved can reach you',
  10: 'Another account can create NFTs in your name',
  12: 'Blocks NFT offers to you',
  13: 'Blocks checks to you',
  14: 'Blocks payment channels to you',
  15: 'Blocks new trust lines to you',
  16: 'You can take back tokens you issued (permanent)',
  17: 'Tokens you issued can be locked in escrow',
});

// The fields without a row in the summary of their type.
const FIELD_LABELS = Object.freeze({
  Amount: 'Amount',
  Amount2: 'Second amount',
  Authorize: 'Accepts payments from',
  Balance: 'Paid out in total',
  BidMax: 'Bids up to',
  BidMin: 'Bids at least',
  CancelAfter: 'Can be cancelled from',
  Channel: 'Payment channel',
  CheckID: 'Check',
  Condition: 'Unlock condition',
  DeliverMin: 'At least',
  Destination: 'Only to',
  DestinationTag: 'Destination tag',
  Domain: 'Domain (hex)',
  EPrice: 'Price limit',
  Expiration: 'Valid until',
  FinishAfter: 'Can be paid out from',
  InvoiceID: 'Invoice ID',
  Issuer: 'Issued by',
  LPTokenIn: 'Gives back pool tokens',
  LPTokenOut: 'Gets pool tokens',
  NFTokenBrokerFee: 'Fee of the broker',
  NFTokenBuyOffer: 'Buy offer',
  NFTokenID: 'NFT',
  NFTokenMinter: 'May create NFTs in your name',
  NFTokenOffers: 'NFT offers',
  NFTokenSellOffer: 'Sell offer',
  NFTokenTaxon: 'Collection number',
  OfferSequence: 'Number',
  Owner: 'Created by',
  Paths: 'Route',
  PublicKey: 'Key of the payment channel',
  SendMax: 'Up to',
  SettleDelay: 'Seconds until it closes',
  SourceTag: 'Source tag',
  TicketCount: 'Transaction numbers set aside',
  TicketSequence: 'Uses ticket',
  TransferFee: 'Resale fee (1 = 0.001%)',
  TransferRate: 'Transfer fee rate (1000000000 = none)',
  URI: 'Link (hex)',
  Unauthorize: 'No longer accepts payments from',
});
const AMOUNT_FIELDS =
  /^(Amount2?|Balance|Bid(Max|Min)|DeliverMin|EPrice|LPToken(In|Out)|NFTokenBrokerFee|SendMax)$/;
const TIME_FIELDS = ['CancelAfter', 'Expiration', 'FinishAfter'];

// The settings of each type ("Flags"): number, name in xrpl.js, plain words.
const FLAGS = Object.freeze({
  Payment: [
    [0x00010000, 'tfNoRippleDirect', 'Uses only the given route'],
    [TF_PARTIAL_PAYMENT, 'tfPartialPayment', 'Less than the amount may arrive'],
    [0x00040000, 'tfLimitQuality', 'Only at the given rate or a better one'],
  ],
  OfferCreate: [
    [0x00010000, 'tfPassive', 'Does not take offers at exactly this price'],
    [
      TF_IMMEDIATE_OR_CANCEL,
      'tfImmediateOrCancel',
      'Trades what it can at once, the rest is cancelled',
    ],
    [TF_FILL_OR_KILL, 'tfFillOrKill', 'Trades everything at once or nothing'],
    [
      0x00080000,
      'tfSell',
      'Gives the whole first amount, also when that brings more',
    ],
    [0x00100000, 'tfHybrid', 'Also offered on the open market'],
  ],
  TrustSet: [
    [
      0x00010000,
      'tfSetfAuth',
      'Authorizes the other account to hold your token',
    ],
    [0x00020000, 'tfSetNoRipple', 'Blocks rippling through this trust line'],
    [0x00040000, 'tfClearNoRipple', 'Allows rippling through this trust line'],
    [0x00100000, 'tfSetFreeze', 'Freezes this trust line'],
    [0x00200000, 'tfClearFreeze', 'Ends the freeze of this trust line'],
    [0x00400000, 'tfSetDeepFreeze', 'Deep-freezes this trust line'],
    [
      0x00800000,
      'tfClearDeepFreeze',
      'Ends the deep freeze of this trust line',
    ],
  ],
  AccountSet: [
    [0x00010000, 'tfRequireDestTag', 'Turns on: payments to you need a tag'],
    [0x00020000, 'tfOptionalDestTag', 'Turns off: payments to you need a tag'],
    [0x00040000, 'tfRequireAuth', 'Turns on: you approve every trust line'],
    [0x00080000, 'tfOptionalAuth', 'Turns off: you approve every trust line'],
    [0x00100000, 'tfDisallowXRP', 'Turns on: asks others not to send XRP'],
    [0x00200000, 'tfAllowXRP', 'Turns off: asks others not to send XRP'],
  ],
  NFTokenMint: [
    [0x1, 'tfBurnable', 'You can destroy the NFT, whoever holds it'],
    [0x2, 'tfOnlyXRP', 'Can be sold for XRP only'],
    [0x4, 'tfTrustLine', 'Sets up trust lines for resale fees'],
    [0x8, 'tfTransferable', 'Can be passed on'],
    [0x10, 'tfMutable', 'Its link can be changed later'],
  ],
  NFTokenCreateOffer: [[TF_SELL_NFTOKEN, 'tfSellNFToken', 'Sells the NFT']],
  AMMDeposit: [
    [0x00010000, 'tfLPToken', 'For a fixed number of pool tokens'],
    [0x00080000, 'tfSingleAsset', 'One currency'],
    [0x00100000, 'tfTwoAsset', 'Both currencies'],
    [
      0x00200000,
      'tfOneAssetLPToken',
      'One currency, for a fixed number of pool tokens',
    ],
    [0x00400000, 'tfLimitLPToken', 'One currency, up to a price'],
    [0x00800000, 'tfTwoAssetIfEmpty', 'Both currencies, into an empty pool'],
  ],
  AMMWithdraw: [
    [0x00010000, 'tfLPToken', 'For a fixed number of pool tokens'],
    [0x00020000, 'tfWithdrawAll', 'Takes out everything'],
    [
      0x00040000,
      'tfOneAssetWithdrawAll',
      'Takes out everything in one currency',
    ],
    [0x00080000, 'tfSingleAsset', 'One currency'],
    [0x00100000, 'tfTwoAsset', 'Both currencies'],
    [
      0x00200000,
      'tfOneAssetLPToken',
      'One currency, for a fixed number of pool tokens',
    ],
    [0x00400000, 'tfLimitLPToken', 'One currency, down to a price'],
  ],
  PaymentChannelClaim: [
    [0x00010000, 'tfRenew', 'Takes back the end date of the channel'],
    [0x00020000, 'tfClose', 'Asks to close the channel'],
  ],
  Batch: [
    [0x00010000, 'tfAllOrNothing', 'All of them or none'],
    [0x00020000, 'tfOnlyOne', 'Only the first one that works'],
    [0x00040000, 'tfUntilFailure', 'Until one of them fails'],
    [0x00080000, 'tfIndependent', 'Each one on its own'],
  ],
});
// How the signature is written, and the mark of a transaction inside a Batch.
const TF_FULLY_CANONICAL_SIG = 0x80000000;
const TF_INNER_BATCH = 0x40000000;
// Shown elsewhere on the screen, or set by the wallet when signing
// (NetworkID is never signed: see getXrplNetworkIdReason).
const COMMON_FIELDS = [
  'Account',
  'Fee',
  'LastLedgerSequence',
  'NetworkID',
  'Sequence',
  'SigningPubKey',
  'TransactionType',
  'TxnSignature',
];

// XRPL transaction type codes (ripple-binary-codec definitions). The ledger
// format accepts a type as its code as well as its name, and both encode to
// the same bytes, so a code is turned into its name before anything is checked.
export const XRPL_TRANSACTION_TYPE_NAMES = Object.freeze({
  0: 'Payment',
  1: 'EscrowCreate',
  2: 'EscrowFinish',
  3: 'AccountSet',
  4: 'EscrowCancel',
  5: 'SetRegularKey',
  6: 'NickNameSet',
  7: 'OfferCreate',
  8: 'OfferCancel',
  9: 'Contract',
  10: 'TicketCreate',
  11: 'TicketCancel',
  12: 'SignerListSet',
  13: 'PaymentChannelCreate',
  14: 'PaymentChannelFund',
  15: 'PaymentChannelClaim',
  16: 'CheckCreate',
  17: 'CheckCash',
  18: 'CheckCancel',
  19: 'DepositPreauth',
  20: 'TrustSet',
  21: 'AccountDelete',
  22: 'SetHook',
  25: 'NFTokenMint',
  26: 'NFTokenBurn',
  27: 'NFTokenCreateOffer',
  28: 'NFTokenCancelOffer',
  29: 'NFTokenAcceptOffer',
  30: 'Clawback',
  31: 'AMMClawback',
  35: 'AMMCreate',
  36: 'AMMDeposit',
  37: 'AMMWithdraw',
  38: 'AMMVote',
  39: 'AMMBid',
  40: 'AMMDelete',
  41: 'XChainCreateClaimID',
  42: 'XChainCommit',
  43: 'XChainClaim',
  44: 'XChainAccountCreateCommit',
  45: 'XChainAddClaimAttestation',
  46: 'XChainAddAccountCreateAttestation',
  47: 'XChainModifyBridge',
  48: 'XChainCreateBridge',
  49: 'DIDSet',
  50: 'DIDDelete',
  51: 'OracleSet',
  52: 'OracleDelete',
  53: 'LedgerStateFix',
  54: 'MPTokenIssuanceCreate',
  55: 'MPTokenIssuanceDestroy',
  56: 'MPTokenIssuanceSet',
  57: 'MPTokenAuthorize',
  58: 'CredentialCreate',
  59: 'CredentialAccept',
  60: 'CredentialDelete',
  61: 'NFTokenModify',
  62: 'PermissionedDomainSet',
  63: 'PermissionedDomainDelete',
  64: 'DelegateSet',
  65: 'VaultCreate',
  66: 'VaultSet',
  67: 'VaultDelete',
  68: 'VaultDeposit',
  69: 'VaultWithdraw',
  70: 'VaultClawback',
  71: 'Batch',
  74: 'LoanBrokerSet',
  75: 'LoanBrokerDelete',
  76: 'LoanBrokerCoverDeposit',
  77: 'LoanBrokerCoverWithdraw',
  78: 'LoanBrokerCoverClawback',
  80: 'LoanSet',
  81: 'LoanDelete',
  82: 'LoanManage',
  84: 'LoanPay',
  100: 'EnableAmendment',
  101: 'SetFee',
  102: 'UNLModify',
});

const hasOwn = (object, key) =>
  Object.prototype.hasOwnProperty.call(object, key);

// The type as its name: a name stays as given, a known code becomes its name,
// anything else is returned unchanged (and is then not a readable type).
const toXrplTypeName = type => {
  const isCode =
    (typeof type === 'number' && Number.isInteger(type)) ||
    (typeof type === 'string' && /^\d+$/.test(type));
  return isCode && hasOwn(XRPL_TRANSACTION_TYPE_NAMES, String(Number(type)))
    ? XRPL_TRANSACTION_TYPE_NAMES[String(Number(type))]
    : type;
};

// The signer (ripple-binary-codec) leaves out a field that the ledger format
// does not have, without a word.
const isLedgerField = name =>
  DEFAULT_DEFINITIONS.field[name]?.isSerialized === true;

const getUnknownFields = tx =>
  Object.keys(tx ?? {}).filter(
    name => tx[name] !== undefined && !hasOwn(DEFAULT_DEFINITIONS.field, name),
  );
/**
 * A transaction without the fields the signer does not know. The library that
 * sends it can know them, and the signature would not fit what it sends.
 */
export const withoutUnknownFields = tx =>
  Object.fromEntries(
    Object.entries(tx).filter(([name]) => !getUnknownFields(tx).includes(name)),
  );

const pickXrplTxJson = data => {
  if (!data) {
    return {};
  }
  if (Array.isArray(data)) {
    return pickXrplTxJson(data[0]);
  }
  if (data.tx_json) {
    return data.tx_json;
  }
  if (data.transaction) {
    return data.transaction;
  }
  return data;
};

const withTypeName = tx => {
  if (!tx || typeof tx !== 'object' || !hasOwn(tx, 'TransactionType')) {
    return tx;
  }
  const name = toXrplTypeName(tx.TransactionType);
  return name === tx.TransactionType ? tx : {...tx, TransactionType: name};
};

// An address that holds a tag as well (X…): the signer writes both, so both
// are read.
const withClassicReceiver = tx =>
  typeof tx?.Destination === 'string' && /^[XT]/.test(tx.Destination)
    ? {...tx, ...decode(encode({Destination: tx.Destination}))}
    : tx;

// A tx JSON as the wallet signs it, with its type as a name. DeliverMax is a
// newer name for the Amount of a payment, which the ledger format itself does
// not have.
const toSignedForm = json => {
  const tx = withClassicReceiver(withTypeName(json));
  if (
    tx?.TransactionType !== 'Payment' ||
    tx.DeliverMax === undefined ||
    (tx.Amount !== undefined &&
      JSON.stringify(tx.Amount) !== JSON.stringify(tx.DeliverMax))
  ) {
    return tx;
  }
  const {DeliverMax, ...rest} = tx;
  return {...rest, Amount: DeliverMax};
};

// The tx JSON of a request in the older form.
export const extractXrplTxJson = data => toSignedForm(pickXrplTxJson(data));

const isPlainObject = value =>
  !!value && typeof value === 'object' && !Array.isArray(value);

// A switch of a request in the standard form: on when it is missing, null when
// it is not a plain true / false or says two things.
const readSwitch = (data, name) => {
  const values = [data[name], data.options?.[name]].filter(
    value => value !== undefined,
  );
  const [first = true] = values;
  return typeof first === 'boolean' && values.every(value => value === first)
    ? first
    : null;
};

// `autofill: false`: the wallet adds nothing, so all of it must be there.
const getIncompleteReason = (tx, isSent) => {
  const missing = [
    [tx.Fee, 'network fee'],
    [tx.Sequence, 'sequence number'],
    // Without it nobody could say when the payment can no longer happen.
    [isSent ? tx.LastLedgerSequence : 0, 'last ledger'],
  ]
    .filter(([value]) => value === undefined || value === null)
    .map(([, name]) => `no ${name}`);
  if (missing.length) {
    const last = missing.pop();
    return `This request does not let the wallet fill in anything, but it has ${
      missing.length ? `${missing.join(', ')} and ${last}` : last
    }.`;
  }
  return typeof tx.Flags === 'object'
    ? 'This request names its settings, but does not let the wallet turn them into the number that is signed.'
    : null;
};

const getStandardRefusal = (data, tx, isSent, autofill) => {
  if (data.transaction !== undefined) {
    return 'This request holds two transactions.';
  }
  if (isSent === null || autofill === null) {
    return 'This request does not say clearly whether the transaction is sent or only signed, or what the wallet may fill in.';
  }
  if (
    data.tx_signer !== undefined ||
    tx?.Signers !== undefined ||
    tx?.SigningPubKey === ''
  ) {
    return 'This request asks for one of the signatures of a shared account, which the wallet does not support.';
  }
  // Left out, the site would get back another transaction than it asked for.
  const unknown = getUnknownFields(tx);
  if (unknown.length) {
    return `This request has a part (${unknown.join(
      ', ',
    )}) that the wallet does not know.`;
  }
  return tx?.TransactionType && !autofill
    ? getIncompleteReason(tx, isSent)
    : null;
};

const SUBMIT_METHOD = 'xrpl_submitTransaction';

/**
 * A request to sign a transaction, read the same way by the screen, the signer
 * and the approval step. Two forms:
 *
 * - `{tx_json, autofill, submit}`, the standard: `submit` says whether the
 *   wallet sends the transaction (`isSent`) or only signs it. Both switches are
 *   on when they are missing, and some sites put them into `options`.
 * - `{transaction}`, the older one, filled in by the wallet. Here the method
 *   says whether it is sent; xrpl_submitTransaction only has this form.
 *
 * `refusal` is why it cannot be signed, `notUsed` what the wallet ignores.
 */
export const readXrplRequest = (data, method) => {
  if (
    method === SUBMIT_METHOD ||
    !isPlainObject(data) ||
    (data.tx_json ?? null) === null
  ) {
    return {
      tx: extractXrplTxJson(data?.transaction),
      isStandard: false,
      isSent: method === SUBMIT_METHOD,
      autofill: true,
      refusal: null,
      notUsed: [],
    };
  }
  const tx = isPlainObject(data.tx_json) ? toSignedForm(data.tx_json) : null;
  const isSent = readSwitch(data, 'submit');
  const autofill = readSwitch(data, 'autofill');
  const others = (object, known, prefix = '') =>
    Object.keys(object)
      .filter(name => object[name] !== undefined && !known.includes(name))
      .map(name => prefix + name);
  const switches = ['autofill', 'submit'];
  const refusal = getStandardRefusal(data, tx, isSent, autofill);
  return {
    tx,
    isStandard: true,
    isSent: isSent === true && !refusal,
    autofill: autofill === true,
    refusal,
    notUsed: isPlainObject(data.options)
      ? [
          ...others(data, ['tx_json', 'options', ...switches]),
          ...others(data.options, switches, 'options.'),
        ]
      : others(data, ['tx_json', ...switches]),
  };
};

/** A standard request that names a key other than the one that will sign. */
export const getXrplOtherKeyReason = ({isStandard, tx}, walletAddress) => {
  const key = tx?.SigningPubKey;
  if (!isStandard || key === undefined || key === null) {
    return null;
  }
  try {
    if (deriveAddress(key) === walletAddress) {
      return null;
    }
  } catch (e) {
    // Not a key at all.
  }
  return 'This request names a key that is not the key of this wallet.';
};

// The transactions inside a Batch, or null when they cannot be read.
const batchedOf = tx =>
  Array.isArray(tx.RawTransactions)
    ? tx.RawTransactions.map(item => withTypeName(item?.RawTransaction))
    : null;

// A type that is present but is not a name (an unknown code, a list, an
// object) cannot be checked, so it is never signed.
export const getXrplUnreadableTypeReason = tx => {
  const type = tx?.TransactionType;
  return type === undefined || type === null || typeof type === 'string'
    ? null
    : 'This request does not name its XRP Ledger transaction type.';
};

// A whole number as the ledger format reads it; undefined when the field is
// not there, null when it is not a plain number (the format would read '4x' as
// 4, so such a value is not trusted).
const uintOf = value => {
  if (value === undefined) {
    return undefined;
  }
  return Number.isSafeInteger(value) ||
    (typeof value === 'string' && /^\d+$/.test(value))
    ? Number(value)
    : null;
};

const UINT_LIMITS = {UInt8: 0xff, UInt16: 0xffff, UInt32: 0xffffffff};
// Null there means that the wallet fills it in.
const MAY_BE_NULL = ['Fee', 'Account'];

// The amount of a token: a decimal number, as the ledger itself writes it also
// with a power of ten ('1e-7'). The signer would read '0x10' as 16.
const TOKEN_VALUE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d{1,2})?$/i;
const isExactTokenAmount = amount =>
  amount.mpt_issuance_id === undefined
    ? ['string', 'number'].includes(typeof amount.value) &&
      TOKEN_VALUE.test(String(amount.value))
    : typeof amount.value === 'string' && /^\d+$/.test(amount.value);

// The signer reads a number or a hex text up to the first character that does
// not belong to it and drops the rest, and one version of the library reads an
// amount of '5e9' as 5000 XRP. Such a value is never signed.
const isExactValue = ([name, value]) => {
  const type = DEFAULT_DEFINITIONS.field[name]?.type?.name;
  if (value === undefined || name === 'TransactionType') {
    return true;
  }
  if (value === null) {
    return !type || MAY_BE_NULL.includes(name);
  }
  if (type === 'Amount' && typeof value === 'object') {
    return isExactTokenAmount(value);
  }
  const limit = UINT_LIMITS[type];
  if (typeof value === 'object') {
    // Lists, objects, and flags given by name.
    return (
      (!limit || name === 'Flags') && Object.entries(value).every(isExactValue)
    );
  }
  if (limit) {
    const number = uintOf(value);
    return (
      number !== null &&
      number <= limit &&
      (name !== 'Flags' || typeof value === 'number')
    );
  }
  if (type === 'Amount') {
    return typeof value === 'string' && /^\d+$/.test(value);
  }
  return (
    type !== 'Blob' ||
    (typeof value === 'string' && /^(?:[0-9a-f]{2})*$/i.test(value))
  );
};
export const getXrplInexactValueReason = tx => {
  const field = Object.entries(tx ?? {}).find(entry => !isExactValue(entry));
  return field
    ? `This request has a value (${field[0]}) that would not be signed as it is written.`
    : null;
};

// The wallet signs for its own account only. Without `walletAddress` (the
// screen before it knows the signer) nothing is compared.
export const getXrplOtherAccountReason = (tx, walletAddress) =>
  walletAddress &&
  tx?.Account !== undefined &&
  tx.Account !== null &&
  tx.Account !== walletAddress
    ? `This request acts for another XRP account (${
        typeof tx.Account === 'string' ? tx.Account : 'unreadable'
      }), not for yours.`
    : null;

// The XRP Ledger mainnet and testnet (network IDs 0 and 1) refuse a
// transaction that carries a NetworkID; only networks numbered above 1024
// (sidechains, Xahau) need one. The same key controls the same address on
// those networks, so a transaction that names a network is signed for that
// other network, not for the XRP Ledger, and is never signed.
export const getXrplNetworkIdReason = tx => {
  if (!tx || typeof tx !== 'object' || tx.NetworkID === undefined) {
    return null;
  }
  const id = uintOf(tx.NetworkID);
  return `This transaction is for another network (network ID ${
    id ?? 'unreadable'
  }), not for the XRP Ledger.`;
};

export const getXrplTakeoverReason = tx => {
  const type = tx?.TransactionType;
  if (type === 'AccountSet') {
    const flag = uintOf(tx.SetFlag);
    if (flag === null) {
      return 'This request (AccountSet) changes a setting of your XRP account that the wallet cannot read.';
    }
    if (flag === ASF_DISABLE_MASTER) {
      return 'This request (AccountSet) switches off the key of your XRP account, so this wallet could no longer sign for it.';
    }
  }
  if (type === 'Batch') {
    const inner = batchedOf(tx);
    return inner
      ? inner.reduce(
          (reason, item) => reason || getXrplBatchedReason(item),
          null,
        )
      : 'This request holds transactions the wallet cannot read.';
  }
  // An empty list takes the rights of the other account back.
  if (
    type === 'DelegateSet' &&
    !(Array.isArray(tx.Permissions) && !tx.Permissions.length)
  ) {
    return 'This request (DelegateSet) lets another account act for your XRP account.';
  }
  const addsRegularKey = type === 'SetRegularKey' && !!tx.RegularKey;
  const addsSigners =
    type === 'SignerListSet' &&
    Array.isArray(tx.SignerEntries) &&
    tx.SignerEntries.length > 0;
  return addsRegularKey || addsSigners
    ? `This request (${type}) lets another key sign for your XRP account.`
    : null;
};

// Why a transaction inside a Batch is refused, or null.
const getXrplBatchedReason = tx =>
  tx?.TransactionType
    ? getXrplUnreadableTypeReason(tx) ||
      getXrplNetworkIdReason(tx) ||
      getXrplTakeoverReason(tx)
    : 'This request holds a transaction the wallet cannot read.';

// The fee is burned in full exactly as the request states it. A normal fee
// is a few drops; a few special transactions cost a fraction of an XRP.
const HIGH_FEE_DROPS = 10000n; // 0.01 XRP
const VERY_HIGH_FEE_DROPS = 1000000n; // 1 XRP
// Each ticket locks the owner reserve (0.2 XRP) until it is used.
const TICKET_RESERVE_DROPS = 200000n;
const MANY_TICKETS = 10;

// The stated fee in drops; undefined when the request leaves it to the
// wallet, null when it is not a whole number.
const feeDropsOf = tx => {
  if (tx?.Fee === undefined || tx.Fee === null) {
    return undefined;
  }
  return typeof tx.Fee === 'string' && /^\d+$/.test(tx.Fee)
    ? BigInt(tx.Fee)
    : null;
};

// An issued currency is identified by its code and its issuer, a token of the
// newer kind (MPT) by an ID of its own.
const describeAsset = asset => {
  if (asset?.mpt_issuance_id !== undefined) {
    return `token ${asset.mpt_issuance_id}`;
  }
  if (typeof asset?.currency !== 'string') {
    throw new Error('Unknown currency');
  }
  return `${asset.currency}${asset.issuer ? ` (issuer ${asset.issuer})` : ''}`;
};

const describeAmount = amount => {
  if (typeof amount === 'string') {
    const drops = BigInt(amount);
    const fraction = (drops % 1000000n)
      .toString()
      .padStart(6, '0')
      .replace(/0+$/, '');
    return `${drops / 1000000n}${fraction ? `.${fraction}` : ''} XRP`;
  }
  return amount?.mpt_issuance_id !== undefined
    ? `${amount.value} (smallest unit) of ${describeAsset(amount)}`
    : `${new BigNumber(amount?.value).toFixed()} ${describeAsset(amount)}`;
};

const isAmountLike = value =>
  !!value && typeof value === 'object' && 'value' in value;

// The ledger counts seconds from 1 January 2000.
const RIPPLE_EPOCH_SECONDS = 946684800;
const describeTime = value => {
  const seconds = uintOf(value);
  const date = new Date((Number(seconds) + RIPPLE_EPOCH_SECONDS) * 1000);
  if (seconds === null || Number.isNaN(date.getTime())) {
    throw new Error('Unknown time');
  }
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
};

const describeField = (name, value) => {
  if (TIME_FIELDS.includes(name)) {
    return describeTime(value);
  }
  if (AMOUNT_FIELDS.test(name) || isAmountLike(value)) {
    return describeAmount(value);
  }
  if (Array.isArray(value) && value.every(item => typeof item === 'string')) {
    return value.join(', ');
  }
  return value && typeof value === 'object'
    ? JSON.stringify(value)
    : String(value);
};

// A memo has a text and may have a type and a format.
const memoRowOf = item => {
  const {MemoData, MemoType, MemoFormat} = item?.Memo ?? {};
  const row = MemoData
    ? memoRow(MemoData)
    : {label: 'Memo', value: '(no text)'};
  const kinds = [MemoType, MemoFormat]
    .filter(Boolean)
    .map(kind => memoRow(kind).value);
  return kinds.length
    ? {...row, value: `${row.value} (type: ${kinds.join(', ')})`}
    : row;
};

// One row per field that the summary of the type does not show.
const fieldRows = (tx, shown = []) =>
  Object.keys(tx)
    .filter(
      name =>
        !COMMON_FIELDS.includes(name) &&
        !shown.includes(name) &&
        name !== 'Flags' &&
        tx[name] !== undefined &&
        isLedgerField(name),
    )
    .flatMap(name => {
      if (name === 'Memos' && Array.isArray(tx.Memos)) {
        return tx.Memos.map(memoRowOf);
      }
      return {
        label: hasOwn(FIELD_LABELS, name) ? FIELD_LABELS[name] : name,
        value: describeField(name, tx[name]),
      };
    });

// The settings of a transaction: {has(bit), names, rest}, rest being what no
// known setting explains; null when they cannot be read. xrpl.js also takes
// them by name ({tfSell: true}).
const readFlags = tx => {
  const known = FLAGS[tx.TransactionType] || [];
  let flags = tx.Flags ?? 0;
  if (typeof flags === 'object') {
    const names = Object.keys(flags).filter(name => flags[name]);
    const found = known.filter(([, name]) => names.includes(name));
    if (found.length !== names.length) {
      return null;
    }
    flags = found.reduce((sum, [bit]) => sum + bit, 0);
  }
  const number = uintOf(flags);
  if (number === null) {
    return null;
  }
  // eslint-disable-next-line no-bitwise
  const has = bit => (number & bit) !== 0;
  const set = known.filter(([bit]) => has(bit));
  const explained = [
    ...set.map(([bit]) => bit),
    ...[TF_FULLY_CANONICAL_SIG, TF_INNER_BATCH].filter(has),
  ];
  return {
    has,
    names: set.map(([, , text]) => text),
    rest: explained.reduce((left, bit) => left - bit, number),
  };
};

// A rate is in billionths; 0 and 1,000,000,000 both mean face value.
const FACE_VALUE_RATE = 1000000000;
const MAX_RATE = 0xffffffff;
// A new trust line locks one owner reserve (0.2 XRP) while it exists.
const TRUST_LINE_RESERVE = 'Up to 0.2 XRP, while the trust line exists';

const reviewTrustSet = (tx, flags, result, raise) => {
  if (tx.LimitAmount) {
    result.rows.push({
      label: 'Trust line',
      value: describeAmount(tx.LimitAmount),
    });
    result.rows.push({label: 'Reserve', value: TRUST_LINE_RESERVE});
  }
  if (flags.has(0x00040000)) {
    raise(
      'warn',
      'This allows rippling through this trust line: payments between other accounts can then move your balance of this token.',
    );
  }
  if (flags.has(0x00100000) || flags.has(0x00400000)) {
    raise(
      'warn',
      'This freezes a trust line. Usually only the issuer of a token does that.',
    );
  }
  [
    ['QualityIn', 'Incoming rate'],
    ['QualityOut', 'Outgoing rate'],
  ].forEach(([name, label]) => {
    if (tx[name] === undefined) {
      return;
    }
    const rate = uintOf(tx[name]);
    // A rate is a 32-bit unsigned number.
    if (rate === null || rate < 0 || rate > MAX_RATE) {
      raise('danger', 'The wallet could not read the trust line rates.');
      return;
    }
    const faceValue = rate === 0 || rate === FACE_VALUE_RATE;
    result.rows.push({
      label,
      value: `${faceValue ? 1 : rate / FACE_VALUE_RATE} (face value is 1)`,
    });
    if (!faceValue) {
      raise(
        'warn',
        'This values payments through this trust line at a rate other than face value.',
      );
    }
  });
  return ['LimitAmount', 'QualityIn', 'QualityOut'];
};

const describeAccountFlag = flag =>
  hasOwn(ACCOUNT_FLAG_NAMES, String(flag))
    ? ACCOUNT_FLAG_NAMES[String(flag)]
    : `Setting ${flag}`;

// An open offer locks one owner reserve too.
const OFFER_RESERVE = 'Up to 0.2 XRP, while the offer is open';

const poolRow = tx => ({
  label: 'Pool',
  value: `${describeAsset(tx.Asset)} / ${describeAsset(tx.Asset2)}`,
});

const receiverOf = tx => String(tx.Destination ?? 'an unknown account');

// What the types that set money aside or let somebody take it do.
const describeSetAside = tx => {
  switch (tx.TransactionType) {
    case 'EscrowCreate':
      return `This locks ${describeAmount(tx.Amount)} for ${receiverOf(tx)}. ${
        tx.CancelAfter === undefined
          ? 'It has no end date, so you can never take it back.'
          : `You can take it back only from ${describeTime(tx.CancelAfter)} on.`
      }`;
    case 'CheckCreate':
      return `This lets ${receiverOf(tx)} take up to ${describeAmount(
        tx.SendMax,
      )} from this account ${
        tx.Expiration === undefined
          ? 'at any time'
          : `until ${describeTime(tx.Expiration)}`
      }.`;
    case 'PaymentChannelCreate':
      return `This locks ${describeAmount(
        tx.Amount,
      )} in a payment channel for ${receiverOf(
        tx,
      )}. Whoever holds the key of the channel decides how much of it is paid out.`;
    case 'PaymentChannelFund':
      return `This locks another ${describeAmount(
        tx.Amount,
      )} in a payment channel.`;
    default:
      return null;
  }
};

/**
 * What the transaction does, as rows and reasons. Returns the fields these
 * rows show; every other field gets a row of its own (reviewFields).
 */
const summarise = (tx, flags, result, raise) => {
  const type = tx.TransactionType;
  const show = (label, name) => {
    if (tx[name] !== undefined) {
      result.rows.push({label, value: describeField(name, tx[name])});
    }
  };
  switch (type) {
    case 'Payment': {
      const isPartial = flags.has(TF_PARTIAL_PAYMENT);
      if (tx.Amount === undefined) {
        raise(
          'danger',
          'This XRP Ledger payment has no amount the wallet can read.',
        );
      } else {
        result.rows.push({
          label: isPartial ? 'Sends up to' : 'Sends',
          value: `${describeAmount(tx.Amount)} to ${tx.Destination}`,
        });
      }
      show('Arrives at least', 'DeliverMin');
      // SendMax caps what leaves the account (cross-currency payments).
      show('Spends up to', 'SendMax');
      show('Destination tag', 'DestinationTag');
      if (isPartial) {
        raise(
          tx.DeliverMin === undefined ? 'danger' : 'warn',
          tx.DeliverMin === undefined
            ? 'Much less than this amount may arrive (partial payment), and this request names no minimum.'
            : 'Less than this amount may arrive (partial payment). Check the least that must arrive.',
        );
      }
      return [
        'Amount',
        'DeliverMin',
        'Destination',
        'DestinationTag',
        'SendMax',
      ];
    }
    case 'AccountDelete':
      result.rows.push({label: 'Receiver', value: receiverOf(tx)});
      raise(
        'danger',
        `This deletes your XRP account and sends the remaining XRP to ${tx.Destination}.`,
      );
      return ['Destination'];
    case 'OfferCreate':
      if (tx.TakerGets !== undefined) {
        result.rows.push({
          label: 'You give',
          value: describeAmount(tx.TakerGets),
        });
      }
      if (tx.TakerPays !== undefined) {
        result.rows.push({
          label: 'You get',
          value: describeAmount(tx.TakerPays),
        });
      }
      show('Valid until', 'Expiration');
      show('Also cancels your offer', 'OfferSequence');
      if (!flags.has(TF_IMMEDIATE_OR_CANCEL) && !flags.has(TF_FILL_OR_KILL)) {
        result.rows.push({label: 'Reserve', value: OFFER_RESERVE});
      }
      return ['TakerGets', 'TakerPays', 'Expiration', 'OfferSequence'];
    case 'TrustSet':
      return reviewTrustSet(tx, flags, result, raise);
    case 'AMMDeposit': {
      const amounts = [tx.Amount, tx.Amount2].filter(
        amount => amount !== undefined,
      );
      if (amounts.length) {
        result.rows.push({
          label: 'Deposits up to',
          value: amounts.map(describeAmount).join(' and '),
        });
        raise(
          'warn',
          'This puts your funds into a liquidity pool. What you can take out later can be worth less.',
        );
      } else {
        raise(
          'danger',
          'This puts your funds into a liquidity pool and does not say how much.',
        );
      }
      result.rows.push(poolRow(tx));
      return ['Amount', 'Amount2', 'Asset', 'Asset2'];
    }
    case 'AMMWithdraw':
      result.rows.push(poolRow(tx));
      return ['Asset', 'Asset2'];
    case 'NFTokenBurn':
      result.rows.push({label: 'NFT', value: String(tx.NFTokenID)});
      raise('warn', 'This destroys this NFT. It cannot be brought back.');
      return ['NFTokenID'];
    case 'NFTokenCreateOffer':
    case 'NFTokenAcceptOffer':
      show('NFT', 'NFTokenID');
      show(flags.has(TF_SELL_NFTOKEN) ? 'Sell for' : 'Buy for', 'Amount');
      raise(
        'danger',
        'The wallet cannot check the price of this NFT offer. Only continue if you trust this site.',
      );
      return ['NFTokenID', 'Amount'];
    case 'AccountSet': {
      const set = uintOf(tx.SetFlag);
      const clear = uintOf(tx.ClearFlag);
      if (set) {
        result.rows.push({label: 'Turns on', value: describeAccountFlag(set)});
      }
      if (clear !== undefined && clear !== 0) {
        result.rows.push({
          label: 'Turns off',
          value:
            clear === null ? String(tx.ClearFlag) : describeAccountFlag(clear),
        });
      }
      raise('warn', 'This changes the settings of your XRP account.');
      return ['SetFlag', 'ClearFlag'];
    }
    case 'TicketCreate': {
      const count = uintOf(tx.TicketCount);
      result.rows.push({
        label: 'Tickets',
        value: String(tx.TicketCount ?? 'Not given'),
      });
      if (!count) {
        raise(
          'danger',
          'The wallet could not read how many tickets this creates.',
        );
      } else {
        const reserve = describeAmount(
          String(BigInt(count) * TICKET_RESERVE_DROPS),
        );
        result.rows.push({
          label: 'Reserve',
          value: `Locks ${reserve} as reserve (freed only as each ticket is used)`,
        });
        raise(
          count > MANY_TICKETS ? 'danger' : 'warn',
          `This sets aside ${count} tickets and locks ${reserve} of your balance as reserve until each ticket is used.`,
        );
      }
      return ['TicketCount'];
    }
    case 'SetRegularKey':
      result.rows.push({label: 'Change', value: 'Removes the second key'});
      return [];
    case 'SignerListSet':
      result.rows.push({label: 'Change', value: 'Removes the list of signers'});
      return [];
    case 'DepositPreauth':
      // A preauthorized sender can deliver payments (and checks, escrows,
      // channel claims) even when this account accepts only payments it
      // approved (Deposit Authorization). Taking it back needs no warning.
      if (tx.Authorize !== undefined) {
        raise(
          'warn',
          `${describeField(
            'Authorize',
            tx.Authorize,
          )} can then send payments to this wallet without asking you, even when your account accepts only payments you approved.`,
        );
      }
      if (tx.AuthorizeCredentials !== undefined) {
        raise(
          'warn',
          'Any account holding these credentials can then send payments to this wallet without asking you, even when your account accepts only payments you approved.',
        );
      }
      return [];
    case 'EscrowCreate':
    case 'CheckCreate':
    case 'PaymentChannelCreate':
    case 'PaymentChannelFund':
      show(type === 'CheckCreate' ? 'Can take up to' : 'Locks', 'Amount');
      show('Can take up to', 'SendMax');
      show('Receiver', 'Destination');
      raise('danger', describeSetAside(tx));
      return ['Amount', 'SendMax', 'Destination'];
    case 'Batch': {
      const inner = batchedOf(tx) || [];
      raise(
        'danger',
        `This runs ${inner.length} transactions together. Check each one before you approve.`,
      );
      inner.forEach((item, index) => {
        const one = {rows: [{label: 'Type', value: item.TransactionType}]};
        if (item.Account !== tx.Account) {
          one.rows.push({label: 'Acts for', value: String(item.Account)});
        }
        reviewFields(item, one, raise);
        result.rows.push(
          ...one.rows.map(row => ({
            ...row,
            label: `Transaction ${index + 1}: ${row.label}`,
          })),
        );
      });
      return ['RawTransactions'];
    }
    default:
      if (!KNOWN_TYPES.includes(type)) {
        raise(
          'danger',
          `This XRP Ledger transaction type (${type}) is not checked by the wallet.`,
        );
      }
      return [];
  }
};

// Every field that is signed has a row; the ones that are not are named.
const reviewFields = (tx, result, raise) => {
  const flags = readFlags(tx);
  if (!flags) {
    raise('danger', 'The wallet could not read the settings of this request.');
  }
  const shown = summarise(tx, flags || {has: () => false}, result, raise);
  const settings = [...(flags?.names || [])];
  if (flags?.rest) {
    settings.push(`Other settings (${flags.rest})`);
    raise('danger', 'This request has settings the wallet does not know.');
  }
  if (settings.length) {
    result.rows.push({label: 'Settings', value: settings.join('; ')});
  }
  result.rows.push(...fieldRows(tx, shown));
  const unsigned = Object.keys(tx).filter(
    name =>
      tx[name] !== undefined && !shown.includes(name) && !isLedgerField(name),
  );
  if (unsigned.length) {
    result.rows.push({label: 'Not signed', value: unsigned.join(', ')});
    raise(
      'danger',
      'This request has parts the wallet does not know. They are left out when it is signed.',
    );
  }
};

export const XRPL_NO_TRANSACTION_REASON =
  'This XRP Ledger transaction could not be read, so it cannot be signed.';

// What the standard form says beside the transaction itself.
const reviewStandardForm = ({tx, isSent, autofill, notUsed}, result, raise) => {
  result.rows.push({
    label: 'When you confirm',
    value: isSent ? 'Sent to the network' : 'Only signed, the site can send it',
  });
  const lastLedger = tx.LastLedgerSequence ?? null;
  if (lastLedger !== null) {
    result.rows.push({
      label: 'Last ledger (set by the site)',
      value: String(lastLedger),
    });
  }
  // The wallet's own last ledger is about a minute away.
  if (!isSent && (lastLedger !== null || !autofill)) {
    raise(
      'warn',
      lastLedger === null
        ? 'This transaction has no end: the site can send it at any later time.'
        : 'The site can send this transaction until the last ledger it names. The wallet cannot tell how far away that is.',
    );
  }
  if (notUsed.length) {
    result.rows.push({label: 'Not used', value: notUsed.join(', ')});
    raise(
      'danger',
      'This request has settings the wallet does not know. They are not used.',
    );
  }
};

export const reviewXrplRequest = (signTypeData, walletAddress, method) => {
  const result = {level: 'none', reasons: [], rows: [], blocked: false};
  const raise = (level, reason) => {
    if (LEVEL_RANK[level] > LEVEL_RANK[result.level]) {
      result.level = level;
    }
    if (reason && !result.reasons.includes(reason)) {
      result.reasons.push(reason);
    }
  };
  try {
    const request = readXrplRequest(signTypeData, method);
    const {tx} = request;
    const type = tx?.TransactionType;
    const unreadableType = getXrplUnreadableTypeReason(tx);
    if (unreadableType) {
      result.blocked = true;
      raise('danger', `${unreadableType} It cannot be signed.`);
      return result;
    }
    if (!type) {
      result.blocked = true;
      raise('danger', XRPL_NO_TRANSACTION_REASON);
      return result;
    }
    result.rows.push({label: 'Type', value: String(type)});
    if (request.isStandard && !request.refusal) {
      reviewStandardForm(request, result, raise);
    }
    // A number the site sets can take the place of a waiting payment.
    if (tx.Sequence !== undefined && tx.Sequence !== null) {
      result.rows.push({
        label: 'Sequence (set by the site)',
        value: String(tx.Sequence),
      });
    }
    const fee = feeDropsOf(tx);
    if (fee === undefined) {
      result.rows.push({
        label: 'Network fee',
        value: 'Set by the wallet when signing',
      });
    } else if (fee === null) {
      result.rows.push({label: 'Network fee', value: 'Unknown'});
      raise(
        'danger',
        'The wallet could not read the network fee of this transaction.',
      );
    } else {
      result.rows.push({label: 'Network fee', value: describeAmount(tx.Fee)});
      if (fee > VERY_HIGH_FEE_DROPS) {
        raise(
          'danger',
          `This transaction pays a network fee of ${describeAmount(
            tx.Fee,
          )}. That is far more than a normal fee, and it is not refunded.`,
        );
      } else if (fee > HIGH_FEE_DROPS) {
        raise(
          'warn',
          `This transaction pays a network fee of ${describeAmount(
            tx.Fee,
          )}. That is higher than usual.`,
        );
      }
    }
    const takeover =
      request.refusal ||
      getXrplOtherKeyReason(request, walletAddress) ||
      getXrplOtherAccountReason(tx, walletAddress) ||
      getXrplNetworkIdReason(tx) ||
      getXrplTakeoverReason(tx) ||
      getXrplInexactValueReason(tx);
    if (takeover) {
      result.blocked = true;
      raise('danger', `${takeover} It cannot be signed.`);
    } else {
      reviewFields(tx, result, raise);
    }
  } catch (e) {
    result.blocked = true;
    raise('danger', XRPL_NO_TRANSACTION_REASON);
  }
  return result;
};
