/*
 * Review of an XRPL WalletConnect transaction (pure, never throws). Refused:
 * SetRegularKey that sets a key and SignerListSet that adds signers, both of
 * which let another key sign for the account. AccountDelete (sends the whole
 * balance away), NFT offers (the price is not checked) and any type outside
 * KNOWN_TYPES are danger. Payments, DEX offers and trust lines are summarised;
 * AMM deposits and burning an NFT are summarised with a warning.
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

export const getXrplTakeoverReason = tx => {
  const type = tx?.TransactionType;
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

export const reviewXrplRequest = signTypeData => {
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
    const takeover = getXrplTakeoverReason(tx);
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
      if (tx.LimitAmount) {
        result.rows.push({
          label: 'Trust line',
          value: describeAmount(tx.LimitAmount),
        });
      }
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
    } else if (!KNOWN_TYPES.includes(type)) {
      raise(
        'danger',
        `This XRP Ledger transaction type (${type}) is not checked by the wallet.`,
      );
    }
  } catch (e) {
    raise('danger', 'This XRP Ledger transaction could not be read.');
  }
  return result;
};
