/*
 * Review of an XRPL WalletConnect transaction (pure, never throws). Refused:
 * SetRegularKey that sets a key and SignerListSet that adds signers, both of
 * which let another key sign for the account; AccountSet that switches off the
 * account's own key; a transaction that names another account as its
 * sender; and one that names a network (NetworkID). AccountDelete (sends the
 * whole balance away), NFT offers (the price is not checked) and any type
 * outside KNOWN_TYPES are danger. Payments, DEX offers and trust lines are
 * summarised (a trust line that allows rippling, freezes or changes its rate
 * is a warning); AMM deposits, burning an NFT, changing account settings,
 * tickets (each locks a reserve) and a DepositPreauth that lets others pay
 * this account are summarised with a warning. Every other known
 * type lists its own fields (FIELD_LABELS), so none is shown by name only.
 */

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
const NFT_OFFER_TYPES = ['NFTokenCreateOffer', 'NFTokenAcceptOffer'];
const TF_SELL_NFTOKEN = 1;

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

// The fields of the types without a summary of their own.
const FIELD_LABELS = Object.freeze({
  Amount: 'Amount',
  Amount2: 'Second amount',
  Authorize: 'Accepts payments from',
  CheckID: 'Check',
  DeliverMin: 'At least',
  Destination: 'Only to',
  Domain: 'Domain (hex)',
  EPrice: 'Price limit',
  Flags: 'Flags',
  Issuer: 'Issued by',
  LPTokenIn: 'Gives back pool tokens',
  NFTokenMinter: 'May create NFTs in your name',
  NFTokenOffers: 'NFT offers',
  NFTokenTaxon: 'Collection number',
  OfferSequence: 'Number',
  Owner: 'Created by',
  TicketCount: 'Transaction numbers set aside',
  TransferFee: 'Resale fee (1 = 0.001%)',
  TransferRate: 'Transfer fee rate (1000000000 = none)',
  URI: 'Link (hex)',
  Unauthorize: 'No longer accepts payments from',
});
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

// The tx JSON a WalletConnect request carries, with its type as a name;
// RippleChain signs this object.
export const extractXrplTxJson = data => {
  const tx = pickXrplTxJson(data);
  if (!tx || typeof tx !== 'object' || !hasOwn(tx, 'TransactionType')) {
    return tx;
  }
  const name = toXrplTypeName(tx.TransactionType);
  return name === tx.TransactionType ? tx : {...tx, TransactionType: name};
};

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
  const addsRegularKey = type === 'SetRegularKey' && !!tx.RegularKey;
  const addsSigners =
    type === 'SignerListSet' &&
    Array.isArray(tx.SignerEntries) &&
    tx.SignerEntries.length > 0;
  return addsRegularKey || addsSigners
    ? `This request (${type}) lets another key sign for your XRP account.`
    : null;
};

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

// An issued currency is identified by its code and its issuer.
const describeAsset = asset =>
  `${asset?.currency}${asset?.issuer ? ` (issuer ${asset.issuer})` : ''}`;

const describeAmount = amount => {
  if (typeof amount === 'string') {
    const drops = BigInt(amount);
    const fraction = (drops % 1000000n)
      .toString()
      .padStart(6, '0')
      .replace(/0+$/, '');
    return `${drops / 1000000n}${fraction ? `.${fraction}` : ''} XRP`;
  }
  return `${amount?.value} ${describeAsset(amount)}`;
};

const isAmountLike = value =>
  !!value && typeof value === 'object' && 'value' in value;

const describeField = (name, value) => {
  if (/^(Amount2?|DeliverMin|EPrice|LPTokenIn)$/.test(name)) {
    return describeAmount(value);
  }
  if (isAmountLike(value)) {
    return describeAmount(value);
  }
  if (Array.isArray(value) && value.every(item => typeof item === 'string')) {
    return value.join(', ');
  }
  return value && typeof value === 'object'
    ? JSON.stringify(value)
    : String(value);
};

// One row per field of a type that has no summary of its own.
const fieldRows = (tx, skip = []) =>
  Object.keys(tx)
    .filter(
      name =>
        !COMMON_FIELDS.includes(name) &&
        !skip.includes(name) &&
        tx[name] !== undefined &&
        !(name === 'Flags' && Number(tx[name]) === 0),
    )
    .map(name => ({
      label: hasOwn(FIELD_LABELS, name) ? FIELD_LABELS[name] : name,
      value: describeField(name, tx[name]),
    }));

// TrustSet flags, and whether the user should look twice at them.
const TRUST_SET_FLAGS = [
  [0x00010000, 'Authorizes the other account to hold your token', false],
  [0x00020000, 'Blocks rippling through this trust line', false],
  [0x00040000, 'Allows rippling through this trust line', true],
  [0x00100000, 'Freezes this trust line', true],
  [0x00200000, 'Ends the freeze of this trust line', false],
  [0x00400000, 'Deep-freezes this trust line', true],
  [0x00800000, 'Ends the deep freeze of this trust line', false],
];
// tfFullyCanonicalSig: how the signature is encoded, nothing more.
const TF_FULLY_CANONICAL_SIG = 0x80000000;
// A rate is in billionths; 0 and 1,000,000,000 both mean face value.
const FACE_VALUE_RATE = 1000000000;
const MAX_RATE = 0xffffffff;
// A new trust line locks one owner reserve (0.2 XRP) while it exists.
const TRUST_LINE_RESERVE = 'Up to 0.2 XRP, while the trust line exists';

const reviewTrustSet = (tx, result, raise) => {
  if (tx.LimitAmount) {
    result.rows.push({
      label: 'Trust line',
      value: describeAmount(tx.LimitAmount),
    });
    result.rows.push({label: 'Reserve', value: TRUST_LINE_RESERVE});
  }
  const flags = uintOf(tx.Flags);
  if (flags === null) {
    raise('danger', 'The wallet could not read the trust line settings.');
  } else if (flags) {
    // eslint-disable-next-line no-bitwise
    const known = TRUST_SET_FLAGS.filter(([bit]) => flags & bit);
    const rest =
      flags -
      known.reduce((sum, [bit]) => sum + bit, 0) -
      // eslint-disable-next-line no-bitwise
      (flags & TF_FULLY_CANONICAL_SIG ? TF_FULLY_CANONICAL_SIG : 0);
    const names = known.map(([, name]) => name);
    if (rest) {
      names.push(`Other settings (${rest})`);
      raise(
        'warn',
        'This changes trust line settings the wallet does not know.',
      );
    }
    if (names.length) {
      result.rows.push({label: 'Settings', value: names.join('; ')});
    }
    if (known.some(([bit]) => bit === 0x00040000)) {
      raise(
        'warn',
        'This allows rippling through this trust line: payments between other accounts can then move your balance of this token.',
      );
    }
    if (known.some(([bit]) => bit === 0x00100000 || bit === 0x00400000)) {
      raise(
        'warn',
        'This freezes a trust line. Usually only the issuer of a token does that.',
      );
    }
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
  result.rows.push(
    ...fieldRows(tx, ['LimitAmount', 'Flags', 'QualityIn', 'QualityOut']),
  );
};

const describeAccountFlag = flag =>
  hasOwn(ACCOUNT_FLAG_NAMES, String(flag))
    ? ACCOUNT_FLAG_NAMES[String(flag)]
    : `Setting ${flag}`;

export const reviewXrplRequest = (signTypeData, walletAddress) => {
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
    const tx = extractXrplTxJson(signTypeData?.transaction);
    const type = tx?.TransactionType;
    const unreadableType = getXrplUnreadableTypeReason(tx);
    if (unreadableType) {
      result.blocked = true;
      raise('danger', `${unreadableType} It cannot be signed.`);
      return result;
    }
    if (!type) {
      raise('danger', 'This XRP Ledger transaction could not be read.');
      return result;
    }
    result.rows.push({label: 'Type', value: String(type)});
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
      getXrplOtherAccountReason(tx, walletAddress) ||
      getXrplNetworkIdReason(tx) ||
      getXrplTakeoverReason(tx);
    if (takeover) {
      result.blocked = true;
      raise('danger', `${takeover} It cannot be signed.`);
    } else if (type === 'Payment') {
      // DeliverMax is the newer name for Amount.
      const amount = tx.Amount ?? tx.DeliverMax;
      if (amount === undefined) {
        raise(
          'danger',
          'This XRP Ledger payment has no amount the wallet can read.',
        );
      } else {
        result.rows.push({
          label: 'Sends',
          value: `${describeAmount(amount)} to ${tx.Destination}`,
        });
      }
      // SendMax caps what leaves the account (cross-currency payments).
      if (tx.SendMax !== undefined) {
        result.rows.push({
          label: 'Spends up to',
          value: describeAmount(tx.SendMax),
        });
      }
      if (tx.DestinationTag !== undefined) {
        result.rows.push({
          label: 'Destination tag',
          value: String(tx.DestinationTag),
        });
      }
    } else if (type === 'AccountDelete') {
      raise(
        'danger',
        `This deletes your XRP account and sends the remaining XRP to ${tx.Destination}.`,
      );
    } else if (type === 'OfferCreate') {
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
    } else if (type === 'TrustSet') {
      reviewTrustSet(tx, result, raise);
    } else if (type === 'AMMDeposit') {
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
      result.rows.push({
        label: 'Pool',
        value: `${describeAsset(tx.Asset)} / ${describeAsset(tx.Asset2)}`,
      });
    } else if (type === 'NFTokenBurn') {
      result.rows.push({label: 'NFT', value: String(tx.NFTokenID)});
      raise('warn', 'This destroys this NFT. It cannot be brought back.');
    } else if (NFT_OFFER_TYPES.includes(type)) {
      if (tx.NFTokenID) {
        result.rows.push({label: 'NFT', value: String(tx.NFTokenID)});
      }
      if (tx.Amount !== undefined) {
        result.rows.push({
          // eslint-disable-next-line no-bitwise
          label: Number(tx.Flags) & TF_SELL_NFTOKEN ? 'Sell for' : 'Buy for',
          value: describeAmount(tx.Amount),
        });
      }
      if (tx.Destination) {
        result.rows.push({label: 'Only to', value: String(tx.Destination)});
      }
      raise(
        'danger',
        'The wallet cannot check the price of this NFT offer. Only continue if you trust this site.',
      );
    } else if (type === 'AccountSet') {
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
      result.rows.push(...fieldRows(tx, ['SetFlag', 'ClearFlag']));
      raise('warn', 'This changes the settings of your XRP account.');
    } else if (type === 'AMMWithdraw') {
      result.rows.push({
        label: 'Pool',
        value: `${describeAsset(tx.Asset)} / ${describeAsset(tx.Asset2)}`,
      });
      result.rows.push(...fieldRows(tx, ['Asset', 'Asset2']));
    } else if (type === 'TicketCreate') {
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
      result.rows.push(...fieldRows(tx, ['TicketCount']));
    } else if (type === 'SetRegularKey') {
      result.rows.push({label: 'Change', value: 'Removes the second key'});
    } else if (type === 'SignerListSet') {
      result.rows.push({label: 'Change', value: 'Removes the list of signers'});
    } else if (type === 'DepositPreauth') {
      // A preauthorized sender can deliver payments (and checks, escrows,
      // channel claims) even when this account accepts only payments it
      // approved (Deposit Authorization). Taking it back needs no warning.
      result.rows.push(...fieldRows(tx));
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
    } else if (!KNOWN_TYPES.includes(type)) {
      raise(
        'danger',
        `This XRP Ledger transaction type (${type}) is not checked by the wallet.`,
      );
    } else {
      result.rows.push(...fieldRows(tx));
    }
  } catch (e) {
    raise('danger', 'This XRP Ledger transaction could not be read.');
  }
  return result;
};
