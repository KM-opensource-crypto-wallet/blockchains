/*
 * Review of a Stellar WalletConnect transaction (pure, never throws).
 * Refused: setOptions that adds or re-weights a signer, or changes the master
 * weight or a threshold (that is how an account is handed to another key).
 * An account merge (sends the whole balance away and closes the account) and
 * Soroban contract calls are danger; classic payment, DEX and trustline
 * operations are shown with their amounts, without a warning. The most the
 * transaction can pay in network fees is always shown.
 */
import {Networks, TransactionBuilder} from '@stellar/stellar-sdk';
import {Buffer} from 'buffer';

const LEVEL_RANK = {none: 0, warn: 1, danger: 2};
const KNOWN_OPERATIONS = [
  'createAccount',
  'payment',
  'pathPaymentStrictReceive',
  'pathPaymentStrictSend',
  'manageSellOffer',
  'manageBuyOffer',
  'createPassiveSellOffer',
  'setOptions',
  'changeTrust',
  'allowTrust',
  'accountMerge',
  'manageData',
  'bumpSequence',
  'createClaimableBalance',
  'claimClaimableBalance',
  'beginSponsoringFutureReserves',
  'endSponsoringFutureReserves',
  'revokeSponsorship',
  'setTrustLineFlags',
  'liquidityPoolDeposit',
  'liquidityPoolWithdraw',
  'extendFootprintTtl',
  'restoreFootprint',
];

const STROOPS_PER_XLM = 10000000n;
// A normal fee is a few hundred stroops; Soroban calls can need a fraction of
// an XLM. Above 1 XLM is unusual, above 100 XLM is not a fee any honest
// request needs.
const HIGH_FEE_STROOPS = 1n * STROOPS_PER_XLM;
const VERY_HIGH_FEE_STROOPS = 100n * STROOPS_PER_XLM;

const formatXlm = stroops => {
  const fraction = (stroops % STROOPS_PER_XLM)
    .toString()
    .padStart(7, '0')
    .replace(/0+$/, '');
  return `${stroops / STROOPS_PER_XLM}${fraction ? `.${fraction}` : ''} XLM`;
};

// The fee the transaction offers, in stroops (for a fee bump, the outer fee,
// which is what its signer pays); null when it is not a whole number.
const maxFeeOf = transaction => {
  try {
    const fee = BigInt(String(transaction?.fee));
    return fee >= 0n ? fee : null;
  } catch (e) {
    return null;
  }
};

const operationsOf = transaction =>
  (transaction?.innerTransaction ?? transaction)?.operations || [];

const changesSigners = op =>
  op?.type === 'setOptions' &&
  ((op.signer && Number(op.signer.weight) > 0) ||
    op.masterWeight !== undefined ||
    op.lowThreshold !== undefined ||
    op.medThreshold !== undefined ||
    op.highThreshold !== undefined);

// On a decoded Transaction / FeeBumpTransaction, as StellarChain signs it.
export const getStellarTakeoverReason = transaction =>
  operationsOf(transaction).some(changesSigners)
    ? 'This request changes who can sign for your Stellar account.'
    : null;

// Anyone can issue an asset with any code: the issuer tells them apart.
const assetName = asset => {
  if (!asset || asset.isNative?.()) {
    return 'XLM';
  }
  return asset.code ? `${asset.code} (issuer ${asset.issuer})` : String(asset);
};

// Who a path payment pays: the paying account itself when it is a swap.
const receiverOf = (op, transaction) => {
  const source = (transaction?.innerTransaction ?? transaction)?.source;
  return op.destination === (op.source ?? source) ? 'You get' : 'Receiver gets';
};

const shortId = id => {
  const text = String(id ?? '');
  return text.length > 16 ? `${text.slice(0, 8)}…${text.slice(-8)}` : text;
};

const memoOf = transaction => {
  const memo = (transaction?.innerTransaction ?? transaction)?.memo;
  if (!memo || memo.type === 'none' || memo.value == null) {
    return null;
  }
  const value =
    typeof memo.value === 'string'
      ? memo.value
      : Buffer.from(memo.value).toString(memo.type === 'text' ? 'utf8' : 'hex');
  return `${value} (${memo.type})`;
};

export const reviewStellarTransaction = xdr => {
  const result = {level: 'none', reasons: [], rows: [], blocked: false};
  const raise = (level, reason) => {
    if (LEVEL_RANK[level] > LEVEL_RANK[result.level]) {
      result.level = level;
    }
    if (reason && !result.reasons.includes(reason)) {
      result.reasons.push(reason);
    }
  };
  let transaction;
  try {
    // The passphrase only changes the hash, not how operations decode.
    transaction = TransactionBuilder.fromXDR(xdr, Networks.PUBLIC);
  } catch (e) {
    raise('danger', 'This Stellar transaction could not be read.');
    return result;
  }
  const operations = operationsOf(transaction);
  result.rows.push({
    label: 'Operations',
    value: operations.map(op => op.type).join(', '),
  });
  const maxFee = maxFeeOf(transaction);
  result.rows.push({
    label: 'Network fee (max)',
    value: maxFee === null ? 'Unknown' : formatXlm(maxFee),
  });
  if (maxFee === null || maxFee > VERY_HIGH_FEE_STROOPS) {
    raise(
      'danger',
      maxFee === null
        ? 'The wallet could not read the network fee of this transaction.'
        : `This transaction offers a network fee of up to ${formatXlm(
            maxFee,
          )}. That is far more than a normal fee.`,
    );
  } else if (maxFee > HIGH_FEE_STROOPS) {
    raise(
      'warn',
      `This transaction offers a network fee of up to ${formatXlm(
        maxFee,
      )}. That is higher than usual.`,
    );
  }
  const memo = memoOf(transaction);
  if (memo) {
    result.rows.push({label: 'Memo', value: memo});
  }
  const takeover = getStellarTakeoverReason(transaction);
  if (takeover) {
    result.blocked = true;
    raise('danger', `${takeover} It cannot be signed.`);
  }
  operations.forEach(op => {
    switch (op.type) {
      case 'payment':
        result.rows.push({
          label: 'Sends',
          value: `${op.amount} ${assetName(op.asset)} to ${op.destination}`,
        });
        break;
      case 'pathPaymentStrictSend':
        result.rows.push({
          label: 'Sends',
          value: `${op.sendAmount} ${assetName(op.sendAsset)} to ${
            op.destination
          }`,
        });
        result.rows.push({
          label: `${receiverOf(op, transaction)} at least`,
          value: `${op.destMin} ${assetName(op.destAsset)}`,
        });
        break;
      case 'pathPaymentStrictReceive':
        result.rows.push({
          label: 'Sends up to',
          value: `${op.sendMax} ${assetName(op.sendAsset)} to ${
            op.destination
          }`,
        });
        result.rows.push({
          label: receiverOf(op, transaction),
          value: `${op.destAmount} ${assetName(op.destAsset)}`,
        });
        break;
      case 'createAccount':
        result.rows.push({
          label: 'Sends',
          value: `${op.startingBalance} XLM to ${op.destination}`,
        });
        break;
      case 'setOptions':
        // Removing a signer (weight 0) is not refused: the wallet's own key is
        // the master key, which the takeover check above covers.
        if (op.signer && Number(op.signer.weight) === 0) {
          result.rows.push({
            label: 'Removes signer',
            value: String(op.signer.ed25519PublicKey ?? 'a signer'),
          });
          raise('danger', 'This removes a signer from your Stellar account.');
        }
        break;
      case 'createClaimableBalance':
        // The amount leaves the account now and waits for its claimants.
        result.rows.push({
          label: 'Sends (to be claimed)',
          value: `${op.amount} ${assetName(op.asset)}, claimable by ${
            (op.claimants || [])
              .map(claimant => claimant?.destination)
              .join(', ') || 'nobody'
          }`,
        });
        break;
      case 'claimClaimableBalance':
        result.rows.push({
          label: 'Claims balance',
          value: shortId(op.balanceId),
        });
        break;
      case 'manageSellOffer':
      case 'createPassiveSellOffer':
        result.rows.push({
          label: 'Offer',
          value:
            Number(op.amount) === 0
              ? `removes offer ${op.offerId}`
              : `sells ${op.amount} ${assetName(op.selling)} for ${assetName(
                  op.buying,
                )} at ${op.price} each`,
        });
        break;
      case 'manageBuyOffer':
        result.rows.push({
          label: 'Offer',
          value:
            Number(op.buyAmount) === 0
              ? `removes offer ${op.offerId}`
              : `buys ${op.buyAmount} ${assetName(op.buying)} with ${assetName(
                  op.selling,
                )} at ${op.price} each`,
        });
        break;
      case 'liquidityPoolDeposit':
        result.rows.push({
          label: 'Deposits into pool',
          value: `up to ${op.maxAmountA} and ${op.maxAmountB} (pool ${shortId(
            op.liquidityPoolId,
          )})`,
        });
        break;
      case 'liquidityPoolWithdraw':
        result.rows.push({
          label: 'Withdraws from pool',
          value: `${op.amount} pool shares (pool ${shortId(
            op.liquidityPoolId,
          )})`,
        });
        break;
      case 'changeTrust':
        result.rows.push({
          label: 'Trust line',
          value: `${assetName(op.line)}, limit ${op.limit}`,
        });
        break;
      case 'beginSponsoringFutureReserves':
        result.rows.push({
          label: 'Pays reserves for',
          value: String(op.sponsoredId),
        });
        raise(
          'warn',
          'Your account will pay the reserves (locked XLM) for entries another account creates in this transaction.',
        );
        break;
      case 'accountMerge':
        raise(
          'danger',
          `This closes your Stellar account and sends all of its XLM to ${op.destination}.`,
        );
        break;
      case 'invokeHostFunction':
        raise(
          'danger',
          'This calls a Soroban contract the wallet cannot check. Only continue if you trust this site.',
        );
        break;
      default:
        if (!KNOWN_OPERATIONS.includes(op.type)) {
          raise(
            'danger',
            `This Stellar operation (${op.type}) is not checked by the wallet.`,
          );
        }
    }
  });
  return result;
};
